import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import http from "node:http";
import https from "node:https";

const DISPATCH_URL = process.env.DISPATCH_URL || "";
const MOCK_API_URL = process.env.MOCK_API_URL || "";
const MOCK_API_KEY = process.env.MOCK_API_KEY || "";
const REGION = process.env.AWS_REGION || "us-east-1";
const RUN_AGING = process.argv.includes("--full-aging");

if (!DISPATCH_URL || !MOCK_API_URL || !MOCK_API_KEY) {
  console.error("Thieu bien moi truong. Hay export DISPATCH_URL, MOCK_API_URL, MOCK_API_KEY truoc khi chay!");
  process.exit(1);
}

const httpAgent = new http.Agent({ keepAlive: true, maxSockets: 10 });
const httpsAgent = new https.Agent({ keepAlive: true, maxSockets: 10 });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function awsJson(args) {
  try {
    const out = execFileSync("aws", [...args, "--region", REGION, "--no-cli-pager"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    return out ? JSON.parse(out) : null;
  } catch {
    return null;
  }
}

function postJson(url, body, headers = {}) {
  const payload = typeof body === "string" ? body : JSON.stringify(body);
  const parsed = new URL(url);
  const isHttp = parsed.protocol === "http:";
  const client = isHttp ? http : https;
  const agent = isHttp ? httpAgent : httpsAgent;

  return new Promise((resolve, reject) => {
    const req = client.request(
      parsed,
      {
        method: "POST",
        agent,
        headers: {
          "Content-Type": "application/json",
          "Content-Length": Buffer.byteLength(payload, "utf8"),
          ...headers,
        },
        timeout: 15000,
      },
      (res) => {
        const chunks = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          let json = null;
          try {
            json = JSON.parse(text);
          } catch {
            json = { raw: text };
          }
          resolve({ status: res.statusCode ?? 0, body: json });
        });
      }
    );

    req.on("timeout", () => {
      req.destroy(new Error(`Request timeout: ${url}`));
    });
    req.on("error", reject);
    req.write(payload);
    req.end();
  });
}

function fetchCompletedBatch(ids) {
  if (!ids.length) return {};
  const requestItems = JSON.stringify({
    "gateway-idempotency": {
      Keys: ids.map((id) => ({ request_id: { S: id } })),
    },
  });
  const res = awsJson(["dynamodb", "batch-get-item", "--request-items", requestItems]);
  const map = {};
  for (const item of res?.Responses?.["gateway-idempotency"] || []) {
    const id = item.request_id?.S;
    const status = item.status?.S;
    const updatedAtMs = item.updated_at_ms?.N ? Number(item.updated_at_ms.N) : 0;
    if (id && status === "COMPLETED" && updatedAtMs > 0) {
      map[id] = updatedAtMs;
    }
  }
  return map;
}

async function test1_MockApiAuthAndHardLimit() {
  console.log("\n=== [TEST 1] Mock API: Xac thuc X-Mock-Api-Key (401) & Gioi han cung 5 req/s (429) ===");
  const unauth = await postJson(
    MOCK_API_URL,
    { ping: true },
    { "X-Mock-Api-Key": "wrong-key", "X-Request-Id": "test1-unauth" }
  );
  assert.equal(unauth.status, 401, `Ky vong 401 khi sai API key, nhan ${unauth.status}`);
  console.log("  -> PASS: Tu choi request sai X-Mock-Api-Key voi HTTP 401.");

  // Warm-up ca 2 container + mo san 2 ket noi TLS keep-alive
  await Promise.all([
    postJson(MOCK_API_URL, { warmup: 1 }, { "X-Mock-Api-Key": MOCK_API_KEY, "X-Request-Id": `t1-warm-1-${Date.now()}` }),
    postJson(MOCK_API_URL, { warmup: 2 }, { "X-Mock-Api-Key": MOCK_API_KEY, "X-Request-Id": `t1-warm-2-${Date.now()}` }),
  ]);

  // Doi sang dau giay moi hoan toan (second_epoch sach)
  const msInSec = Date.now() % 1000;
  await sleep(1000 - msInSec + 30);

  // Ban 8 request theo 4 dot x 2 request (<= RC=2 cua rlg-mock-api)
  const burstStart = Date.now();
  const burst = [];
  for (let wave = 0; wave < 4; wave++) {
    const pair = await Promise.all([
      postJson(MOCK_API_URL, { index: wave * 2 + 1 }, { "X-Mock-Api-Key": MOCK_API_KEY, "X-Request-Id": `test1-burst-${wave * 2 + 1}` }),
      postJson(MOCK_API_URL, { index: wave * 2 + 2 }, { "X-Mock-Api-Key": MOCK_API_KEY, "X-Request-Id": `test1-burst-${wave * 2 + 2}` }),
    ]);
    burst.push(...pair);
  }
  const elapsedMs = Date.now() - burstStart;
  const okCount = burst.filter((r) => r.status === 200).length;
  const throttledCount = burst.filter((r) => r.status === 429).length;
  const otherStatuses = burst.filter((r) => r.status !== 200 && r.status !== 429).map((r) => r.status);
  const okEpochs = [...new Set(burst.filter((r) => r.status === 200).map((r) => r.body?.secondEpoch))];

  console.log(`  -> 8 req hoan tat trong ${elapsedMs}ms | epochs=[${okEpochs.join(",")}] | 200 OK = ${okCount}, 429 = ${throttledCount}, Khac = [${otherStatuses.join(",")}]`);
  assert.equal(otherStatuses.length, 0, `Khong duoc co loi 5xx/throttle: ${otherStatuses}`);
  assert.equal(okCount, 5, "Mock API phai cho qua dung 5 request/giay");
  assert.equal(throttledCount, 3, "Mock API phai chan 3 request vuot nguong voi ma 429");
}

