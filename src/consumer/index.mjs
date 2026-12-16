import {
  classifyMessage,
  tryAcquireTokenFromDynamoDB,
  tripCircuitBreakerInDynamoDB,
} from "../shared/rate-limiters/token-bucket.mjs";
import { isSupportedService, getServiceConfig } from "../shared/service-registry.mjs";
import { publishGatewayMetrics } from "../shared/metrics.mjs";
import { getMockApiKey } from "../shared/ssm-cache.mjs";

let awsClientsPromise = null;

async function getAwsClients() {
  if (!awsClientsPromise) {
    awsClientsPromise = Promise.all([
      import("@aws-sdk/client-dynamodb"),
      import("@aws-sdk/lib-dynamodb"),
      import("@aws-sdk/client-sqs"),
    ]).then(([ddbMod, docMod, sqsMod]) => ({
      ddbClient: docMod.DynamoDBDocumentClient.from(new ddbMod.DynamoDBClient({})),
      PutCommand: docMod.PutCommand,
      UpdateCommand: docMod.UpdateCommand,
      DeleteCommand: docMod.DeleteCommand,
      sqsClient: new sqsMod.SQSClient({}),
      ChangeMessageVisibilityCommand: sqsMod.ChangeMessageVisibilityCommand,
      ChangeMessageVisibilityBatchCommand: sqsMod.ChangeMessageVisibilityBatchCommand,
    }));
  }
  return awsClientsPromise;
}

const BUCKET_TABLE_NAME = process.env.BUCKET_TABLE_NAME || "rate-limit-token-bucket";
const IDEMPOTENCY_TABLE_NAME = process.env.IDEMPOTENCY_TABLE_NAME || "gateway-idempotency";
const MOCK_API_URL = process.env.MOCK_API_URL || "";
const AGING_THRESHOLD_MS = Number(process.env.AGING_THRESHOLD_MS || 15000);
const SAFETY_MARGIN_MS = 8000;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function queueArnToUrl(arn) {
  if (!arn) return "";
  const parts = arn.split(":");
  return `https://sqs.${parts[3]}.amazonaws.com/${parts[4]}/${parts[5]}`;
}

async function claimIdempotency(requestId) {
  if (!IDEMPOTENCY_TABLE_NAME) return true;
  const { ddbClient, PutCommand } = await getAwsClients();
  const nowMs = Date.now();
  const ttlEpoch = Math.floor(nowMs / 1000) + 86400; // 24h
  const staleThresholdMs = nowMs - 60000; // Thu hồi lock nếu IN_FLIGHT treo > 60s
  try {
    await ddbClient.send(new PutCommand({
      TableName: IDEMPOTENCY_TABLE_NAME,
      Item: {
        request_id: requestId,
        status: "IN_FLIGHT",
        updated_at_ms: nowMs,
        ttl_epoch: ttlEpoch,
      },
      ConditionExpression:
        "attribute_not_exists(request_id) OR (#st = :inFlight AND updated_at_ms < :staleMs)",
      ExpressionAttributeNames: { "#st": "status" },
      ExpressionAttributeValues: {
        ":inFlight": "IN_FLIGHT",
        ":staleMs": staleThresholdMs,
      },
    }));
    return true;
  } catch (err) {
    if (err.name === "ConditionalCheckFailedException") return false;
    throw err;
  }
}

async function markIdempotencyStatus(requestId, status) {
  if (!IDEMPOTENCY_TABLE_NAME) return;
  const { ddbClient, UpdateCommand } = await getAwsClients();
  try {
    await ddbClient.send(
      new UpdateCommand({
        TableName: IDEMPOTENCY_TABLE_NAME,
        Key: { request_id: requestId },
        UpdateExpression: "SET #st = :st, updated_at_ms = :ts",
        ExpressionAttributeNames: { "#st": "status" },
        ExpressionAttributeValues: { ":st": status, ":ts": Date.now() },
      })
    );
  } catch {
    // Không chặn luồng chính nếu cập nhật trạng thái lỗi
  }
}

async function releaseIdempotency(requestId) {
  if (!IDEMPOTENCY_TABLE_NAME) return;
  const { ddbClient, DeleteCommand } = await getAwsClients();
  try {
    await ddbClient.send(
      new DeleteCommand({
        TableName: IDEMPOTENCY_TABLE_NAME,
        Key: { request_id: requestId },
      })
    );
  } catch {
    // Bỏ qua lỗi dọn khóa
  }
}

