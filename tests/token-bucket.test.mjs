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
import {
  handler as consumerHandler,
  sortAndParseRecords,
  clampVisibilitySec,
  setConsumerDepsForTest,
  resetConsumerDepsForTest,
} from "../src/consumer/index.mjs";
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
    body: JSON.stringify({
      requestId: "ignored-when-header-present",
      payload: {},
    }),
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

  const stringTtl = await producerHandler({
    headers: { "X-Priority": "low" },
    body: JSON.stringify({ ttlSeconds: "10", payload: {} }),
  });
  assert.equal(stringTtl.statusCode, 400);

  const subOneTtl = await producerHandler({
    headers: { "X-Priority": "low" },
    body: JSON.stringify({ ttlSeconds: 0.5, payload: {} }),
  });
  assert.equal(subOneTtl.statusCode, 400);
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
  assert.equal(
    parseRetryAfterMs("not-a-date", { defaultMs: 1200, nowMs: now }),
    1200
  );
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

test("17. ssm-cache: cacheEpoch ngan non-force fetch (P1) ghi de key moi tu forceRefresh (P2)", async () => {
  let resolveP1;
  let fetchCalls = 0;
  setSsmFetcherForTest(async () => {
    fetchCalls += 1;
    if (fetchCalls === 1) {
      return new Promise((resolve) => {
        resolveP1 = resolve;
      });
    }
    return "secret-v2-fresh";
  });

  try {
    const baseNow = Date.now();
    const p1 = getMockApiKey({ nowMs: baseNow });
    const p2Val = await getMockApiKey({ forceRefresh: true, nowMs: baseNow + 10 });
    assert.equal(p2Val, "secret-v2-fresh");

    resolveP1("secret-v1-stale");
    const p1Val = await p1;
    assert.equal(p1Val, "secret-v2-fresh");

    const cachedVal = await getMockApiKey({ nowMs: baseNow + 20 });
    assert.equal(cachedVal, "secret-v2-fresh");
    assert.equal(fetchCalls, 2);
  } finally {
    setSsmFetcherForTest(null);
    resetMockApiKeyCache();
  }
});

test("18. Dual-Guard: effectiveNowMs chong clock skew lui qua ranh gioi giay khong reset windowUsed", () => {
  const state = {
    tokens: 5,
    lastRefillMs: 5100,
    capacity: 5,
    refillRatePerSec: 5,
    windowSec: 5,
    windowUsed: 5,
  };
  const skewedDecision = calculateNextBucketState(state, 4950, "HIGH");
  assert.equal(skewedDecision.allowed, false);
  assert.equal(skewedDecision.reason, "WINDOW_FULL");
});

test("19. Consumer Early Exit (7c'): nha lock msg[i], ChangeVisibilityBatch(5s) va doi Promise.allSettled", async () => {
  const prevUrl = process.env.MOCK_API_URL;
  process.env.MOCK_API_URL = "https://mock.local/external/v1/notify";

  const releasedIds = [];
  const markedStatuses = [];
  const postponedBatches = [];
  let remainingMs = 20000;
  let acquireCount = 0;

  setConsumerDepsForTest({
    getMockApiKey: async () => "test-key",
    claimIdempotency: async () => true,
    markIdempotencyStatus: async (id, st) => {
      markedStatuses.push([id, st]);
    },
    releaseIdempotency: async (id) => {
      releasedIds.push(id);
    },
    postponeBatchVisibility: async (recs, delaySec) => {
      postponedBatches.push({
        ids: recs.map((r) => r.messageId),
        delaySec,
      });
    },
    resetConsecutiveFailuresInDynamoDB: async () => {},
    publishGatewayMetrics: () => {},
    tryAcquireTokenFromDynamoDB: async () => {
      acquireCount += 1;
      if (acquireCount === 1) {
        return { allowed: true, msgClass: "HIGH" };
      }
      remainingMs = 7500;
      return { allowed: false, reason: "WINDOW_FULL", retryAfterMs: 300, msgClass: "HIGH" };
    },
    fetchImpl: async () => ({
      status: 200,
      headers: new Map(),
      text: async () => "ok",
    }),
    sleep: async () => {},
  });

  try {
    const now = Date.now();
    const mkRecord = (mid, rid, offset) => ({
      messageId: mid,
      receiptHandle: `rh-${mid}`,
      eventSourceARN: "arn:aws:sqs:us-east-1:381491897911:rlg-high-priority-queue",
      attributes: { ApproximateReceiveCount: "1" },
      body: JSON.stringify({
        requestId: rid,
        serviceId: "default-mock-api",
        priority: "high",
        enqueuedAtMs: now + offset,
        expiresAtMs: now + 60000,
        payload: { ok: true },
      }),
    });

    const res = await consumerHandler(
      {
        Records: [
          mkRecord("m1", "r1", 0),
          mkRecord("m2", "r2", 1),
          mkRecord("m3", "r3", 2),
        ],
      },
      { awsRequestId: "test-early-exit", getRemainingTimeInMillis: () => remainingMs }
    );

    assert.deepEqual(markedStatuses, [["r1", "COMPLETED"]]);
    assert.deepEqual(releasedIds, ["r2"]);
    assert.deepEqual(postponedBatches, [{ ids: ["m2", "m3"], delaySec: 5 }]);
    assert.deepEqual(res.batchItemFailures, [
      { itemIdentifier: "m2" },
      { itemIdentifier: "m3" },
    ]);
  } finally {
    resetConsumerDepsForTest();
    if (prevUrl === undefined) delete process.env.MOCK_API_URL;
    else process.env.MOCK_API_URL = prevUrl;
  }
});

