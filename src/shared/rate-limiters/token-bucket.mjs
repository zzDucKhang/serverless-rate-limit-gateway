let ddbBundlePromise = null;

async function getDdbBundle() {
  if (!ddbBundlePromise) {
    ddbBundlePromise = Promise.all([
      import("@aws-sdk/client-dynamodb"),
      import("@aws-sdk/lib-dynamodb"),
    ]).then(([ddbMod, docMod]) => ({
      docClient: docMod.DynamoDBDocumentClient.from(
        new ddbMod.DynamoDBClient({ maxAttempts: 2 })
      ),
      GetCommand: docMod.GetCommand,
      PutCommand: docMod.PutCommand,
      UpdateCommand: docMod.UpdateCommand,
    }));
  }
  return ddbBundlePromise;
}

export const DEFAULT_GUARD_START_MS = Number(process.env.GUARD_START_MS || 850);
export const DEFAULT_AGED_QUOTA = Number(process.env.AGED_QUOTA || 1);
export const DEFAULT_HIGH_IDLE_MS = Number(process.env.HIGH_IDLE_MS || 1100);
export const DEFAULT_CB_5XX_THRESHOLD = Number(
  process.env.CB_5XX_THRESHOLD || 3
);
export const MIN_CB_BLOCK_MS = 250;
export const MAX_CB_BLOCK_MS = 30000;

export function parseRetryAfterMs(
  headerVal,
  {
    defaultMs = 1000,
    minMs = MIN_CB_BLOCK_MS,
    maxMs = MAX_CB_BLOCK_MS,
    nowMs = Date.now(),
  } = {}
) {
  const clamp = (ms) => Math.min(maxMs, Math.max(minMs, Math.round(ms)));
  if (headerVal === undefined || headerVal === null) {
    return clamp(defaultMs);
  }
  const trimmed = String(headerVal).trim();
  if (!trimmed) {
    return clamp(defaultMs);
  }
  if (/^\d+(\.\d+)?$/.test(trimmed)) {
    return clamp(Number(trimmed) * 1000);
  }
  const parsedDateMs = Date.parse(trimmed);
  if (Number.isFinite(parsedDateMs)) {
    return clamp(parsedDateMs - nowMs);
  }
  return clamp(defaultMs);
}

export function classifyMessage(msg, nowMs, agingThresholdMs = 15000) {
  if (msg.priority === "high") return "HIGH";
  if (agingThresholdMs > 0 && nowMs - msg.enqueuedAtMs >= agingThresholdMs) {
    return "AGED_LOW";
  }
  return "NORMAL_LOW";
}

export function calculateNextBucketState(
  state,
  nowMs,
  msgClass = "HIGH",
  options = {}
) {
  const capacity = state.capacity ?? 5;
  const refillRatePerSec = state.refillRatePerSec ?? 5;
  const guardStartMs = options.guardStartMs ?? DEFAULT_GUARD_START_MS;
  const agedQuota = options.agedQuota ?? DEFAULT_AGED_QUOTA;
  const highIdleMs = options.highIdleMs ?? DEFAULT_HIGH_IDLE_MS;

  const effectiveNowMs = Math.max(nowMs, state.lastRefillMs ?? nowMs);
  const nowSec = Math.floor(effectiveNowMs / 1000);
  const msInSec = effectiveNowMs % 1000;

  const windowSec = state.windowSec ?? nowSec;
  const windowUsed = windowSec === nowSec ? state.windowUsed ?? 0 : 0;
  const agedUsed = windowSec === nowSec ? state.agedUsed ?? 0 : 0;
  const lastHighTs = state.lastHighTs ?? 0;
  const blockedUntilMs = state.blockedUntilMs ?? 0;

  const elapsedMs = Math.max(
    0,
    effectiveNowMs - (state.lastRefillMs ?? effectiveNowMs)
  );
  const refilledTokens = (elapsedMs / 1000) * refillRatePerSec;
  const availableTokens = Math.min(
    capacity,
    (state.tokens ?? capacity) + refilledTokens
  );

  if (effectiveNowMs < blockedUntilMs) {
    return {
      allowed: false,
      reason: "CIRCUIT_OPEN",
      retryAfterMs: Math.max(50, blockedUntilMs - effectiveNowMs),
    };
  }

  if (msInSec >= guardStartMs) {
    return {
      allowed: false,
      reason: "GUARD_BAND",
      retryAfterMs: 1000 - msInSec + 10,
    };
  }

  if (windowUsed >= capacity) {
    return {
      allowed: false,
      reason: "WINDOW_FULL",
      retryAfterMs: 1000 - msInSec + 10,
    };
  }

  if (availableTokens < 1) {
    const missingTokens = 1 - availableTokens;
    return {
      allowed: false,
      reason: "NO_TOKENS",
      retryAfterMs: Math.max(
        20,
        Math.ceil((missingTokens / refillRatePerSec) * 1000)
      ),
    };
  }

  const isHighIdle =
    lastHighTs === 0 || effectiveNowMs - lastHighTs >= highIdleMs;
  if (msgClass === "AGED_LOW") {
    const canAdmitAged = agedUsed < agedQuota || isHighIdle;
    if (!canAdmitAged) {
      return {
        allowed: false,
        reason: "AGED_QUOTA_REACHED",
        retryAfterMs: 150,
      };
    }
  } else if (msgClass === "NORMAL_LOW") {
    if (!isHighIdle) {
      return {
        allowed: false,
        reason: "YIELD_TO_HIGH",
        retryAfterMs: 150,
      };
    }
    if (availableTokens < 2) {
      const missingForHeadroom = 2 - availableTokens;
      return {
        allowed: false,
        reason: "RESERVE_HEADROOM",
        retryAfterMs: Math.max(
          20,
          Math.ceil((missingForHeadroom / refillRatePerSec) * 1000)
        ),
      };
    }
  }

  return {
    allowed: true,
    reason: "ADMITTED",
    remainingTokens: Number((availableTokens - 1).toFixed(4)),
    nextLastRefillMs: effectiveNowMs,
    nextWindowSec: nowSec,
    nextWindowUsed: windowUsed + 1,
    nextAgedUsed: msgClass === "AGED_LOW" ? agedUsed + 1 : agedUsed,
    nextLastHighTs:
      msgClass === "HIGH" ? Math.max(effectiveNowMs, lastHighTs) : lastHighTs,
    retryAfterMs: 0,
  };
}

