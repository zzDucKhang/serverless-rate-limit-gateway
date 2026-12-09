import test from "node:test";
import assert from "node:assert/strict";
import { calculateNextBucketState } from "../src/shared/rate-limiters/token-bucket.mjs";
import { getServiceConfig } from "../src/shared/service-registry.mjs";
import { handler as producerHandler } from "../src/producer/index.mjs";
import { handler as mockApiHandler } from "../src/mock-api/index.mjs";

test("1. Token Bucket cho phép burst tối đa 5 requests liên tiếp và chặn request thứ 6", () => {
  let state = { tokens: 5, lastRefillMs: 1000, capacity: 5, refillRatePerSec: 5 };

  for (let i = 1; i <= 5; i++) {
    const res = calculateNextBucketState(state, 1000);
    assert.equal(res.allowed, true, `Request thứ ${i} phải được phép đi qua`);
    assert.equal(res.remainingTokens, 5 - i);
    state = { ...state, tokens: res.remainingTokens, lastRefillMs: res.nextLastRefillMs };
  }

  const blocked = calculateNextBucketState(state, 1000);
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.retryAfterMs, 200);
});

test("2. Token Bucket tự động nạp 1 token sau mỗi 200ms (tốc độ 5 req/s)", () => {
  const emptyState = { tokens: 0, lastRefillMs: 1000, capacity: 5, refillRatePerSec: 5 };

  const after100ms = calculateNextBucketState(emptyState, 1100);
  assert.equal(after100ms.allowed, false);
  assert.equal(after100ms.retryAfterMs, 100);

  const after200ms = calculateNextBucketState(emptyState, 1200);
  assert.equal(after200ms.allowed, true);
  assert.equal(after200ms.remainingTokens, 0);
});

test("3. Token Bucket không vượt quá capacity = 5 dù chờ thời gian dài", () => {
  const state = { tokens: 2, lastRefillMs: 1000, capacity: 5, refillRatePerSec: 5 };
  const res = calculateNextBucketState(state, 10000);
  assert.equal(res.allowed, true);
  assert.equal(res.remainingTokens, 4);
});

test("4. Service Registry trả về cấu hình 5 req/s cho default-mock-api", () => {
  const cfg = getServiceConfig("default-mock-api");
  assert.equal(cfg.capacity, 5);
  assert.equal(cfg.refillRatePerSec, 5);
});

test("5. Producer Handler phân loại đúng X-Priority và trả về 202 Accepted", async () => {
  const resHigh = await producerHandler({
    headers: { "X-Priority": "HIGH" },
    body: JSON.stringify({ requestId: "req-test-1", payload: { otp: "123456" } }),
  });
  assert.equal(resHigh.statusCode, 202);
  const bodyHigh = JSON.parse(resHigh.body);
  assert.equal(bodyHigh.priority, "high");
  assert.equal(bodyHigh.requestId, "req-test-1");

  const resInvalid = await producerHandler({ headers: {}, body: "{invalid-json" });
  assert.equal(resInvalid.statusCode, 400);
});

test("6. Mock API Handler giới hạn cứng 5 req/s và trả về 429 khi vượt ngưỡng", async () => {
  for (let i = 1; i <= 5; i++) {
    const okRes = await mockApiHandler({ headers: { "x-request-id": `req-${i}` } });
    assert.equal(okRes.statusCode, 200);
  }
  const throttledRes = await mockApiHandler({ headers: { "x-request-id": "req-6" } });
  assert.equal(throttledRes.statusCode, 429);
});