test("20. Consumer: co lap loi SSM forceRefresh khoi CB va guard remainingTime <= 4500ms", async () => {
  const prevUrl = process.env.MOCK_API_URL;
  process.env.MOCK_API_URL = "https://mock.local/external/v1/notify";

  let cbCalls = 0;
  let fetchCalls = 0;
  const postponed = [];
  const released = [];

  setConsumerDepsForTest({
    getMockApiKey: async ({ forceRefresh = false } = {}) => {
      if (forceRefresh) throw new Error("SSM throttled");
      return "old-key";
    },
    claimIdempotency: async () => true,
    releaseIdempotency: async (id) => released.push(id),
    postponeVisibility: async (_q, _rh, delay) => postponed.push(delay),
    recordUpstreamFailureInDynamoDB: async () => {
      cbCalls += 1;
    },
    publishGatewayMetrics: () => {},
    tryAcquireTokenFromDynamoDB: async () => ({ allowed: true, msgClass: "HIGH" }),
    fetchImpl: async () => {
      fetchCalls += 1;
      return { status: 401, headers: new Map(), text: async () => "unauth" };
    },
    sleep: async () => {},
  });

  try {
    const now = Date.now();
    const record = {
      messageId: "m-auth-1",
      receiptHandle: "rh-1",
      eventSourceARN: "arn:aws:sqs:us-east-1:381491897911:rlg-high-priority-queue",
      attributes: { ApproximateReceiveCount: "1" },
      body: JSON.stringify({
        requestId: "r-auth-1",
        serviceId: "default-mock-api",
        priority: "high",
        enqueuedAtMs: now,
        expiresAtMs: now + 60000,
        payload: {},
      }),
    };

    const res1 = await consumerHandler(
      { Records: [record] },
      { awsRequestId: "test-ssm-err", getRemainingTimeInMillis: () => 20000 }
    );
    assert.equal(cbCalls, 0);
    assert.equal(fetchCalls, 1);
    assert.deepEqual(released, ["r-auth-1"]);
    assert.deepEqual(res1.batchItemFailures, [{ itemIdentifier: "m-auth-1" }]);

    // Case 2: forceRefresh succeeds, but remainingMs drops <= 4500ms -> defer without 2nd HTTP call
    fetchCalls = 0;
    postponed.length = 0;
    let rem = 15000;
    setConsumerDepsForTest({
      getMockApiKey: async ({ forceRefresh = false } = {}) => {
        if (forceRefresh) {
          rem = 4000;
          return "fresh-key";
        }
        return "old-key";
      },
      claimIdempotency: async () => true,
      releaseIdempotency: async () => {},
      postponeVisibility: async (_q, _rh, delay) => postponed.push(delay),
      recordUpstreamFailureInDynamoDB: async () => {
        cbCalls += 1;
      },
      publishGatewayMetrics: () => {},
      tryAcquireTokenFromDynamoDB: async () => ({ allowed: true, msgClass: "HIGH" }),
      fetchImpl: async () => {
        fetchCalls += 1;
        return { status: 401, headers: new Map(), text: async () => "unauth" };
      },
      sleep: async () => {},
    });

    const res2 = await consumerHandler(
      { Records: [record] },
      { awsRequestId: "test-auth-low-time", getRemainingTimeInMillis: () => rem }
    );
    assert.equal(fetchCalls, 1);
    assert.equal(cbCalls, 0);
    assert.deepEqual(postponed, [5]);
    assert.deepEqual(res2.batchItemFailures, [{ itemIdentifier: "m-auth-1" }]);
  } finally {
    resetConsumerDepsForTest();
    if (prevUrl === undefined) delete process.env.MOCK_API_URL;
    else process.env.MOCK_API_URL = prevUrl;
  }
});

