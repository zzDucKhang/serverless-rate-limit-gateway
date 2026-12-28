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
const AGING_THRESHOLD_MS = Number(process.env.AGING_THRESHOLD_MS || 15000);
const CB_5XX_THRESHOLD = Number(
  process.env.CB_5XX_THRESHOLD || DEFAULT_CB_5XX_THRESHOLD
);
const SAFETY_MARGIN_MS = 8000;
const MIN_DISPATCH_GAP_MS = Number(process.env.MIN_DISPATCH_GAP_MS ?? 160);
const AUTH_RETRY_MIN_REMAINING_MS = 4500;
const STALE_LOCK_MS = 60000;
const MAX_SQS_VISIBILITY_SEC = 43200;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const defaultDeps = {
  getMockApiKey,
  tryAcquireTokenFromDynamoDB,
  recordUpstreamFailureInDynamoDB,
  resetConsecutiveFailuresInDynamoDB,
  publishGatewayMetrics,
  fetchImpl: (...args) => fetch(...args),
  sleep,
  claimIdempotency: null,
  markIdempotencyStatus: null,
  releaseIdempotency: null,
  postponeVisibility: null,
  postponeBatchVisibility: null,
};

let deps = { ...defaultDeps };

export function setConsumerDepsForTest(overrides = {}) {
  deps = { ...defaultDeps, ...overrides };
}

export function resetConsumerDepsForTest() {
  deps = { ...defaultDeps };
}

export function clampVisibilitySec(delaySec, fallbackSec = 5) {
  const num = Number(delaySec);
  if (!Number.isFinite(num)) return fallbackSec;
  return Math.min(MAX_SQS_VISIBILITY_SEC, Math.max(1, Math.round(num)));
}

function getMockApiUrl() {
  return process.env.MOCK_API_URL || "";
}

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

  validItems.sort(
    (a, b) =>
      (Number(a.envelope.enqueuedAtMs) || 0) -
      (Number(b.envelope.enqueuedAtMs) || 0)
  );
  return validItems;
}

