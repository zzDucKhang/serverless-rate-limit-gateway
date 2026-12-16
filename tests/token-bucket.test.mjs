import test from "node:test";
import assert from "node:assert/strict";
import {
  classifyMessage,
  calculateNextBucketState,
} from "../src/shared/rate-limiters/token-bucket.mjs";
import {
  isSupportedService,
  getServiceConfig,
} from "../src/shared/service-registry.mjs";
import { handler as producerHandler } from "../src/producer/index.mjs";

test("1. Dual-Guard cho phép tối đa 5 requests trong 1 giây và chặn request thứ 6", () => {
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

test("2. Guard Band 850ms chặn request ở cuối giây để bù độ trễ mạng", () => {
  const state = { tokens: 5, lastRefillMs: 1000, capacity: 5, refillRatePerSec: 5 };
  const blocked = calculateNextBucketState(state, 1900, "HIGH");
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.reason, "GUARD_BAND");
  assert.equal(blocked.retryAfterMs, 110);
});

test("3. NORMAL_LOW bị chặn tuyệt đối khi High đang hoạt động (< 1100ms) dù còn nhiều token", () => {
  const state = {
    tokens: 4,
    lastRefillMs: 1100,
    windowSec: 2,
    windowUsed: 0,
    lastHighTs: 1100,
  };
  // Ở t=2050 (chỉ mới 950ms sau High cuối) -> vẫn phải nhường High xuyên qua đầu giây mới
  const lowDenied = calculateNextBucketState(state, 2050, "NORMAL_LOW");
  assert.equal(lowDenied.allowed, false);
  assert.equal(lowDenied.reason, "YIELD_TO_HIGH");

  const highAllowed = calculateNextBucketState(state, 2050, "HIGH");
  assert.equal(highAllowed.allowed, true);
});

test("4. NORMAL_LOW được lấy token khi High rảnh >= 1100ms và đủ token headroom (>= 2)", () => {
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

test("5. NORMAL_LOW giữ lại tối thiểu 1 token dự phòng (RESERVE_HEADROOM) ngay cả khi High rảnh", () => {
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

test("6. Promotion kiểu MLFQ: Low chờ >= 15s thăng hạng AGED_LOW và lấy được 1 slot/giây khi High bận", () => {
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

test("7. AGED_LOW được xả hết băng thông khi High rảnh >= 1100ms (tránh nghẽn 1 req/s)", () => {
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

test("8. Circuit Breaker chặn toàn bộ request khi blockedUntilMs > nowMs", () => {
  const state = {
    tokens: 5,
    lastRefillMs: 1000,
    blockedUntilMs: 2500,
  };
  const blocked = calculateNextBucketState(state, 1500, "HIGH");
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.reason, "CIRCUIT_OPEN");
});

test("9. Service Registry từ chối service lạ và trả cấu hình chuẩn cho default-mock-api", () => {
  assert.equal(isSupportedService("default-mock-api"), true);
  assert.equal(isSupportedService("unknown-api"), false);
  assert.throws(() => getServiceConfig("unknown-api"));
});

test("10. Producer trả 202 kèm expiresAtMs và chặn header/service/JSON không hợp lệ với 400", async () => {
  const okRes = await producerHandler({
    headers: { "x-priority": "HIGH", "X-Target-Service": "default-mock-api" },
    body: JSON.stringify({ requestId: "req-v2-1", payload: { otp: "999888" } }),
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

test("11. Producer chặn payload vượt quá giới hạn 256 KB của SQS", async () => {
  const bigPayload = "x".repeat(260 * 1024);
  const res = await producerHandler({
    headers: { "X-Priority": "low" },
    body: JSON.stringify({ payload: { data: bigPayload } }),
  });
  assert.equal(res.statusCode, 400);
});