test("21. Consumer: SSM_PRELOAD_FAILED hoan ChangeVisibilityBatch(5s) thay vi treo 180s", async () => {
  const prevUrl = process.env.MOCK_API_URL;
  process.env.MOCK_API_URL = "https://mock.local/external/v1/notify";
  const postponedBatches = [];

  setConsumerDepsForTest({
    getMockApiKey: async () => {
      throw new Error("SSM unavailable");
    },
    postponeBatchVisibility: async (recs, delaySec) => {
      postponedBatches.push({ ids: recs.map((r) => r.messageId), delaySec });
    },
  });

  try {
    const now = Date.now();
    const res = await consumerHandler(
      {
        Records: [
          {
            messageId: "m-ssm-1",
            receiptHandle: "rh-1",
            eventSourceARN: "arn:aws:sqs:us-east-1:381491897911:rlg-low-priority-queue",
            body: JSON.stringify({
              requestId: "r-ssm-1",
              serviceId: "default-mock-api",
              priority: "low",
              enqueuedAtMs: now,
              expiresAtMs: now + 60000,
              payload: {},
            }),
          },
        ],
      },
      { awsRequestId: "test-preload-err", getRemainingTimeInMillis: () => 25000 }
    );
    assert.deepEqual(postponedBatches, [{ ids: ["m-ssm-1"], delaySec: 5 }]);
    assert.deepEqual(res.batchItemFailures, [{ itemIdentifier: "m-ssm-1" }]);
  } finally {
    resetConsumerDepsForTest();
    if (prevUrl === undefined) delete process.env.MOCK_API_URL;
    else process.env.MOCK_API_URL = prevUrl;
  }
});

test("22. Consumer: bo qua DUPLICATE_SKIPPED va MESSAGE_EXPIRED khong goi upstream", async () => {
  const prevUrl = process.env.MOCK_API_URL;
  process.env.MOCK_API_URL = "https://mock.local/external/v1/notify";
  let fetchCalls = 0;
  const metricEvents = [];

  setConsumerDepsForTest({
    getMockApiKey: async () => "valid-key",
    claimIdempotency: async () => false,
    publishGatewayMetrics: (m) => metricEvents.push(m),
    fetchImpl: async () => {
      fetchCalls += 1;
      return { status: 200, headers: new Map(), text: async () => "ok" };
    },
  });

  try {
    const now = Date.now();
    const res = await consumerHandler(
      {
        Records: [
          {
            messageId: "m-exp",
            receiptHandle: "rh-exp",
            eventSourceARN: "arn:aws:sqs:us-east-1:381491897911:rlg-low-priority-queue",
            body: JSON.stringify({
              requestId: "r-exp",
              serviceId: "default-mock-api",
              priority: "low",
              enqueuedAtMs: now - 20000,
              expiresAtMs: now - 1000,
              payload: {},
            }),
          },
          {
            messageId: "m-dup",
            receiptHandle: "rh-dup",
            eventSourceARN: "arn:aws:sqs:us-east-1:381491897911:rlg-high-priority-queue",
            body: JSON.stringify({
              requestId: "r-dup",
              serviceId: "default-mock-api",
              priority: "high",
              enqueuedAtMs: now,
              expiresAtMs: now + 60000,
              payload: {},
            }),
          },
        ],
      },
      { awsRequestId: "test-skip", getRemainingTimeInMillis: () => 25000 }
    );
    assert.equal(fetchCalls, 0);
    assert.deepEqual(res.batchItemFailures, []);
    assert.equal(metricEvents.length, 1);
    assert.equal(metricEvents[0].isExpired, true);
  } finally {
    resetConsumerDepsForTest();
    if (prevUrl === undefined) delete process.env.MOCK_API_URL;
    else process.env.MOCK_API_URL = prevUrl;
  }
});

