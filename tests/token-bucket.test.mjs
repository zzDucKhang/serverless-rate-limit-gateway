import test from "node:test";
import assert from "node:assert/strict";
import {
  classifyMessage,
  calculateNextBucketState,
  parseRetryAfterMs,
} from "../src/shared/rate-limiters/token-bucket.mjs";
import {
  isSupportedService,
  getServiceConfig,
} from "../src/shared/service-registry.mjs";
import {
  getMockApiKey,
  setSsmFetcherForTest,
  resetMockApiKeyCache,
} from "../src/shared/ssm-cache.mjs";
import { handler as producerHandler } from "../src/producer/index.mjs";
import { sortAndParseRecords } from "../src/consumer/index.mjs";
import { handler as mockApiHandler } from "../src/mock-api/index.mjs";

test("1. Dual-Guard cho phep toi da 5 requests trong 1 giay va chan request thu 6", () => {
  let state = { tokens: 5, lastRefillMs: 1000, capacity: 5, refillRatePerSec: 5 };
  for (let i = 1; i <= 5; i++) {
    const res = calculateNextBucketState(state, 1000 + i * 50, "HIGH");
    assert.equal(res.allowed, true);
    state = {
      ...state,
      tokens: res.remainingTokens,
      lastRefillMs: res.nextLastRefillMs,
      windowSec: res.nextWindowSec,
      windowUsed: res.nextWindowUsed,
      agedUsed: res.nextAgedUsed,
      lastHighTs: res.nextLastHighTs,
    };
  }
  const blocked = calculateNextBucketState(state, 1500, "HIGH");
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.reason, "WINDOW_FULL");
});

test("2. Guard Band 850ms chan request o cuoi giay de bu do tre mang", () => {
  const state = { tokens: 5, lastRefillMs: 1000, capacity: 5, refillRatePerSec: 5 };
  const blocked = calculateNextBucketState(state, 1900, "HIGH");
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.reason, "GUARD_BAND");
  assert.equal(blocked.retryAfterMs, 110);
});

test("3. NORMAL_LOW bi chan tuyet doi khi High dang hoat dong (< 1100ms) du con nhieu token", () => {
  const state = {
    tokens: 4,
    lastRefillMs: 1100,
    windowSec: 2,
    windowUsed: 0,
    lastHighTs: 1100,
  };
  const lowDenied = calculateNextBucketState(state, 2050, "NORMAL_LOW");
  assert.equal(lowDenied.allowed, false);
  assert.equal(lowDenied.reason, "YIELD_TO_HIGH");

  const highAllowed = calculateNextBucketState(state, 2050, "HIGH");
  assert.equal(highAllowed.allowed, true);
});

test("4. NORMAL_LOW duoc lay token khi High ranh >= 1100ms va du token headroom (>= 2)", () => {
  const state = {
    tokens: 2,
    lastRefillMs: 2200,
    windowSec: 2,
    windowUsed: 1,
    lastHighTs: 1000,
  };
  const lowAllowed = calculateNextBucketState(state, 2250, "NORMAL_LOW");
  assert.equal(lowAllowed.allowed, true);
  assert.equal(lowAllowed.reason, "ADMITTED");
});

test("5. NORMAL_LOW giu lai toi thieu 1 token du phong (RESERVE_HEADROOM) ngay ca khi High ranh", () => {
  const state = {
    tokens: 1.4,
    lastRefillMs: 2200,
    windowSec: 2,
    windowUsed: 1,
    lastHighTs: 1000,
  };
  const lowBlocked = calculateNextBucketState(state, 2200, "NORMAL_LOW");
  assert.equal(lowBlocked.allowed, false);
  assert.equal(lowBlocked.reason, "RESERVE_HEADROOM");
  assert.ok(lowBlocked.retryAfterMs > 0);
});

