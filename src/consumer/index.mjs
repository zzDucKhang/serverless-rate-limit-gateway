import {
  classifyMessage,
  tryAcquireTokenFromDynamoDB,
  recordUpstreamFailureInDynamoDB,
  resetConsecutiveFailuresInDynamoDB,
  DEFAULT_CB_5XX_THRESHOLD,
} from "../shared/rate-limiters/token-bucket.mjs";
import {
  isSupportedService,
  getServiceConfig,
} from "../shared/service-registry.mjs";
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
      ddbClient: docMod.DynamoDBDocumentClient.from(
        new ddbMod.DynamoDBClient({ maxAttempts: 2 })
      ),
      PutCommand: docMod.PutCommand,
      UpdateCommand: docMod.UpdateCommand,
      DeleteCommand: docMod.DeleteCommand,
      sqsClient: new sqsMod.SQSClient({ maxAttempts: 2 }),
      ChangeMessageVisibilityCommand: sqsMod.ChangeMessageVisibilityCommand,
      ChangeMessageVisibilityBatchCommand:
        sqsMod.ChangeMessageVisibilityBatchCommand,
    }));
  }
  return awsClientsPromise;
}

const QUEUE_ROLE = process.env.QUEUE_ROLE || "unknown";
const BUCKET_TABLE_NAME =
  process.env.BUCKET_TABLE_NAME || "rate-limit-token-bucket";
const IDEMPOTENCY_TABLE_NAME =
  process.env.IDEMPOTENCY_TABLE_NAME || "gateway-idempotency";
const MOCK_API_URL = process.env.MOCK_API_URL || "";
const AGING_THRESHOLD_MS = Number(process.env.AGING_THRESHOLD_MS || 15000);
const CB_5XX_THRESHOLD = Number(
  process.env.CB_5XX_THRESHOLD || DEFAULT_CB_5XX_THRESHOLD
);
const SAFETY_MARGIN_MS = 8000;
const AUTH_RETRY_MIN_REMAINING_MS = 4500;
const STALE_LOCK_MS = 60000; // Invariant: staleLock (60s) > Lambda Timeout (30s)

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function queueArnToUrl(arn) {
  if (!arn) return "";
  const parts = arn.split(":");
  return `https://sqs.${parts[3]}.amazonaws.com/${parts[4]}/${parts[5]}`;
}

export function sortAndParseRecords(records, awsRequestId = "local") {
  const validItems = [];
  for (const record of records) {
    let envelope;
    try {
      envelope = JSON.parse(record.body);
    } catch {
      console.error(
        JSON.stringify({
          event: "MALFORMED_SQS_JSON",
          queueRole: QUEUE_ROLE,
          awsRequestId,
          messageId: record.messageId,
        })
      );
      continue;
    }

    if (
      !envelope ||
      typeof envelope !== "object" ||
      typeof envelope.requestId !== "string" ||
      !envelope.requestId.trim()
    ) {
      console.error(
        JSON.stringify({
          event: "INVALID_SQS_ENVELOPE",
          queueRole: QUEUE_ROLE,
          awsRequestId,
          messageId: record.messageId,
        })
      );
      continue;
    }

    validItems.push({ record, envelope });
  }

  // Step 6.0: Sort batch by enqueuedAtMs ASC to prevent head-of-line blocking
  validItems.sort(
    (a, b) =>
      (Number(a.envelope.enqueuedAtMs) || 0) -
      (Number(b.envelope.enqueuedAtMs) || 0)
  );
  return validItems;
}

