import { timingSafeEqual } from "node:crypto";
import { getMockApiKey } from "../shared/ssm-cache.mjs";
import { publishMockMetrics } from "../shared/metrics.mjs";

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
      UpdateCommand: docMod.UpdateCommand,
    }));
  }
  return ddbBundlePromise;
}

const MOCK_WINDOW_TABLE =
  process.env.MOCK_WINDOW_TABLE || "mock-api-rate-window";
const MAX_RPS = Number(process.env.MAX_RPS || 5);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function getHeader(headers, targetName) {
  if (!headers) return undefined;
  const lower = targetName.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === lower) return value;
  }
  return undefined;
}

function safeEqualSecret(provided, expected) {
  const a = Buffer.from(String(provided || ""), "utf8");
  const b = Buffer.from(String(expected || ""), "utf8");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

function jsonResponse(statusCode, payload, extraHeaders = {}) {
  return {
    statusCode,
    headers: { "Content-Type": "application/json", ...extraHeaders },
    body: JSON.stringify(payload),
  };
}

export const handler = async (event) => {
  const headers = event?.headers || {};
  const providedKey = String(getHeader(headers, "x-mock-api-key") || "");
  const expectedKey = await getMockApiKey();

  // Step 8a: Reject unauthorized or invalid JSON immediately (skip 8b ADD & 8c EMF)
  if (expectedKey && !safeEqualSecret(providedKey, expectedKey)) {
    return jsonResponse(401, { error: "Unauthorized: invalid X-Mock-Api-Key" });
  }

  let body = {};
  try {
    const rawBody = event?.isBase64Encoded
      ? Buffer.from(event.body || "", "base64").toString("utf8")
      : event?.body;
    body = typeof rawBody === "string" ? JSON.parse(rawBody) : rawBody ?? {};
  } catch {
    return jsonResponse(400, { error: "Invalid JSON body" });
  }

  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return jsonResponse(400, { error: "Request body must be a JSON object" });
  }

  // Step 8b: Atomic ADD req_count per second_epoch (app checks > MAX_RPS -> 429)
  const nowSec = Math.floor(Date.now() / 1000);
  const ttlEpoch = nowSec + 300;
  const { docClient, UpdateCommand } = await getDdbBundle();
  const counterRes = await docClient.send(
    new UpdateCommand({
      TableName: MOCK_WINDOW_TABLE,
      Key: { second_epoch: nowSec },
      UpdateExpression: "ADD req_count :one SET ttl_epoch = :ttl",
      ExpressionAttributeValues: {
        ":one": 1,
        ":ttl": ttlEpoch,
      },
      ReturnValues: "UPDATED_NEW",
    })
  );

  const countInWindow = Number(counterRes.Attributes?.req_count || 1);
  const isThrottled = countInWindow > MAX_RPS;

  // Step 8c: Emit Mock API EMF for ALL valid requests passing 8a
  publishMockMetrics({
    observedCountInSec: countInWindow,
    isThrottled429: isThrottled,
  });

  if (isThrottled) {
    return jsonResponse(
      429,
      {
        error: "Too Many Requests",
        message: `Hard rate limit of ${MAX_RPS} req/s exceeded`,
        observedRps: countInWindow,
      },
      { "Retry-After": "1" }
    );
  }

  const delayMs = Number(body.delayMs);
  if (Number.isFinite(delayMs) && delayMs > 0) {
    await sleep(Math.min(delayMs, 5000));
  }

  const simStatus = Number(body.simulateStatus);
  if (Number.isFinite(simStatus) && simStatus >= 400 && simStatus < 600) {
    return jsonResponse(simStatus, {
      status: "SIMULATED_ERROR",
      code: simStatus,
      requestId: getHeader(headers, "x-request-id") || "unknown",
    });
  }

  return jsonResponse(200, {
    status: "DELIVERED",
    requestId: getHeader(headers, "x-request-id") || "unknown",
    secondEpoch: nowSec,
    slotInSecond: countInWindow,
    processedAt: new Date().toISOString(),
  });
};