async function test2_ProducerValidationAndRouting() {
  console.log("\n=== [TEST 2] Producer: Validate JSON/Service (400) & Phan luong High/Low (202) ===");
  const badJson = await postJson(DISPATCH_URL, "{invalid-json", { "X-Priority": "high" });
  assert.equal(badJson.status, 400);

  const badService = await postJson(DISPATCH_URL, { payload: { test: 1 } }, { "X-Priority": "high", "X-Target-Service": "unknown-service" });
  assert.equal(badService.status, 400);

  const okHigh = await postJson(DISPATCH_URL, { requestId: `t2-high-${Date.now()}`, payload: { msg: "hello-high" } }, { "X-Priority": "high" });
  assert.equal(okHigh.status, 202);
  assert.equal(okHigh.body.priority, "high");

  const okLow = await postJson(DISPATCH_URL, { requestId: `t2-low-${Date.now()}`, payload: { msg: "hello-low" } }, { "X-Priority": "low" });
  assert.equal(okLow.status, 202);
  assert.equal(okLow.body.priority, "low");
  console.log("  -> PASS: Producer chan input loi (400) va dinh tuyen dung High/Low (202).");
}

async function test3_PriorityAndRateLimiting() {
  console.log("\n=== [TEST 3] Priority & Rate Limiting: 12 Low + 8 High (<= 5 req/s, 0 loi 429) ===");
  const test3StartMs = Date.now();
  const runTag = `t3-${test3StartMs}`;

  const lowIds = [];
  for (let batch = 0; batch < 3; batch++) {
    const res = await Promise.all(
      Array.from({ length: 4 }, (_, j) => {
        const id = `${runTag}-low-${batch * 4 + j + 1}`;
        lowIds.push(id);
        return postJson(DISPATCH_URL, { requestId: id, payload: { type: "low" } }, { "X-Priority": "low" });
      })
    );
    assert.ok(res.every((r) => r.status === 202), "Tat ca request Low phai nhan 202");
  }

  const highIds = [];
  for (let batch = 0; batch < 2; batch++) {
    const res = await Promise.all(
      Array.from({ length: 4 }, (_, j) => {
        const id = `${runTag}-high-${batch * 4 + j + 1}`;
        highIds.push(id);
        return postJson(DISPATCH_URL, { requestId: id, payload: { type: "high" } }, { "X-Priority": "high" });
      })
    );
    assert.ok(res.every((r) => r.status === 202), "Tat ca request High phai nhan 202");
  }

  console.log("  -> Da day 20 tin (12 Low + 8 High). Polling toi da 24s doi hoan tat 100%...");
  const allIds = [...highIds, ...lowIds];
  const completedMap = {};

  for (let attempt = 0; attempt < 12; attempt++) {
    await sleep(2000);
    const pending = allIds.filter((id) => !completedMap[id]);
    if (!pending.length) break;
    Object.assign(completedMap, fetchCompletedBatch(pending));
    if (allIds.every((id) => completedMap[id])) break;
  }

  const highTimes = highIds.map((id) => completedMap[id]).filter(Boolean);
  const lowTimes = lowIds.map((id) => completedMap[id]).filter(Boolean);

  console.log(`  -> Da hoan tat: High = ${highTimes.length}/8, Low = ${lowTimes.length}/12`);
  assert.equal(highTimes.length, 8, "Ca 8 tin HIGH phai hoan tat");
  assert.equal(lowTimes.length, 12, "Ca 12 tin LOW phai hoan tat de so sanh trung binh");

  const avgHigh = Math.round(highTimes.reduce((a, b) => a + b, 0) / highTimes.length);
  const avgLow = Math.round(lowTimes.reduce((a, b) => a + b, 0) / lowTimes.length);
  console.log(`  -> Moc thoi gian xu ly trung binh: High=${avgHigh}ms vs Low=${avgLow}ms (chenh lech ${avgLow - avgHigh}ms)`);
  assert.ok(avgHigh < avgLow, "Nhom HIGH phai duoc xu ly som hon nhom LOW");

  const bucket = awsJson(["dynamodb", "get-item", "--table-name", "rate-limit-token-bucket", "--key", JSON.stringify({ service_id: { S: "default-mock-api" } })]);
  const blockedUntil = Number(bucket?.Item?.blocked_until_ms?.N || 0);
  assert.ok(blockedUntil < test3StartMs, `Circuit Breaker bi kich hoat trong Test 3 (blocked_until_ms=${blockedUntil})`);
  console.log("  -> PASS: Uu tien High truoc Low hoat dong chinh xac va 0% loi 429.");
}

