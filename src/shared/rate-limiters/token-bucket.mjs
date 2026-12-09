/**
 * Tính toán trạng thái tiếp theo của Token Bucket (Pure function - chạy được cả local và AWS)
 */
export function calculateNextBucketState(
  { tokens, lastRefillMs, capacity = 5, refillRatePerSec = 5 },
  nowMs = Date.now()
) {
  const elapsedMs = Math.max(0, nowMs - lastRefillMs);
  const refilledTokens = (elapsedMs / 1000) * refillRatePerSec;
  const availableTokens = Math.min(capacity, tokens + refilledTokens);

  if (availableTokens >= 1) {
    return {
      allowed: true,
      remainingTokens: Number((availableTokens - 1).toFixed(4)),
      nextLastRefillMs: nowMs,
      retryAfterMs: 0,
    };
  }

  const missingTokens = 1 - availableTokens;
  const retryAfterMs = Math.ceil((missingTokens / refillRatePerSec) * 1000);

  return {
    allowed: false,
    remainingTokens: Number(availableTokens.toFixed(4)),
    nextLastRefillMs: lastRefillMs,
    retryAfterMs,
  };
}

/**
 * Xin cấp 1 token từ bảng DynamoDB với Optimistic Locking (ConditionExpression)
 */
export async function tryAcquireTokenFromDynamoDB({
  tableName,
  serviceId = "default-mock-api",
  capacity = 5,
  refillRatePerSec = 5,
}) {
  const { DynamoDBClient } = await import("@aws-sdk/client-dynamodb");
  const { DynamoDBDocumentClient, GetCommand, PutCommand, UpdateCommand } = await import(
    "@aws-sdk/lib-dynamodb"
  );

  const docClient = DynamoDBDocumentClient.from(new DynamoDBClient({}));
  const nowMs = Date.now();

  const current = await docClient.send(
    new GetCommand({ TableName: tableName, Key: { service_id: serviceId } })
  );

  if (!current.Item) {
    try {
      await docClient.send(
        new PutCommand({
          TableName: tableName,
          Item: {
            service_id: serviceId,
            tokens: capacity - 1,
            capacity,
            refill_rate: refillRatePerSec,
            last_refill_ms: nowMs,
          },
          ConditionExpression: "attribute_not_exists(service_id)",
        })
      );
      return { allowed: true, remainingTokens: capacity - 1, retryAfterMs: 0 };
    } catch (err) {
      if (err.name === "ConditionalCheckFailedException") {
        return { allowed: false, remainingTokens: 0, retryAfterMs: 50 };
      }
      throw err;
    }
  }

  const decision = calculateNextBucketState(
    {
      tokens: current.Item.tokens,
      lastRefillMs: current.Item.last_refill_ms,
      capacity: current.Item.capacity ?? capacity,
      refillRatePerSec: current.Item.refill_rate ?? refillRatePerSec,
    },
    nowMs
  );

  if (!decision.allowed) return decision;

  try {
    await docClient.send(
      new UpdateCommand({
        TableName: tableName,
        Key: { service_id: serviceId },
        UpdateExpression: "SET tokens = :newTokens, last_refill_ms = :nowMs",
        ConditionExpression: "last_refill_ms = :expectedTs",
        ExpressionAttributeValues: {
          ":newTokens": decision.remainingTokens,
          ":nowMs": decision.nextLastRefillMs,
          ":expectedTs": current.Item.last_refill_ms,
        },
      })
    );
    return decision;
  } catch (err) {
    if (err.name === "ConditionalCheckFailedException") {
      return { allowed: false, remainingTokens: current.Item.tokens, retryAfterMs: 50 };
    }
    throw err;
  }
}