test("23. False DLQ boundary check: Low queue chiu tai 10 chu ky (~270s) va thang hang AGED_LOW sau 15s", () => {
  const LAMBDA_TIMEOUT_SEC = 30;
  const SAFETY_MARGIN_SEC = 8;
  const EARLY_EXIT_VIS_SEC = 5;
  const LOW_MAX_RECEIVE = 10;
  const AGING_THRESHOLD_MS = 15000;

  const cycleSec = LAMBDA_TIMEOUT_SEC - SAFETY_MARGIN_SEC + EARLY_EXIT_VIS_SEC;
  const maxSurvivalSec = LOW_MAX_RECEIVE * cycleSec;
  assert.equal(cycleSec, 27);
  assert.equal(maxSurvivalSec, 270);

  // Under sustained HIGH saturation, a LOW message promoted at t=15s gets 1 AGED_LOW slot/sec
  const lowMsg = { priority: "low", enqueuedAtMs: 0 };
  assert.equal(classifyMessage(lowMsg, 14999, AGING_THRESHOLD_MS), "NORMAL_LOW");
  assert.equal(classifyMessage(lowMsg, 15000, AGING_THRESHOLD_MS), "AGED_LOW");

  // Even if 10 in-flight LOW messages (2 workers x batch 5) wait for 1 AGED slot/sec,
  // all 10 drain within 15s + 10s = 25s << 270s worst-case Early Exit budget
  const worstCaseDrainSec = AGING_THRESHOLD_MS / 1000 + 10;
  assert.ok(worstCaseDrainSec < maxSurvivalSec);

  // Verify prolonged Circuit Breaker open across all 10 cycles reaches maxReceiveCount
  let state = {
    tokens: 5,
    lastRefillMs: 0,
    capacity: 5,
    refillRatePerSec: 5,
    blockedUntilMs: maxSurvivalSec * 1000 + 5000,
  };
  let receiveCount = 0;
  for (let c = 0; c < LOW_MAX_RECEIVE; c++) {
    const tMs = c * cycleSec * 1000 + 100;
    const dec = calculateNextBucketState(state, tMs, "AGED_LOW");
    assert.equal(dec.allowed, false);
    assert.equal(dec.reason, "CIRCUIT_OPEN");
    receiveCount += 1;
  }
  assert.equal(receiveCount, LOW_MAX_RECEIVE);
});