async function claimIdempotency(requestId) {
  if (!IDEMPOTENCY_TABLE_NAME) return true;
  const { ddbClient, PutCommand } = await getAwsClients();
  const nowMs = Date.now();
  const nowSec = Math.floor(nowMs / 1000);
  const ttlEpoch = nowSec + 86400;
  const staleThresholdMs = nowMs - STALE_LOCK_MS;

  try {
    await ddbClient.send(
      new PutCommand({
        TableName: IDEMPOTENCY_TABLE_NAME,
        Item: {
          request_id: requestId,
          status: "IN_FLIGHT",
          updated_at_ms: nowMs,
          ttl_epoch: ttlEpoch,
        },
        ConditionExpression:
          "attribute_not_exists(request_id) OR (#st = :inFlight AND updated_at_ms < :staleMs) OR (attribute_exists(ttl_epoch) AND ttl_epoch <= :nowSec)",
        ExpressionAttributeNames: { "#st": "status" },
        ExpressionAttributeValues: {
          ":inFlight": "IN_FLIGHT",
          ":staleMs": staleThresholdMs,
          ":nowSec": nowSec,
        },
      })
    );
    return true;
  } catch (err) {
    if (err.name === "ConditionalCheckFailedException") return false;
    throw err;
  }
}

async function markIdempotencyStatus(requestId, status, awsRequestId = "local") {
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
  } catch (err) {
    // Non-fatal; TTL will clean up
    console.warn(
      JSON.stringify({
        event: "MARK_IDEMPOTENCY_FAILED",
        queueRole: QUEUE_ROLE,
        awsRequestId,
        requestId,
        status,
        error: err.message,
      })
    );
  }
}

async function releaseIdempotency(requestId, awsRequestId = "local") {
  if (!IDEMPOTENCY_TABLE_NAME) return;
  const { ddbClient, DeleteCommand } = await getAwsClients();
  try {
    await ddbClient.send(
      new DeleteCommand({
        TableName: IDEMPOTENCY_TABLE_NAME,
        Key: { request_id: requestId },
      })
    );
  } catch (err) {
    // Non-fatal; staleLock (60s) allows reclaim
    console.warn(
      JSON.stringify({
        event: "RELEASE_IDEMPOTENCY_FAILED",
        queueRole: QUEUE_ROLE,
        awsRequestId,
        requestId,
        error: err.message,
      })
    );
  }
}

async function postponeVisibility(queueUrl, receiptHandle, delaySec, awsRequestId) {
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
  } catch (err) {
    // Falls back to queue default VisibilityTimeout=180s
    console.warn(
      JSON.stringify({
        event: "CHANGE_VISIBILITY_FAILED",
        queueRole: QUEUE_ROLE,
        awsRequestId,
        error: err.message,
      })
    );
  }
}

async function postponeBatchVisibility(records, delaySec, awsRequestId) {
  if (!records.length) return;
  const queueUrl = queueArnToUrl(records[0].eventSourceARN);
  if (!queueUrl) return;
  const { sqsClient, ChangeMessageVisibilityBatchCommand } = await getAwsClients();
  try {
    const res = await sqsClient.send(
      new ChangeMessageVisibilityBatchCommand({
        QueueUrl: queueUrl,
        Entries: records.map((r) => ({
          Id: r.messageId,
          ReceiptHandle: r.receiptHandle,
          VisibilityTimeout: delaySec,
        })),
      })
    );
    if (res?.Failed?.length) {
      console.warn(
        JSON.stringify({
          event: "CHANGE_VISIBILITY_BATCH_PARTIAL_FAILURE",
          queueRole: QUEUE_ROLE,
          awsRequestId,
          failed: res.Failed,
        })
      );
    }
  } catch (err) {
    console.warn(
      JSON.stringify({
        event: "CHANGE_VISIBILITY_BATCH_FAILED",
        queueRole: QUEUE_ROLE,
        awsRequestId,
        error: err.message,
      })
    );
  }
}

async function postToMockApi(envelope, keyToUse) {
  return fetch(MOCK_API_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Request-Id": envelope.requestId,
      "X-Mock-Api-Key": keyToUse,
    },
    body: JSON.stringify(envelope.payload),
    signal: AbortSignal.timeout(4000),
  });
}