test("6. Promotion kieu MLFQ: Low cho >= 15s thang hang AGED_LOW va lay duoc 1 slot/giay khi High ban", () => {
  const msg = { priority: "low", enqueuedAtMs: 1000 };
  assert.equal(classifyMessage(msg, 10000, 15000), "NORMAL_LOW");
  assert.equal(classifyMessage(msg, 16500, 15000), "AGED_LOW");

  const busyHighState = {
    tokens: 1.5,
    lastRefillMs: 16400,
    windowSec: 16,
    windowUsed: 3,
    agedUsed: 0,
    lastHighTs: 16450,
  };
  const firstAged = calculateNextBucketState(busyHighState, 16500, "AGED_LOW");
  assert.equal(firstAged.allowed, true);
  assert.equal(firstAged.nextAgedUsed, 1);

  const secondAged = calculateNextBucketState(
    { ...busyHighState, agedUsed: 1 },
    16600,
    "AGED_LOW"
  );
  assert.equal(secondAged.allowed, false);
  assert.equal(secondAged.reason, "AGED_QUOTA_REACHED");
});

test("7. AGED_LOW duoc xa het bang thong khi High ranh >= 1100ms (tranh nghen 1 req/s)", () => {
  const idleHighState = {
    tokens: 3,
    lastRefillMs: 16000,
    windowSec: 16,
    windowUsed: 2,
    agedUsed: 1,
    lastHighTs: 15000,
  };
  const allowed = calculateNextBucketState(idleHighState, 16500, "AGED_LOW");
  assert.equal(allowed.allowed, true);
});

test("8. Circuit Breaker chan toan bo request khi blockedUntilMs > nowMs", () => {
  const state = { tokens: 5, lastRefillMs: 1000, blockedUntilMs: 2500 };
  const blocked = calculateNextBucketState(state, 1500, "HIGH");
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.reason, "CIRCUIT_OPEN");
});

test("9. Service Registry tu choi service la va tra cau hinh chuan cho default-mock-api", () => {
  assert.equal(isSupportedService("default-mock-api"), true);
  assert.equal(isSupportedService("unknown-api"), false);
  assert.throws(() => getServiceConfig("unknown-api"));
});

test("10. Producer tra 202 kem expiresAtMs va chan header/service/JSON khong hop le voi 400", async () => {
  const okRes = await producerHandler({
    headers: { "x-priority": "HIGH", "X-Target-Service": "default-mock-api" },
    body: JSON.stringify({ requestId: "req-v3-1", payload: { otp: "999888" } }),
  });
  assert.equal(okRes.statusCode, 202);
  const okBody = JSON.parse(okRes.body);
  assert.equal(okBody.priority, "high");
  assert.ok(okBody.expiresAtMs > okBody.enqueuedAtMs);

  const badPriority = await producerHandler({
    headers: { "X-Priority": "urgent" },
    body: "{}",
  });
  assert.equal(badPriority.statusCode, 400);

  const badSvc = await producerHandler({
    headers: { "X-Target-Service": "invalid-svc" },
    body: "{}",
  });
  assert.equal(badSvc.statusCode, 400);

  const badJson = await producerHandler({ headers: {}, body: "{broken" });
  assert.equal(badJson.statusCode, 400);

  const arrayBody = await producerHandler({ headers: {}, body: "[1,2,3]" });
  assert.equal(arrayBody.statusCode, 400);
});

test("11. Producer chan payload vuot qua gioi han 256 KB cua SQS", async () => {
  const bigPayload = "x".repeat(260 * 1024);
  const res = await producerHandler({
    headers: { "X-Priority": "low" },
    body: JSON.stringify({ payload: { data: bigPayload } }),
  });
  assert.equal(res.statusCode, 400);
});

test("12. Producer ho tro Idempotency-Key va chan requestId non-string hoac ttlSeconds khong hop le", async () => {
  const withHeader = await producerHandler({
    headers: { "X-Priority": "high", "Idempotency-Key": "idem-key-123" },
    body: JSON.stringify({ requestId: "ignored-when-header-present", payload: {} }),
  });
  assert.equal(withHeader.statusCode, 202);
  assert.equal(JSON.parse(withHeader.body).requestId, "idem-key-123");

  const nonStringId = await producerHandler({
    headers: { "X-Priority": "low" },
    body: JSON.stringify({ requestId: 12345, payload: {} }),
  });
  assert.equal(nonStringId.statusCode, 400);

  const tooLongTtl = await producerHandler({
    headers: { "X-Priority": "low" },
    body: JSON.stringify({ ttlSeconds: 999999, payload: {} }),
  });
  assert.equal(tooLongTtl.statusCode, 400);

  const negativeTtl = await producerHandler({
    headers: { "X-Priority": "low" },
    body: JSON.stringify({ ttlSeconds: -5, payload: {} }),
  });
  assert.equal(negativeTtl.statusCode, 400);
});

