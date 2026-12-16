let ddbBundlePromise = null;

async function getDdbBundle() {
  if (!ddbBundlePromise) {
    ddbBundlePromise = Promise.all([
      import("@aws-sdk/client-dynamodb"),
      import("@aws-sdk/lib-dynamodb"),
    ]).then(([ddbMod, docMod]) => ({
      docClient: docMod.DynamoDBDocumentClient.from(new ddbMod.DynamoDBClient({})),
      GetCommand: docMod.GetCommand,
      PutCommand: docMod.PutCommand,
      UpdateCommand: docMod.UpdateCommand,
    }));
  }
  return ddbBundlePromise;
}

export const DEFAULT_GUARD_START_MS = Number(process.env.GUARD_START_MS || 850);
export const DEFAULT_AGED_QUOTA = Number(process.env.AGED_QUOTA || 1);
// > 1000ms để giữ trạng thái ưu tiên High xuyên qua khoảng nghỉ cuối giây (Guard Band)
export const DEFAULT_HIGH_IDLE_MS = Number(process.env.HIGH_IDLE_MS || 1100);

/**
 * Phân loại gói tin theo cơ chế Priority Scheduling with Aging (promotion kiểu MLFQ)
 */
export function classifyMessage(msg, nowMs, agingThresholdMs = 15000) {
  if (msg.priority === "high") return "HIGH";
  if (agingThresholdMs > 0 && nowMs - msg.enqueuedAtMs >= agingThresholdMs) {
    return "AGED_LOW";
  }
  return "NORMAL_LOW";
}

/**
 * Hàm thuần tính toán cấp phát token với Dual-Guard (Token Bucket + Fixed Window + Guard Band)
 */
export function calculateNextBucketState(state, nowMs, msgClass = "HIGH", options = {}) {
  const capacity = state.capacity ?? 5;
  const refillRatePerSec = state.refillRatePerSec ?? 5;
  const guardStartMs = options.guardStartMs ?? DEFAULT_GUARD_START_MS;
  const agedQuota = options.agedQuota ?? DEFAULT_AGED_QUOTA;
  const highIdleMs = options.highIdleMs ?? DEFAULT_HIGH_IDLE_MS;

  const nowSec = Math.floor(nowMs / 1000);
  const msInSec = nowMs % 1000;
  const windowSec = state.windowSec ?? nowSec;
  const windowUsed = windowSec === nowSec ? (state.windowUsed ?? 0) : 0;
  const agedUsed = windowSec === nowSec ? (state.agedUsed ?? 0) : 0;
  const lastHighTs = state.lastHighTs ?? 0;
  const blockedUntilMs = state.blockedUntilMs ?? 0;

  const elapsedMs = Math.max(0, nowMs - (state.lastRefillMs ?? nowMs));
  const refilledTokens = (elapsedMs / 1000) * refillRatePerSec;
  const availableTokens = Math.min(capacity, (state.tokens ?? capacity) + refilledTokens);

  // 1. Kiểm tra Circuit Breaker (khi Mock API trả 429/5xx)
  if (nowMs < blockedUntilMs) {
    return {
      allowed: false,
      reason: "CIRCUIT_OPEN",
      retryAfterMs: Math.max(50, blockedUntilMs - nowMs),
    };
  }

  // 2. Guard Band cuối giây (tránh trễ mạng đẩy request sang cửa sổ giây kế tiếp)
  if (msInSec >= guardStartMs) {
    return {
      allowed: false,
      reason: "GUARD_BAND",
      retryAfterMs: 1000 - msInSec + 10,
    };
  }

  // 3. Trần cứng 5 req/s trong cửa sổ giây hiện tại
  if (windowUsed >= capacity) {
    return {
      allowed: false,
      reason: "WINDOW_FULL",
      retryAfterMs: 1000 - msInSec + 10,
    };
  }

  // 4. Lượng token khả dụng tối thiểu
  if (availableTokens < 1) {
    const missingTokens = 1 - availableTokens;
    return {
      allowed: false,
      reason: "NO_TOKENS",
      retryAfterMs: Math.max(20, Math.ceil((missingTokens / refillRatePerSec) * 1000)),
    };
  }

  // 5. Luật điều phối ưu tiên (HIGH / AGED_LOW / NORMAL_LOW)
  const isHighIdle = lastHighTs === 0 || nowMs - lastHighTs >= highIdleMs;

  if (msgClass === "AGED_LOW") {
    const canAdmitAged = agedUsed < agedQuota || isHighIdle;
    if (!canAdmitAged) {
      return { allowed: false, reason: "AGED_QUOTA_REACHED", retryAfterMs: 150 };
    }
  } else if (msgClass === "NORMAL_LOW") {
    if (!isHighIdle) {
      return { allowed: false, reason: "YIELD_TO_HIGH", retryAfterMs: 150 };
    }
    // Khi High rảnh, giữ lại tối thiểu 1 token dự phòng cho burst đột ngột của High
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
    nextLastRefillMs: nowMs,
    nextWindowSec: nowSec,
    nextWindowUsed: windowUsed + 1,
    nextAgedUsed: msgClass === "AGED_LOW" ? agedUsed + 1 : agedUsed,
    nextLastHighTs: msgClass === "HIGH" ? nowMs : lastHighTs,
    retryAfterMs: 0,
  };
}

/**
 * Xin cấp 1 token từ DynamoDB dùng ConsistentRead + Optimistic Locking theo version
 */
export async function tryAcquireTokenFromDynamoDB({
  tableName,
  serviceId = "default-mock-api",
  capacity = 5,
  refillRatePerSec = 5,
  msg,
  agingThresholdMs = 15000,
}) {
  const { docClient, GetCommand, PutCommand, UpdateCommand } = await getDdbBundle();
  const nowMs = Date.now();
  const msgClass = classifyMessage(msg, nowMs, agingThresholdMs);

  const current = await docClient.send(
    new GetCommand({
      TableName: tableName,
      Key: { service_id: serviceId },
      ConsistentRead: true,
    })
  );

  // Khởi tạo item lần đầu nếu bảng trống
  if (!current.Item) {
    const initDecision = calculateNextBucketState(
      { tokens: capacity, lastRefillMs: nowMs, capacity, refillRatePerSec },
      nowMs,
      msgClass
    );
    if (!initDecision.allowed) return { ...initDecision, msgClass };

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
        ConditionExpression: "version = :expectedVer",
        ExpressionAttributeValues: {
          ":tokens": decision.remainingTokens,
          ":refillMs": decision.nextLastRefillMs,
          ":wSec": decision.nextWindowSec,
          ":wUsed": decision.nextWindowUsed,
          ":aUsed": decision.nextAgedUsed,
          ":highTs": decision.nextLastHighTs,
          ":nextVer": expectedVer + 1,
          ":expectedVer": expectedVer,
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

/**
 * Kích hoạt Circuit Breaker (chỉ gia hạn thêm, không ghi đè mốc block ngắn hơn)
 */
export async function tripCircuitBreakerInDynamoDB({
  tableName,
  serviceId = "default-mock-api",
  blockDurationMs = 1000,
}) {
  const { docClient, UpdateCommand } = await getDdbBundle();
  const blockedUntil = Date.now() + Math.max(250, blockDurationMs);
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
  } catch {
    // Bỏ qua nếu item chưa khởi tạo hoặc đã có mốc block dài hơn
  }
}