async function executeExternalCall(
  record,
  envelope,
  msgClass,
  awsRequestId,
  getRemainingMs
) {
  const queueUrl = queueArnToUrl(record.eventSourceARN);
  const receiveCount = Number(record.attributes?.ApproximateReceiveCount || 1);

  try {
    // Hit RAM cache (~0ms normally); picks up refreshed key immediately if another in-flight request rotated it
    const keyToUse = await getMockApiKey();
    let res = await postToMockApi(envelope, keyToUse);

    // Branch C (Steps 9c–11c'): 401/403 -> forceRefresh SSM cache & retry 1x
    if (res.status === 401 || res.status === 403) {
      await res.text().catch(() => "");
      console.warn(
        JSON.stringify({
          event: "AUTH_ERROR_FORCE_REFRESH_SSM",
          queueRole: QUEUE_ROLE,
          awsRequestId,
          status: res.status,
          requestId: envelope.requestId,
        })
      );

      // Isolate SSM refresh errors so they do not trip the upstream Circuit Breaker
      let refreshedKey;
      try {
        refreshedKey = await getMockApiKey({ forceRefresh: true });
      } catch (ssmErr) {
        const latencyMs = Date.now() - envelope.enqueuedAtMs;
        await releaseIdempotency(envelope.requestId, awsRequestId);
        const backoffSec =
          Math.min(30, 5 * receiveCount) + Math.floor(Math.random() * 3);
        await postponeVisibility(
          queueUrl,
          record.receiptHandle,
          backoffSec,
          awsRequestId
        );
        console.error(
          JSON.stringify({
            event: "SSM_FORCE_REFRESH_FAILED",
            queueRole: QUEUE_ROLE,
            awsRequestId,
            requestId: envelope.requestId,
            error: ssmErr.message,
          })
        );
        publishGatewayMetrics({
          priorityClass: msgClass,
          isSuccess: false,
          latencyMs,
        });
        return { retry: true, messageId: record.messageId };
      }

      // Guard against two consecutive 4s HTTP calls exceeding Lambda 30s timeout
      if (
        typeof getRemainingMs === "function" &&
        getRemainingMs() <= AUTH_RETRY_MIN_REMAINING_MS
      ) {
        const latencyMs = Date.now() - envelope.enqueuedAtMs;
        await releaseIdempotency(envelope.requestId, awsRequestId);
        await postponeVisibility(queueUrl, record.receiptHandle, 5, awsRequestId);
        console.warn(
          JSON.stringify({
            event: "AUTH_RETRY_DEFERRED_LOW_TIME",
            queueRole: QUEUE_ROLE,
            awsRequestId,
            requestId: envelope.requestId,
          })
        );
        publishGatewayMetrics({
          priorityClass: msgClass,
          isSuccess: false,
          latencyMs,
        });
        return { retry: true, messageId: record.messageId };
      }

      res = await postToMockApi(envelope, refreshedKey);

      if (res.status === 401 || res.status === 403) {
        await res.text().catch(() => "");
        const latencyMs = Date.now() - envelope.enqueuedAtMs;
        // 11c: Release IN_FLIGHT lock (do NOT drop valid message as DROPPED_4xx)
        await releaseIdempotency(envelope.requestId, awsRequestId);
        const backoffSec =
          Math.min(30, 5 * receiveCount) + Math.floor(Math.random() * 3);
        await postponeVisibility(
          queueUrl,
          record.receiptHandle,
          backoffSec,
          awsRequestId
        );
        console.error(
          JSON.stringify({
            event: "AUTH_ERROR_AFTER_KEY_REFRESH",
            queueRole: QUEUE_ROLE,
            awsRequestId,
            status: res.status,
            requestId: envelope.requestId,
          })
        );
        publishGatewayMetrics({
          priorityClass: msgClass,
          isSuccess: false,
          latencyMs,
        });
        return { retry: true, messageId: record.messageId };
      }
    }

    await res.text().catch(() => "");
    const latencyMs = Date.now() - envelope.enqueuedAtMs;

    // Branch A (Steps 9a–11a): 2xx Success
    if (res.status >= 200 && res.status < 300) {
      await Promise.all([
        markIdempotencyStatus(envelope.requestId, "COMPLETED", awsRequestId),
        resetConsecutiveFailuresInDynamoDB({
          tableName: BUCKET_TABLE_NAME,
          serviceId: envelope.serviceId,
        }),
      ]);
      publishGatewayMetrics({
        priorityClass: msgClass,
        isSuccess: true,
        latencyMs,
      });
      return { retry: false, messageId: record.messageId };
    }

    // Branch D (Steps 9d–11d): 4xx non-429, non-401/403 (permanent client error)
    if (res.status >= 400 && res.status < 500 && res.status !== 429) {
      await markIdempotencyStatus(
        envelope.requestId,
        `DROPPED_${res.status}`,
        awsRequestId
      );
      console.warn(
        JSON.stringify({
          event: "CLIENT_ERROR_DROPPED",
          queueRole: QUEUE_ROLE,
          awsRequestId,
          status: res.status,
          requestId: envelope.requestId,
        })
      );
      publishGatewayMetrics({
        priorityClass: msgClass,
        isSuccess: false,
        latencyMs,
      });
      return { retry: false, messageId: record.messageId };
    }

    // Branch B (Steps 9b–13b): 429 / 5xx transient error
    await releaseIdempotency(envelope.requestId, awsRequestId);
    await recordUpstreamFailureInDynamoDB({
      tableName: BUCKET_TABLE_NAME,
      serviceId: envelope.serviceId,
      isThrottled429: res.status === 429,
      retryAfterHeader: res.headers.get("retry-after"),
      threshold: CB_5XX_THRESHOLD,
    });
    const backoffSec =
      Math.min(30, 5 * receiveCount) + Math.floor(Math.random() * 3);
    await postponeVisibility(
      queueUrl,
      record.receiptHandle,
      backoffSec,
      awsRequestId
    );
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
        queueRole: QUEUE_ROLE,
        awsRequestId,
        error: err.message,
        requestId: envelope.requestId,
      })
    );
    await releaseIdempotency(envelope.requestId, awsRequestId);
    await recordUpstreamFailureInDynamoDB({
      tableName: BUCKET_TABLE_NAME,
      serviceId: envelope.serviceId,
      isThrottled429: false,
      threshold: CB_5XX_THRESHOLD,
    });
    const backoffSec =
      Math.min(30, 5 * receiveCount) + Math.floor(Math.random() * 3);
    await postponeVisibility(
      queueUrl,
      record.receiptHandle,
      backoffSec,
      awsRequestId
    );
    publishGatewayMetrics({
      priorityClass: msgClass,
      isSuccess: false,
      latencyMs: Date.now() - envelope.enqueuedAtMs,
    });
    return { retry: true, messageId: record.messageId };
  }
}