async function claimIdempotency(requestId) {
  if (deps.claimIdempotency) {
    return deps.claimIdempotency(requestId);
  }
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

async function markIdempotencyStatus(
  requestId,
  status,
  awsRequestId = "local"
) {
  if (deps.markIdempotencyStatus) {
    return deps.markIdempotencyStatus(requestId, status, awsRequestId);
  }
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
  if (deps.releaseIdempotency) {
    return deps.releaseIdempotency(requestId, awsRequestId);
  }
  if (!IDEMPOTENCY_TABLE_NAME) return;

  const { ddbClient, DeleteCommand } = await getAwsClients();
  try {
    await ddbClient.send(
      new DeleteCommand({
        TableName: IDEMPOTENCY_TABLE_NAME,
        Key: { request_id: requestId },
        ConditionExpression: "#st = :inFlight",
        ExpressionAttributeNames: { "#st": "status" },
        ExpressionAttributeValues: { ":inFlight": "IN_FLIGHT" },
      })
    );
  } catch (err) {
    if (err?.name !== "ConditionalCheckFailedException") {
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
}

async function postponeVisibility(queueUrl, receiptHandle, delaySec, awsRequestId) {
  const safeDelaySec = clampVisibilitySec(delaySec);
  if (deps.postponeVisibility) {
    return deps.postponeVisibility(
      queueUrl,
      receiptHandle,
      safeDelaySec,
      awsRequestId
    );
  }
  if (!queueUrl || !receiptHandle) return;

  const { sqsClient, ChangeMessageVisibilityCommand } = await getAwsClients();
  try {
    await sqsClient.send(
      new ChangeMessageVisibilityCommand({
        QueueUrl: queueUrl,
        ReceiptHandle: receiptHandle,
        VisibilityTimeout: safeDelaySec,
      })
    );
  } catch (err) {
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
  const safeDelaySec = clampVisibilitySec(delaySec);
  if (deps.postponeBatchVisibility) {
    return deps.postponeBatchVisibility(records, safeDelaySec, awsRequestId);
  }
  if (!records.length) return;

  const queueUrl = queueArnToUrl(records[0].eventSourceARN);
  if (!queueUrl) return;

  const { sqsClient, ChangeMessageVisibilityBatchCommand } =
    await getAwsClients();
  try {
    const res = await sqsClient.send(
      new ChangeMessageVisibilityBatchCommand({
        QueueUrl: queueUrl,
        Entries: records.map((r) => ({
          Id: r.messageId,
          ReceiptHandle: r.receiptHandle,
          VisibilityTimeout: safeDelaySec,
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
  return deps.fetchImpl(getMockApiUrl(), {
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
  getRemainingMs,
  keyRef
) {
  const queueUrl = queueArnToUrl(record.eventSourceARN);
  const receiveCount = Number(record.attributes?.ApproximateReceiveCount || 1);

  try {
    const usedKey = keyRef.value;
    let res = await postToMockApi(envelope, usedKey);

    if (res.status === 401 || res.status === 403) {
      await res.text().catch(() => "");

      let refreshedKey;
      if (keyRef.value !== usedKey) {
        refreshedKey = keyRef.value;
        console.info(
          JSON.stringify({
            event: "AUTH_ERROR_REUSE_REFRESHED_KEY",
            queueRole: QUEUE_ROLE,
            awsRequestId,
            status: res.status,
            requestId: envelope.requestId,
          })
        );
      } else {
        console.warn(
          JSON.stringify({
            event: "AUTH_ERROR_FORCE_REFRESH_SSM",
            queueRole: QUEUE_ROLE,
            awsRequestId,
            status: res.status,
            requestId: envelope.requestId,
          })
        );
        try {
          refreshedKey = await deps.getMockApiKey({ forceRefresh: true });
          keyRef.value = refreshedKey;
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
          deps.publishGatewayMetrics({
            priorityClass: msgClass,
            isSuccess: false,
            latencyMs,
          });
          return { retry: true, messageId: record.messageId };
        }
      }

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
        deps.publishGatewayMetrics({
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
        deps.publishGatewayMetrics({
          priorityClass: msgClass,
          isSuccess: false,
          latencyMs,
        });
        return { retry: true, messageId: record.messageId };
      }
    }

    await res.text().catch(() => "");
    const latencyMs = Date.now() - envelope.enqueuedAtMs;

    if (res.status >= 200 && res.status < 300) {
      await Promise.all([
        markIdempotencyStatus(envelope.requestId, "COMPLETED", awsRequestId),
        deps.resetConsecutiveFailuresInDynamoDB({
          tableName: BUCKET_TABLE_NAME,
          serviceId: envelope.serviceId,
        }),
      ]);
      deps.publishGatewayMetrics({
        priorityClass: msgClass,
        isSuccess: true,
        latencyMs,
      });
      return { retry: false, messageId: record.messageId };
    }

    if (
      res.status >= 400 &&
      res.status < 500 &&
      res.status !== 429 &&
      res.status !== 408
    ) {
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
      deps.publishGatewayMetrics({
        priorityClass: msgClass,
        isSuccess: false,
        latencyMs,
      });
      return { retry: false, messageId: record.messageId };
    }

    console.warn(
      JSON.stringify({
        event: "UPSTREAM_TRANSIENT_ERROR",
        queueRole: QUEUE_ROLE,
        awsRequestId,
        status: res.status,
        requestId: envelope.requestId,
      })
    );
    await releaseIdempotency(envelope.requestId, awsRequestId);
    await deps.recordUpstreamFailureInDynamoDB({
      tableName: BUCKET_TABLE_NAME,
      serviceId: envelope.serviceId,
      isThrottled429: res.status === 429,
      retryAfterHeader: res.headers?.get ? res.headers.get("retry-after") : null,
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
    deps.publishGatewayMetrics({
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
    await deps.recordUpstreamFailureInDynamoDB({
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
    deps.publishGatewayMetrics({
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

  if (!getMockApiUrl()) {
    console.error(
      JSON.stringify({
        event: "MISSING_MOCK_API_URL",
        queueRole: QUEUE_ROLE,
        awsRequestId,
      })
    );
    throw new Error("MOCK_API_URL environment variable is not configured");
  }

  const getRemainingMs = () =>
    typeof context?.getRemainingTimeInMillis === "function"
      ? context.getRemainingTimeInMillis()
      : Infinity;

  const validItems = sortAndParseRecords(records, awsRequestId);
  if (!validItems.length) {
    return { batchItemFailures: [] };
  }

  let preloadedKey;
  try {
    preloadedKey = await deps.getMockApiKey();
  } catch (ssmErr) {
    console.error(
      JSON.stringify({
        event: "SSM_PRELOAD_FAILED",
        queueRole: QUEUE_ROLE,
        awsRequestId,
        error: ssmErr.message,
      })
    );
    const allValidRecords = validItems.map((x) => x.record);
    await postponeBatchVisibility(allValidRecords, 5, awsRequestId);
    return {
      batchItemFailures: allValidRecords.map((r) => ({
        itemIdentifier: r.messageId,
      })),
    };
  }

  const keyRef = { value: preloadedKey };
  const inFlightPromises = [];
  const batchItemFailures = [];

  for (let i = 0; i < validItems.length; i++) {
    const { record, envelope } = validItems[i];

    if (getRemainingMs() <= SAFETY_MARGIN_MS) {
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
      deps.publishGatewayMetrics({ priorityClass: msgClass, isSuccess: false });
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
      deps.publishGatewayMetrics({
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

      while (getRemainingMs() > SAFETY_MARGIN_MS) {
        const tokenRes = await deps.tryAcquireTokenFromDynamoDB({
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

        const maxSleepBudgetMs = Math.max(
          0,
          getRemainingMs() - SAFETY_MARGIN_MS
        );
        let rawWaitMs;
        if (tokenRes.reason === "YIELD_TO_HIGH") {
          rawWaitMs = Math.min(yieldBackoffMs, 600);
        } else if (
          tokenRes.reason === "WINDOW_FULL" ||
          tokenRes.reason === "GUARD_BAND"
        ) {
          rawWaitMs = Math.min(tokenRes.retryAfterMs || 150, 1050);
        } else {
          rawWaitMs = Math.min(tokenRes.retryAfterMs || 150, 500);
        }

        const waitMs = Math.min(rawWaitMs, maxSleepBudgetMs);
        if (waitMs <= 0) {
          break;
        }

        yieldBackoffMs = Math.min(yieldBackoffMs * 1.5, 600);
        await deps.sleep(waitMs);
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

    if (!granted) {
      await releaseIdempotency(envelope.requestId, awsRequestId);
      const unfiredRecords = validItems.slice(i).map((x) => x.record);
      await postponeBatchVisibility(unfiredRecords, 5, awsRequestId);
      for (const r of unfiredRecords) {
        batchItemFailures.push({ itemIdentifier: r.messageId });
      }
      break;
    }

    inFlightPromises.push({
      messageId: record.messageId,
      promise: executeExternalCall(
        record,
        envelope,
        grantedClass,
        awsRequestId,
        getRemainingMs,
        keyRef
      ),
    });

    if (i + 1 < validItems.length && MIN_DISPATCH_GAP_MS > 0) {
      const gapBudgetMs = Math.max(0, getRemainingMs() - SAFETY_MARGIN_MS);
      const jitterMs = Math.floor(Math.random() * 40);
      const gapMs = Math.min(MIN_DISPATCH_GAP_MS + jitterMs, gapBudgetMs);
      if (gapMs > 0) {
        await deps.sleep(gapMs);
      }
    }
  }

  const settled = await Promise.allSettled(
    inFlightPromises.map((x) => x.promise)
  );
  for (let idx = 0; idx < settled.length; idx++) {
    const item = settled[idx];
    if (
      item.status === "rejected" ||
      (item.status === "fulfilled" && item.value.retry)
    ) {
      batchItemFailures.push({
        itemIdentifier: inFlightPromises[idx].messageId,
      });
    }
  }

  return { batchItemFailures };
};