test("24. Consumer: HTTP 408 duoc retry + ghi nhan CB, con HTTP 400 bi DROPPED_400 khong retry", async () => {
  const prevUrl = process.env.MOCK_API_URL;
  process.env.MOCK_API_URL = "https://mock.local/external/v1/notify";
  const markedStatuses = [];
  const releasedIds = [];
  const cbCalls = [];
  const postponed = [];

  setConsumerDepsForTest({
    getMockApiKey: async () => "valid-key",
    claimIdempotency: async () => true,
    markIdempotencyStatus: async (id, st) => markedStatuses.push([id, st]),
    releaseIdempotency: async (id) => releasedIds.push(id),
    recordUpstreamFailureInDynamoDB: async (arg) => cbCalls.push(arg),
    postponeVisibility: async (_q, _rh, delay) => postponed.push(delay),
    publishGatewayMetrics: () => {},
    tryAcquireTokenFromDynamoDB: async () => ({
      allowed: true,
      msgClass: "HIGH",
    }),
    fetchImpl: async (_url, opts) => {
      const reqId = opts?.headers?.["X-Request-Id"];
      if (reqId === "r-408") {
        return {
          status: 408,
          headers: new Map(),
          text: async () => "request timeout",
        };
      }
      return {
        status: 400,
        headers: new Map(),
        text: async () => "bad request",
      };
    },
    sleep: async () => {},
  });

  try {
    const now = Date.now();
    const mkRecord = (mid, rid, offset) => ({
      messageId: mid,
      receiptHandle: `rh-${mid}`,
      eventSourceARN:
        "arn:aws:sqs:us-east-1:381491897911:rlg-high-priority-queue",
      attributes: { ApproximateReceiveCount: "1" },
      body: JSON.stringify({
        requestId: rid,
        serviceId: "default-mock-api",
        priority: "high",
        enqueuedAtMs: now + offset,
        expiresAtMs: now + 60000,
        payload: {},
      }),
    });

    const res = await consumerHandler(
      {
        Records: [
          mkRecord("m-408", "r-408", 0),
          mkRecord("m-400", "r-400", 1),
        ],
      },
      { awsRequestId: "test-408-vs-400", getRemainingTimeInMillis: () => 25000 }
    );

    assert.deepEqual(markedStatuses, [["r-400", "DROPPED_400"]]);
    assert.deepEqual(releasedIds, ["r-408"]);
    assert.equal(cbCalls.length, 1);
    assert.equal(cbCalls[0].isThrottled429, false);
    assert.equal(postponed.length, 1);
    assert.ok(postponed[0] >= 5 && postponed[0] <= 7);
    assert.deepEqual(res.batchItemFailures, [{ itemIdentifier: "m-408" }]);
  } finally {
    resetConsumerDepsForTest();
    if (prevUrl === undefined) delete process.env.MOCK_API_URL;
    else process.env.MOCK_API_URL = prevUrl;
  }
});

test("25. Consumer: clampVisibilitySec [1..43200] & tai su dung preloadedKey + lan truyen key sau 401 (deterministic)", async () => {
  assert.equal(clampVisibilitySec(0), 1);
  assert.equal(clampVisibilitySec(-10), 1);
  assert.equal(clampVisibilitySec(99999), 43200);
  assert.equal(clampVisibilitySec(Number.NaN), 5);
  assert.equal(clampVisibilitySec(12.6), 13);

  const prevUrl = process.env.MOCK_API_URL;
  process.env.MOCK_API_URL = "https://mock.local/external/v1/notify";

  let ssmNormalCalls = 0;
  let ssmForceCalls = 0;
  let acquireIdx = 0;
  let resolveK1Rotated;
  const k1Rotated = new Promise((resolve) => {
    resolveK1Rotated = resolve;
  });
  const seenKeys = [];

  setConsumerDepsForTest({
    getMockApiKey: async ({ forceRefresh = false } = {}) => {
      if (forceRefresh) {
        ssmForceCalls += 1;
        return "key-v2-rotated";
      }
      ssmNormalCalls += 1;
      return "key-v1-stale";
    },
    claimIdempotency: async () => true,
    markIdempotencyStatus: async () => {},
    resetConsecutiveFailuresInDynamoDB: async () => {},
    publishGatewayMetrics: () => {},
    tryAcquireTokenFromDynamoDB: async () => {
      acquireIdx += 1;
      if (acquireIdx === 2) {
        await k1Rotated;
      }
      return { allowed: true, msgClass: "HIGH" };
    },
    fetchImpl: async (_url, opts) => {
      const k = opts?.headers?.["X-Mock-Api-Key"];
      const reqId = opts?.headers?.["X-Request-Id"];
      seenKeys.push([reqId, k]);
      if (k === "key-v1-stale") {
        return { status: 401, headers: new Map(), text: async () => "unauth" };
      }
      if (reqId === "r-k1") {
        resolveK1Rotated();
      }
      return { status: 200, headers: new Map(), text: async () => "ok" };
    },
    sleep: async () => {},
  });

  try {
    const now = Date.now();
    const mkRecord = (mid, rid, offset) => ({
      messageId: mid,
      receiptHandle: `rh-${mid}`,
      eventSourceARN:
        "arn:aws:sqs:us-east-1:381491897911:rlg-high-priority-queue",
      attributes: { ApproximateReceiveCount: "1" },
      body: JSON.stringify({
        requestId: rid,
        serviceId: "default-mock-api",
        priority: "high",
        enqueuedAtMs: now + offset,
        expiresAtMs: now + 60000,
        payload: {},
      }),
    });

    const res = await consumerHandler(
      {
        Records: [
          mkRecord("m-k1", "r-k1", 0),
          mkRecord("m-k2", "r-k2", 1),
        ],
      },
      { awsRequestId: "test-key-ref", getRemainingTimeInMillis: () => 25000 }
    );

    assert.equal(ssmNormalCalls, 1);
    assert.equal(ssmForceCalls, 1);
    assert.deepEqual(seenKeys, [
      ["r-k1", "key-v1-stale"],
      ["r-k1", "key-v2-rotated"],
      ["r-k2", "key-v2-rotated"],
    ]);
    assert.deepEqual(res.batchItemFailures, []);
  } finally {
    resetConsumerDepsForTest();
    if (prevUrl === undefined) delete process.env.MOCK_API_URL;
    else process.env.MOCK_API_URL = prevUrl;
  }
});