export async function tryAcquireTokenFromDynamoDB({
  tableName,
  serviceId = "default-mock-api",
  capacity = 5,
  refillRatePerSec = 5,
  msg,
  agingThresholdMs = 15000,
}) {
  const { docClient, GetCommand, PutCommand, UpdateCommand } =
    await getDdbBundle();
  const nowMs = Date.now();
  const msgClass = classifyMessage(msg, nowMs, agingThresholdMs);

  const current = await docClient.send(
    new GetCommand({
      TableName: tableName,
      Key: { service_id: serviceId },
      ConsistentRead: true,
    })
  );

  if (!current.Item) {
    const initDecision = calculateNextBucketState(
      { tokens: capacity, lastRefillMs: nowMs, capacity, refillRatePerSec },
      nowMs,
      msgClass
    );
    if (!initDecision.allowed) {
      return { ...initDecision, msgClass };
    }
    try {
      await docClient.send(
        new PutCommand({
          TableName: tableName,
          Item: {
            service_id: serviceId,
            capacity,
            refill_rate: refillRatePerSec,
            tokens: initDecision.remainingTokens,
            last_refill_ms: initDecision.nextLastRefillMs,
            window_sec: initDecision.nextWindowSec,
            window_used: initDecision.nextWindowUsed,
            aged_used: initDecision.nextAgedUsed,
            last_high_ts: initDecision.nextLastHighTs,
            blocked_until_ms: 0,
            consecutive_5xx: 0,
            version: 1,
          },
          ConditionExpression: "attribute_not_exists(service_id)",
        })
      );
      return { ...initDecision, msgClass };
    } catch (err) {
      if (err.name === "ConditionalCheckFailedException") {
        return {
          allowed: false,
          reason: "LOCK_CONTENTION",
          msgClass,
          retryAfterMs: 20 + Math.floor(Math.random() * 40),
        };
      }
      throw err;
    }
  }

  const item = current.Item;
  const decision = calculateNextBucketState(
    {
      tokens: item.tokens,
      lastRefillMs: item.last_refill_ms,
      capacity: item.capacity ?? capacity,
      refillRatePerSec: item.refill_rate ?? refillRatePerSec,
      windowSec: item.window_sec,
      windowUsed: item.window_used,
      agedUsed: item.aged_used,
      lastHighTs: item.last_high_ts,
      blockedUntilMs: item.blocked_until_ms,
    },
    nowMs,
    msgClass
  );

  if (!decision.allowed) {
    return { ...decision, msgClass };
  }

  const expectedVer = item.version ?? 0;
  try {
    await docClient.send(
      new UpdateCommand({
        TableName: tableName,
        Key: { service_id: serviceId },
        UpdateExpression:
          "SET tokens = :tokens, last_refill_ms = :refillMs, window_sec = :wSec, " +
          "window_used = :wUsed, aged_used = :aUsed, last_high_ts = :highTs, version = :nextVer",
        ConditionExpression:
          "version = :expectedVer OR (attribute_not_exists(version) AND :expectedVer = :zero)",
        ExpressionAttributeValues: {
          ":tokens": decision.remainingTokens,
          ":refillMs": decision.nextLastRefillMs,
          ":wSec": decision.nextWindowSec,
          ":wUsed": decision.nextWindowUsed,
          ":aUsed": decision.nextAgedUsed,
          ":highTs": decision.nextLastHighTs,
          ":nextVer": expectedVer + 1,
          ":expectedVer": expectedVer,
          ":zero": 0,
        },
      })
    );
    return { ...decision, msgClass };
  } catch (err) {
    if (err.name === "ConditionalCheckFailedException") {
      return {
        allowed: false,
        reason: "LOCK_CONTENTION",
        msgClass,
        retryAfterMs: 20 + Math.floor(Math.random() * 40),
      };
    }
    throw err;
  }
}