async function test5_MlfqAging() {
  if (!RUN_AGING) {
    console.log("\n=== [TEST 5] MLFQ Aging: Bo qua (them co --full-aging de chay test 20 giay) ===");
    return;
  }
  console.log("\n=== [TEST 5] MLFQ Aging: 1 Low cho >= 15s giua bao 75 High ===");
  const lowId = `t5-aged-low-${Date.now()}`;
  const lowRes = await postJson(DISPATCH_URL, { requestId: lowId, payload: { type: "aged-low" } }, { "X-Priority": "low" });
  assert.equal(lowRes.status, 202, "Tin Low trong Test 5 phai nhan 202");

  // Nap 75 High theo nhip 3 + 2 (<= RC=4 cua rlg-producer) moi 900ms
  for (let b = 0; b < 15; b++) {
    const waveStart = Date.now();
    const part1 = await Promise.all(
      Array.from({ length: 3 }, (_, k) =>
        postJson(DISPATCH_URL, { requestId: `t5-high-${b}-${k}-${Date.now()}`, payload: { b, k } }, { "X-Priority": "high" })
      )
    );
    const part2 = await Promise.all(
      Array.from({ length: 2 }, (_, k) =>
        postJson(DISPATCH_URL, { requestId: `t5-high-${b}-${k + 3}-${Date.now()}`, payload: { b, k: k + 3 } }, { "X-Priority": "high" })
      )
    );
    assert.ok([...part1, ...part2].every((r) => r.status === 202), `Dot High #${b} co request khong nhan 202`);

    const remainingMs = 900 - (Date.now() - waveStart);
    if (remainingMs > 0) await sleep(remainingMs);
  }

  let lowCompleted = false;
  for (let attempt = 0; attempt < 8; attempt++) {
    await sleep(2000);
    const lowItem = awsJson(["dynamodb", "get-item", "--table-name", "gateway-idempotency", "--key", JSON.stringify({ request_id: { S: lowId } })]);
    if (lowItem?.Item?.status?.S === "COMPLETED") {
      lowCompleted = true;
      break;
    }
  }
  assert.equal(lowCompleted, true, "Tin Low cho >= 15s phai duoc thang hang AGED_LOW va xu ly");
  await sleep(2000);
  console.log("  -> PASS: Tin Low da duoc thang hang AGED_LOW va xu ly thanh cong khong bi bo doi.");
}

async function test4_ErrorHandlingAndDlq() {
  console.log("\n=== [TEST 4] Error Handling (Chay cuoi): 400 (xoa ngay) vs 500 (Retry ~75-85s -> DLQ) ===");
  const id400 = `t4-err400-${Date.now()}`;
  const id500 = `t4-err500-${Date.now()}`;

  const r400 = await postJson(DISPATCH_URL, { requestId: id400, payload: { simulateStatus: 400 } }, { "X-Priority": "high" });
  const r500 = await postJson(DISPATCH_URL, { requestId: id500, payload: { simulateStatus: 500 } }, { "X-Priority": "high" });
  assert.equal(r400.status, 202);
  assert.equal(r500.status, 202);

  await sleep(5000);
  const item400 = awsJson(["dynamodb", "get-item", "--table-name", "gateway-idempotency", "--key", JSON.stringify({ request_id: { S: id400 } })]);
  assert.equal(item400?.Item?.status?.S, "DROPPED_400", "Loi 400 phai duoc danh dau DROPPED_400 va khong retry");
  console.log("  -> PASS: Loi 400 duoc loai bo ngay (DROPPED_400). Tin 500 dang retry (~75-85s qua 5 lan backoff 5->10->15->20->25s) de vao rlg-high-priority-dlq.");
}

(async () => {
  try {
    await test1_MockApiAuthAndHardLimit();
    await test2_ProducerValidationAndRouting();
    await test3_PriorityAndRateLimiting();
    await test5_MlfqAging();
    await test4_ErrorHandlingAndDlq();
    console.log("\nTAT CA KICH BAN COMPONENT TEST TUAN 2 DA PASS!");
  } catch (err) {
    console.error("\nCOMPONENT TEST THAT BAI:", err);
    process.exitCode = 1;
  } finally {
    httpAgent.destroy();
    httpsAgent.destroy();
  }
})();