test("13. parseRetryAfterMs xu ly delay-seconds, HTTP-date, clamp 250-30000ms va gia tri loi", () => {
  const now = Date.UTC(2026, 11, 23, 0, 0, 0);
  assert.equal(parseRetryAfterMs("2", { nowMs: now }), 2000);
  assert.equal(parseRetryAfterMs("0", { nowMs: now }), 250);
  assert.equal(parseRetryAfterMs("3600", { nowMs: now }), 30000);
  assert.equal(
    parseRetryAfterMs("Wed, 23 Dec 2026 00:00:05 GMT", { nowMs: now }),
    5000
  );
  assert.equal(
    parseRetryAfterMs("Wed, 23 Dec 2026 05:00:00 GMT", { nowMs: now }),
    30000
  );
  assert.equal(parseRetryAfterMs("not-a-date", { defaultMs: 1200, nowMs: now }), 1200);
});

test("14. ssm-cache ho tro TTL, in-flight deduplication va forceRefresh khi xoay vong key", async () => {
  let callCount = 0;
  let secretVersion = "secret-v1";
  setSsmFetcherForTest(async () => {
    callCount++;
    await new Promise((r) => setTimeout(r, 15));
    return secretVersion;
  });

  try {
    const [k1, k2, k3] = await Promise.all([
      getMockApiKey({ nowMs: 1000 }),
      getMockApiKey({ nowMs: 1000 }),
      getMockApiKey({ nowMs: 1000 }),
    ]);
    assert.equal(k1, "secret-v1");
    assert.equal(k2, "secret-v1");
    assert.equal(k3, "secret-v1");
    assert.equal(callCount, 1);

    const hit = await getMockApiKey({ nowMs: Date.now() + 60_000 });
    assert.equal(hit, "secret-v1");
    assert.equal(callCount, 1);

    secretVersion = "secret-v2";
    const refreshed = await getMockApiKey({ forceRefresh: true });
    assert.equal(refreshed, "secret-v2");
    assert.equal(callCount, 2);

    secretVersion = "secret-v3";
    const expiredRefresh = await getMockApiKey({
      nowMs: Date.now() + 6 * 60 * 1000,
    });
    assert.equal(expiredRefresh, "secret-v3");
    assert.equal(callCount, 3);
  } finally {
    setSsmFetcherForTest(null);
    resetMockApiKeyCache();
  }
});

test("15. sortAndParseRecords sap xep batch theo enqueuedAtMs ASC va bo qua JSON loi", () => {
  const records = [
    {
      messageId: "m-new",
      body: JSON.stringify({ requestId: "r3", enqueuedAtMs: 3000 }),
    },
    { messageId: "m-bad", body: "{not-json" },
    {
      messageId: "m-old",
      body: JSON.stringify({ requestId: "r1", enqueuedAtMs: 1000 }),
    },
    {
      messageId: "m-mid",
      body: JSON.stringify({ requestId: "r2", enqueuedAtMs: 2000 }),
    },
  ];
  const sorted = sortAndParseRecords(records, "test-req-id");
  assert.deepEqual(
    sorted.map((x) => x.envelope.requestId),
    ["r1", "r2", "r3"]
  );
});

test("16. Mock API tu choi sai X-Mock-Api-Key (401) va JSON loi (400) truoc khi cham DynamoDB", async () => {
  setSsmFetcherForTest(async () => "expected-secret-key");
  try {
    const unauth = await mockApiHandler({
      headers: { "x-mock-api-key": "wrong-key" },
      body: JSON.stringify({ ping: true }),
    });
    assert.equal(unauth.statusCode, 401);

    const badJson = await mockApiHandler({
      headers: { "x-mock-api-key": "expected-secret-key" },
      body: "{bad",
    });
    assert.equal(badJson.statusCode, 400);

    const arrayBody = await mockApiHandler({
      headers: { "x-mock-api-key": "expected-secret-key" },
      body: "[1,2]",
    });
    assert.equal(arrayBody.statusCode, 400);
  } finally {
    setSsmFetcherForTest(null);
    resetMockApiKeyCache();
  }
});