test("26. Consumer: 2 request cung in-flight gap 401 khong goi forceRefresh SSM lap lai", async () => {
  const prevUrl = process.env.MOCK_API_URL;
  process.env.MOCK_API_URL = "https://mock.local/external/v1/notify";

  let ssmNormalCalls = 0;
  let ssmForceCalls = 0;
  let resolveBothFired;
  let resolveC1Refreshed;
  const bothFired = new Promise((resolve) => {
    resolveBothFired = resolve;
  });
  const c1Refreshed = new Promise((resolve) => {
    resolveC1Refreshed = resolve;
  });
  const callsByReq = { "r-c1": [], "r-c2": [] };

  setConsumerDepsForTest({
    getMockApiKey: async ({ forceRefresh = false } = {}) => {
      if (forceRefresh) {
        ssmForceCalls += 1;
        return "key-v2-rotated";
      }
      ssmNormalCalls += 1;
      return "key-v1-stale";
    },
    claimIdempotency: async () => true,
    markIdempotencyStatus: async () => {},
    resetConsecutiveFailuresInDynamoDB: async () => {},
    publishGatewayMetrics: () => {},
    tryAcquireTokenFromDynamoDB: async () => ({
      allowed: true,
      msgClass: "HIGH",
    }),
    fetchImpl: async (_url, opts) => {
      const reqId = opts?.headers?.["X-Request-Id"];
      const key = opts?.headers?.["X-Mock-Api-Key"];
      callsByReq[reqId].push(key);

      if (key === "key-v1-stale") {
        if (reqId === "r-c1") {
          await bothFired;
        } else {
          resolveBothFired();
          await c1Refreshed;
        }
        return { status: 401, headers: new Map(), text: async () => "unauth" };
      }

      if (reqId === "r-c1") {
        resolveC1Refreshed();
      }
      return { status: 200, headers: new Map(), text: async () => "ok" };
    },
    sleep: async () => {},
  });

  try {
    const now = Date.now();
    const mkRecord = (mid, rid, offset) => ({
      messageId: mid,
      receiptHandle: `rh-${mid}`,
      eventSourceARN:
        "arn:aws:sqs:us-east-1:381491897911:rlg-high-priority-queue",
      attributes: { ApproximateReceiveCount: "1" },
      body: JSON.stringify({
        requestId: rid,
        serviceId: "default-mock-api",
        priority: "high",
        enqueuedAtMs: now + offset,
        expiresAtMs: now + 60000,
        payload: {},
      }),
    });

    const res = await consumerHandler(
      {
        Records: [
          mkRecord("m-c1", "r-c1", 0),
          mkRecord("m-c2", "r-c2", 1),
        ],
      },
      { awsRequestId: "test-401-dedup", getRemainingTimeInMillis: () => 25000 }
    );

    assert.equal(ssmNormalCalls, 1);
    assert.equal(ssmForceCalls, 1);
    assert.deepEqual(callsByReq["r-c1"], ["key-v1-stale", "key-v2-rotated"]);
    assert.deepEqual(callsByReq["r-c2"], ["key-v1-stale", "key-v2-rotated"]);
    assert.deepEqual(res.batchItemFailures, []);
  } finally {
    resetConsumerDepsForTest();
    if (prevUrl === undefined) delete process.env.MOCK_API_URL;
    else process.env.MOCK_API_URL = prevUrl;
  }
});