async function postponeVisibility(queueUrl, receiptHandle, delaySec) {
  if (!queueUrl || !receiptHandle) return;
  const { sqsClient, ChangeMessageVisibilityCommand } = await getAwsClients();
  try {
    await sqsClient.send(
      new ChangeMessageVisibilityCommand({
        QueueUrl: queueUrl,
        ReceiptHandle: receiptHandle,
        VisibilityTimeout: Math.max(1, Math.round(delaySec)),
      })
    );
  } catch {
    // Bỏ qua nếu receipt handle hết hạn
  }
}

async function postponeBatchVisibility(records, delaySec) {
  if (!records.length) return;
  const queueUrl = queueArnToUrl(records[0].eventSourceARN);
  if (!queueUrl) return;
  const { sqsClient, ChangeMessageVisibilityBatchCommand } = await getAwsClients();
  try {
    await sqsClient.send(
      new ChangeMessageVisibilityBatchCommand({
        QueueUrl: queueUrl,
        Entries: records.map((r) => ({
          Id: r.messageId,
          ReceiptHandle: r.receiptHandle,
          VisibilityTimeout: delaySec,
        })),
      })
    );
  } catch {
    // Bỏ qua nếu batch thất bại
  }
}

async function executeExternalCall(record, envelope, msgClass, apiKey) {
  const queueUrl = queueArnToUrl(record.eventSourceARN);
  const receiveCount = Number(record.attributes?.ApproximateReceiveCount || 1);

  try {
    const res = await fetch(MOCK_API_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Request-Id": envelope.requestId,
        "X-Mock-Api-Key": apiKey,
      },
      body: JSON.stringify(envelope.payload),
      signal: AbortSignal.timeout(4000),
    });

    // Luôn tiêu thụ body để giải phóng socket pool
    await res.text().catch(() => "");
    const latencyMs = Date.now() - envelope.enqueuedAtMs;

    if (res.status >= 200 && res.status < 300) {
      await markIdempotencyStatus(envelope.requestId, "COMPLETED");
      publishGatewayMetrics({ priorityClass: msgClass, isSuccess: true, latencyMs });
      return { retry: false, messageId: record.messageId };
    }

    // Lỗi 4xx (trừ 429): lỗi client/auth -> không retry vô ích, đánh dấu DROPPED
    if (res.status >= 400 && res.status < 500 && res.status !== 429) {
      await markIdempotencyStatus(envelope.requestId, `DROPPED_${res.status}`);
      console.warn(
        JSON.stringify({
          event: "CLIENT_ERROR_DROPPED",
          status: res.status,
          requestId: envelope.requestId,
        })
      );
      publishGatewayMetrics({ priorityClass: msgClass, isSuccess: false, latencyMs });
      return { retry: false, messageId: record.messageId };
    }

    // Lỗi tạm thời 429 / 5xx -> Nhả lock Idempotency + Mở Circuit Breaker + Backoff
    await releaseIdempotency(envelope.requestId);
    const retryAfterSec = Number(res.headers.get("retry-after")) || 1;
    await tripCircuitBreakerInDynamoDB({
      tableName: BUCKET_TABLE_NAME,
      serviceId: envelope.serviceId,
      blockDurationMs: retryAfterSec * 1000,
    });

    const backoffSec = Math.min(30, 5 * receiveCount) + Math.floor(Math.random() * 3);
    await postponeVisibility(queueUrl, record.receiptHandle, backoffSec);
    publishGatewayMetrics({
      priorityClass: msgClass,
      isSuccess: false,
      isThrottled429: res.status === 429,
      latencyMs,
    });
    return { retry: true, messageId: record.messageId };
  } catch (err) {
    console.error(
      JSON.stringify({
        event: "NETWORK_OR_TIMEOUT_ERROR",
        error: err.message,
        requestId: envelope.requestId,
      })
    );
    await releaseIdempotency(envelope.requestId);
    await tripCircuitBreakerInDynamoDB({
      tableName: BUCKET_TABLE_NAME,
      serviceId: envelope.serviceId,
      blockDurationMs: 1000,
    });
    const backoffSec = Math.min(30, 5 * receiveCount) + Math.floor(Math.random() * 3);
    await postponeVisibility(queueUrl, record.receiptHandle, backoffSec);
    publishGatewayMetrics({
      priorityClass: msgClass,
      isSuccess: false,
      latencyMs: Date.now() - envelope.enqueuedAtMs,
    });
    return { retry: true, messageId: record.messageId };
  }
}