export const handler = async (event, context = {}) => {
  const awsRequestId = context?.awsRequestId || "local";
  const records = event?.Records || [];
  if (!records.length) {
    return { batchItemFailures: [] };
  }
  if (!MOCK_API_URL) {
    console.error(
      JSON.stringify({
        event: "MISSING_MOCK_API_URL",
        queueRole: QUEUE_ROLE,
        awsRequestId,
      })
    );
    throw new Error("MOCK_API_URL environment variable is not configured");
  }

  // Step 5c: Warm SSM API key cache once before batch loop (TTL 5m + in-flight dedup)
  await getMockApiKey();
  // Step 6.0: Parse & sort batch by enqueuedAtMs ASC
  const validItems = sortAndParseRecords(records, awsRequestId);

  const inFlightPromises = [];
  const batchItemFailures = [];

  for (let i = 0; i < validItems.length; i++) {
    const { record, envelope } = validItems[i];

    // Early safety-margin check BEFORE Step 6a (do not claim lock if <= 8s left)
    if (context.getRemainingTimeInMillis() <= SAFETY_MARGIN_MS) {
      const unfiredRecords = validItems.slice(i).map((x) => x.record);
      await postponeBatchVisibility(unfiredRecords, 5, awsRequestId);
      for (const r of unfiredRecords) {
        batchItemFailures.push({ itemIdentifier: r.messageId });
      }
      break;
    }

    const nowMs = Date.now();
    const msgClass = classifyMessage(envelope, nowMs, AGING_THRESHOLD_MS);

    if (!isSupportedService(envelope.serviceId)) {
      console.warn(
        JSON.stringify({
          event: "UNSUPPORTED_SERVICE_DROPPED",
          queueRole: QUEUE_ROLE,
          awsRequestId,
          serviceId: envelope.serviceId,
          requestId: envelope.requestId,
        })
      );
      publishGatewayMetrics({ priorityClass: msgClass, isSuccess: false });
      continue;
    }

    if (envelope.expiresAtMs && nowMs > envelope.expiresAtMs) {
      console.warn(
        JSON.stringify({
          event: "MESSAGE_EXPIRED",
          queueRole: QUEUE_ROLE,
          awsRequestId,
          requestId: envelope.requestId,
        })
      );
      publishGatewayMetrics({
        priorityClass: msgClass,
        isSuccess: false,
        isExpired: true,
      });
      continue;
    }

    let claimed = false;
    let granted = false;
    let grantedClass = msgClass;

    try {
      // Step 6a: Claim idempotency lock once before inner while loop
      claimed = await claimIdempotency(envelope.requestId);
      if (!claimed) {
        console.info(
          JSON.stringify({
            event: "DUPLICATE_SKIPPED",
            queueRole: QUEUE_ROLE,
            awsRequestId,
            requestId: envelope.requestId,
          })
        );
        continue;
      }

      const svcConfig = getServiceConfig(envelope.serviceId);
      let yieldBackoffMs = 150;

      // Inner while loop (Steps 6b/6c/7b): NEVER loops back to 6a!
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
    } catch (err) {
      console.error(
        JSON.stringify({
          event: "DISPATCH_LOOP_ERROR",
          queueRole: QUEUE_ROLE,
          awsRequestId,
          requestId: envelope.requestId,
          error: err.message,
        })
      );
      if (claimed) {
        await releaseIdempotency(envelope.requestId, awsRequestId);
      }
      const unfiredRecords = validItems.slice(i).map((x) => x.record);
      await postponeBatchVisibility(unfiredRecords, 5, awsRequestId);
      for (const r of unfiredRecords) {
        batchItemFailures.push({ itemIdentifier: r.messageId });
      }
      break;
    }

    // Steps 7c / 7c': Early exit when remainingTime <= 8s
    if (!granted) {
      await releaseIdempotency(envelope.requestId, awsRequestId);
      const unfiredRecords = validItems.slice(i).map((x) => x.record);
      await postponeBatchVisibility(unfiredRecords, 5, awsRequestId);
      for (const r of unfiredRecords) {
        batchItemFailures.push({ itemIdentifier: r.messageId });
      }
      break;
    }

    // Step 8: Paced Pipelining (async fire without awaiting HTTP response here)
    inFlightPromises.push({
      messageId: record.messageId,
      promise: executeExternalCall(
        record,
        envelope,
        grantedClass,
        awsRequestId,
        () =>
          typeof context.getRemainingTimeInMillis === "function"
            ? context.getRemainingTimeInMillis()
            : Infinity
      ),
    });
  }

  // Step 12: Wait for all already-fired HTTP calls before Lambda exits
  const settled = await Promise.allSettled(
    inFlightPromises.map((x) => x.promise)
  );
  for (let idx = 0; idx < settled.length; idx++) {
    const item = settled[idx];
    if (
      item.status === "rejected" ||
      (item.status === "fulfilled" && item.value.retry)
    ) {
      batchItemFailures.push({ itemIdentifier: inFlightPromises[idx].messageId });
    }
  }

  return { batchItemFailures };
};