export async function tripCircuitBreakerInDynamoDB({
  tableName,
  serviceId = "default-mock-api",
  blockDurationMs = 1000,
}) {
  const { docClient, UpdateCommand } = await getDdbBundle();
  const clampedMs = Math.min(
    MAX_CB_BLOCK_MS,
    Math.max(MIN_CB_BLOCK_MS, Math.round(blockDurationMs))
  );
  const blockedUntil = Date.now() + clampedMs;
  try {
    await docClient.send(
      new UpdateCommand({
        TableName: tableName,
        Key: { service_id: serviceId },
        UpdateExpression: "SET blocked_until_ms = :blockedUntil",
        ConditionExpression:
          "attribute_exists(service_id) AND (attribute_not_exists(blocked_until_ms) OR blocked_until_ms < :blockedUntil)",
        ExpressionAttributeValues: {
          ":blockedUntil": blockedUntil,
        },
      })
    );
  } catch (err) {
    if (err?.name !== "ConditionalCheckFailedException") {
      console.warn(
        JSON.stringify({
          event: "TRIP_CB_DDB_FAILED",
          serviceId,
          error: err?.message,
        })
      );
    }
  }
}

export async function recordUpstreamFailureInDynamoDB({
  tableName,
  serviceId = "default-mock-api",
  isThrottled429 = false,
  retryAfterHeader = null,
  threshold = DEFAULT_CB_5XX_THRESHOLD,
}) {
  if (isThrottled429) {
    const blockDurationMs = parseRetryAfterMs(retryAfterHeader, {
      defaultMs: 1000,
      minMs: MIN_CB_BLOCK_MS,
      maxMs: MAX_CB_BLOCK_MS,
    });
    await tripCircuitBreakerInDynamoDB({
      tableName,
      serviceId,
      blockDurationMs,
    });
    return { tripped: true, blockDurationMs, consecutive5xx: null };
  }

  const { docClient, UpdateCommand } = await getDdbBundle();
  try {
    const res = await docClient.send(
      new UpdateCommand({
        TableName: tableName,
        Key: { service_id: serviceId },
        UpdateExpression:
          "SET consecutive_5xx = if_not_exists(consecutive_5xx, :zero) + :one",
        ConditionExpression: "attribute_exists(service_id)",
        ExpressionAttributeValues: {
          ":zero": 0,
          ":one": 1,
        },
        ReturnValues: "UPDATED_NEW",
      })
    );
    const consecutive5xx = Number(res.Attributes?.consecutive_5xx || 1);
    if (consecutive5xx >= threshold) {
      await tripCircuitBreakerInDynamoDB({
        tableName,
        serviceId,
        blockDurationMs: 1000,
      });
      return { tripped: true, blockDurationMs: 1000, consecutive5xx };
    }
    return { tripped: false, blockDurationMs: 0, consecutive5xx };
  } catch (err) {
    if (err?.name !== "ConditionalCheckFailedException") {
      console.warn(
        JSON.stringify({
          event: "RECORD_UPSTREAM_FAILURE_FAILED",
          serviceId,
          error: err?.message,
        })
      );
    }
    return { tripped: false, blockDurationMs: 0, consecutive5xx: 0 };
  }
}

export async function resetConsecutiveFailuresInDynamoDB({
  tableName,
  serviceId = "default-mock-api",
}) {
  const { docClient, UpdateCommand } = await getDdbBundle();
  try {
    await docClient.send(
      new UpdateCommand({
        TableName: tableName,
        Key: { service_id: serviceId },
        UpdateExpression: "SET consecutive_5xx = :zero",
        ConditionExpression:
          "attribute_exists(service_id) AND attribute_exists(consecutive_5xx) AND consecutive_5xx > :zero",
        ExpressionAttributeValues: {
          ":zero": 0,
        },
      })
    );
  } catch (err) {
    if (err?.name !== "ConditionalCheckFailedException") {
      console.warn(
        JSON.stringify({
          event: "RESET_CONSECUTIVE_5XX_FAILED",
          serviceId,
          error: err?.message,
        })
      );
    }
  }
}