export const handler = async (event, context) => {
  const records = event?.Records || [];
  if (!records.length || !MOCK_API_URL) {
    return { batchItemFailures: [] };
  }

  const apiKey = await getMockApiKey();
  const inFlightPromises = [];
  const batchItemFailures = [];

  for (let i = 0; i < records.length; i++) {
    const record = records[i];
    let envelope;
    try {
      envelope = JSON.parse(record.body);
    } catch {
      console.error(JSON.stringify({ event: "MALFORMED_SQS_JSON", messageId: record.messageId }));
      continue;
    }

    const nowMs = Date.now();
    const msgClass = classifyMessage(envelope, nowMs, AGING_THRESHOLD_MS);

    if (!isSupportedService(envelope.serviceId)) {
      console.warn(
        JSON.stringify({
          event: "UNSUPPORTED_SERVICE_DROPPED",
          serviceId: envelope.serviceId,
          requestId: envelope.requestId,
        })
      );
      publishGatewayMetrics({ priorityClass: msgClass, isSuccess: false });
      continue;
    }

    // 1. Bỏ qua gói tin đã hết hạn TTL
    if (envelope.expiresAtMs && nowMs > envelope.expiresAtMs) {
      console.warn(JSON.stringify({ event: "MESSAGE_EXPIRED", requestId: envelope.requestId }));
      publishGatewayMetrics({ priorityClass: msgClass, isSuccess: false, isExpired: true });
      continue;
    }

    // 2. Claim khóa Idempotency chống trùng lặp SQS Standard
    const claimed = await claimIdempotency(envelope.requestId);
    if (!claimed) {
      console.info(JSON.stringify({ event: "DUPLICATE_SKIPPED", requestId: envelope.requestId }));
      continue;
    }

    // 3. Chờ xin token từ DynamoDB Dual-Guard Token Bucket
    const svcConfig = getServiceConfig(envelope.serviceId);
    let granted = false;
    let grantedClass = msgClass;
    let yieldBackoffMs = 150;

    while (context.getRemainingTimeInMillis() > SAFETY_MARGIN_MS) {
      const tokenRes = await tryAcquireTokenFromDynamoDB({
        tableName: BUCKET_TABLE_NAME,
        serviceId: svcConfig.serviceId,
        capacity: svcConfig.capacity,
        refillRatePerSec: svcConfig.refillRatePerSec,
        msg: envelope,
        agingThresholdMs: AGING_THRESHOLD_MS,
      });

      if (tokenRes.allowed) {
        granted = true;
        grantedClass = tokenRes.msgClass;
        break;
      }

      const waitMs =
        tokenRes.reason === "YIELD_TO_HIGH"
          ? Math.min(yieldBackoffMs, 600)
          : Math.min(tokenRes.retryAfterMs || 150, 500);
      yieldBackoffMs = Math.min(yieldBackoffMs * 1.5, 600);
      await sleep(waitMs);
    }

    // Hết quỹ thời gian -> nhả lock tin hiện tại & trả toàn bộ đuôi batch về SQS
    if (!granted) {
      await releaseIdempotency(envelope.requestId);
      const unfiredRecords = records.slice(i);
      await postponeBatchVisibility(unfiredRecords, 5);
      for (const r of unfiredRecords) {
        batchItemFailures.push({ itemIdentifier: r.messageId });
      }
      break;
    }

    // 4. Paced Pipelining: phát HTTP bất đồng bộ để không chặn nhịp cấp token kế tiếp
    inFlightPromises.push({
      messageId: record.messageId,
      promise: executeExternalCall(record, envelope, grantedClass, apiKey),
    });
  }

  const settled = await Promise.allSettled(inFlightPromises.map((x) => x.promise));
  for (let idx = 0; idx < settled.length; idx++) {
    const item = settled[idx];
    if (item.status === "rejected" || (item.status === "fulfilled" && item.value.retry)) {
      batchItemFailures.push({ itemIdentifier: inFlightPromises[idx].messageId });
    }
  }

  return { batchItemFailures };
};