import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import http from "node:http";
import https from "node:https";

const DISPATCH_URL = process.env.DISPATCH_URL || "";
const MOCK_API_URL = process.env.MOCK_API_URL || "";
const MOCK_API_KEY = process.env.MOCK_API_KEY || "";
const INGRESS_API_KEY = process.env.INGRESS_API_KEY || "";
const REGION = process.env.AWS_REGION || "us-east-1";
const ENV_PREFIX = process.env.ENV_PREFIX || "rlg";
const RUN_AGING = process.argv.includes("--full-aging");
const WAIT_DLQ = process.argv.includes("--wait-dlq");

if (!DISPATCH_URL || !MOCK_API_URL || !MOCK_API_KEY || !INGRESS_API_KEY) {
  console.error(
    "Thieu bien moi truong. Hay export DISPATCH_URL, MOCK_API_URL, MOCK_API_KEY, INGRESS_API_KEY truoc khi chay!"
  );
  process.exit(1);
}

const httpAgent = new http.Agent({ keepAlive: true, maxSockets: 10 });
const httpsAgent = new https.Agent({ keepAlive: true, maxSockets: 10 });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function awsJson(args) {
  try {
    const out = execFileSync(
      "aws",
      [...args, "--region", REGION, "--no-cli-pager"],
      { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }
    );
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
    req.on("timeout", () => req.destroy(new Error(`Request timeout: ${url}`)));
    req.on("error", reject);
    req.write(payload);
    req.end();
  });
}

function fetchCompletedBatch(ids) {
  if (!ids.length) return {};
  const map = {};
  let pendingKeys = ids.map((id) => ({ request_id: { S: id } }));

  for (let round = 0; round < 3 && pendingKeys.length; round++) {
    const requestItems = JSON.stringify({
      "gateway-idempotency": { Keys: pendingKeys },
    });
    const res = awsJson([
      "dynamodb",
      "batch-get-item",
      "--request-items",
      requestItems,
    ]);
    for (const item of res?.Responses?.["gateway-idempotency"] || []) {
      const id = item.request_id?.S;
      const status = item.status?.S;
      const updatedAtMs = item.updated_at_ms?.N
        ? Number(item.updated_at_ms.N)
        : 0;
      if (id && status === "COMPLETED" && updatedAtMs > 0) {
        map[id] = updatedAtMs;
      }
    }
    pendingKeys = res?.UnprocessedKeys?.["gateway-idempotency"]?.Keys || [];
  }
  return map;
}

function printSessionBanner() {
  const identity = awsJson(["sts", "get-caller-identity"]);
  console.log("=== [SESSION] Dinh danh phien kiem thu (Evidence CLI) ===");
  console.log(
    `  -> Account ID: ${identity?.Account ?? "N/A"} | Region: ${REGION} | EnvPrefix: ${ENV_PREFIX} | Time: ${new Date().toISOString()}`
  );
  if (identity?.Arn) {
    console.log(`  -> Principal: ${identity.Arn}`);
  }
}

function getQueueVisibleCount(queueName) {
  const qUrlRes = awsJson(["sqs", "get-queue-url", "--queue-name", queueName]);
  const dlqUrl = qUrlRes?.QueueUrl;
  if (!dlqUrl) return { dlqUrl: "", count: 0 };
  const attr = awsJson([
    "sqs",
    "get-queue-attributes",
    "--queue-url",
    dlqUrl,
    "--attribute-names",
    "ApproximateNumberOfMessages",
  ]);
  return {
    dlqUrl,
    count: Number(attr?.Attributes?.ApproximateNumberOfMessages || 0),
  };
}

function printLambdaRcAndEsmSummary() {
  console.log("\n=== [CHECK] Xac minh Lambda Reserved Concurrency & SQS ESM (Evidence #07) ===");
  const fns = [
    `${ENV_PREFIX}-producer`,
    `${ENV_PREFIX}-consumer-high`,
    `${ENV_PREFIX}-consumer-low`,
    `${ENV_PREFIX}-mock-api`,
  ];
  for (const fn of fns) {
    const conc = awsJson([
      "lambda",
      "get-function-concurrency",
      "--function-name",
      fn,
    ]);
    console.log(
      `  -> ${fn}: ReservedConcurrentExecutions = ${conc?.ReservedConcurrentExecutions ?? "N/A"}`
    );
  }
  for (const fn of [`${ENV_PREFIX}-consumer-high`, `${ENV_PREFIX}-consumer-low`]) {
    const esm = awsJson([
      "lambda",
      "list-event-source-mappings",
      "--function-name",
      fn,
    ]);
    for (const m of esm?.EventSourceMappings || []) {
      console.log(
        `  -> ESM ${fn}: State=${m.State}, BatchSize=${m.BatchSize}, MaxConcurrency=${m.ScalingConfig?.MaximumConcurrency}, ResponseTypes=[${(m.FunctionResponseTypes || []).join(",")}]`
      );
    }
  }
}

async function test0_IngressApiKeyAndValidator() {
  console.log(
    "\n=== [TEST 0] Security Ingress: Thieu/sai x-api-key (403) & RequestValidator (400) ==="
  );
  const noKey = await postJson(
    DISPATCH_URL,
    { payload: { test: 1 } },
    { "X-Priority": "high" }
  );
  assert.equal(noKey.status, 403, `Ky vong 403 khi thieu x-api-key, nhan ${noKey.status}`);

  const badKey = await postJson(
    DISPATCH_URL,
    { payload: { test: 1 } },
    { "X-Priority": "high", "x-api-key": "invalid-api-key-123" }
  );
  assert.equal(badKey.status, 403, `Ky vong 403 khi sai x-api-key, nhan ${badKey.status}`);

  const badSchema = await postJson(
    DISPATCH_URL,
    { requestId: 12345, payload: { test: 1 } },
    { "X-Priority": "high", "x-api-key": INGRESS_API_KEY }
  );
  assert.equal(
    badSchema.status,
    400,
    `Ky vong 400 tu RequestValidator khi requestId la number, nhan ${badSchema.status}`
  );
  assert.equal(
    badSchema.body?.message,
    "Invalid request body",
    `Ky vong bi chan tai API Gateway IngressRequestValidator ("Invalid request body"), nhan: ${JSON.stringify(badSchema.body)}`
  );
  console.log("  -> PASS: API Gateway chan thieu/sai x-api-key (403) va body sai schema (400 - Invalid request body).");
}

async function test1_MockApiAuthAndHardLimit() {
  console.log(
    "\n=== [TEST 1] Mock API: Xac thuc X-Mock-Api-Key (401) & Gioi han cung 5 req/s (429) ==="
  );
  const unauth = await postJson(
    MOCK_API_URL,
    { ping: true },
    { "X-Mock-Api-Key": "wrong-key", "X-Request-Id": "t1-unauth" }
  );
  assert.equal(unauth.status, 401);

  await Promise.all([
    postJson(
      MOCK_API_URL,
      { warmup: 1 },
      { "X-Mock-Api-Key": MOCK_API_KEY, "X-Request-Id": `t1-w1-${Date.now()}` }
    ),
    postJson(
      MOCK_API_URL,
      { warmup: 2 },
      { "X-Mock-Api-Key": MOCK_API_KEY, "X-Request-Id": `t1-w2-${Date.now()}` }
    ),
  ]);

  const msInSec = Date.now() % 1000;
  await sleep(1000 - msInSec + 30);

  const burstStart = Date.now();
  const burst = [];
  for (let wave = 0; wave < 4; wave++) {
    const pair = await Promise.all([
      postJson(
        MOCK_API_URL,
        { index: wave * 2 + 1 },
        { "X-Mock-Api-Key": MOCK_API_KEY, "X-Request-Id": `t1-b-${wave * 2 + 1}` }
      ),
      postJson(
        MOCK_API_URL,
        { index: wave * 2 + 2 },
        { "X-Mock-Api-Key": MOCK_API_KEY, "X-Request-Id": `t1-b-${wave * 2 + 2}` }
      ),
    ]);
    burst.push(...pair);
  }

  const elapsedMs = Date.now() - burstStart;
  const okCount = burst.filter((r) => r.status === 200).length;
  const throttledCount = burst.filter((r) => r.status === 429).length;
  const otherStatuses = burst
    .filter((r) => r.status !== 200 && r.status !== 429)
    .map((r) => r.status);
  const okEpochs = [
    ...new Set(
      burst
        .filter((r) => r.status === 200)
        .map((r) => r.body?.secondEpoch)
        .filter((v) => v !== undefined)
    ),
  ];
  console.log(
    `  -> 8 req hoan tat trong ${elapsedMs}ms | epochs=[${okEpochs.join(",")}] | 200 OK=${okCount}, 429=${throttledCount}, Khac=[${otherStatuses.join(",")}]`
  );
  assert.equal(otherStatuses.length, 0);
  assert.equal(okCount, 5);
  assert.equal(throttledCount, 3);

  // Cho qua han giay moi (bu lech dong ho giua client va Lambda)
  // de Test 2 khong ban trung cua so mock-api-rate-window cua Test 1
  const waitNextSecMs = 1000 - (Date.now() % 1000) + 1200;
  console.log(`  -> Cho ${waitNextSecMs}ms sang giay moi sach truoc Test 2...`);
  await sleep(waitNextSecMs);
}

async function test2_ProducerValidationAndRouting() {
  console.log(
    "\n=== [TEST 2] Producer: Validate (400), Idempotency-Key & Phan luong High/Low (202) ==="
  );
  const auth = { "x-api-key": INGRESS_API_KEY };

  const badService = await postJson(
    DISPATCH_URL,
    { payload: { test: 1 } },
    { ...auth, "X-Priority": "high", "X-Target-Service": "unknown-service" }
  );
  assert.equal(badService.status, 400);

  const idemId = `t2-idem-${Date.now()}`;
  const okHigh = await postJson(
    DISPATCH_URL,
    { payload: { msg: "hello-high" } },
    { ...auth, "X-Priority": "high", "Idempotency-Key": idemId }
  );
  assert.equal(okHigh.status, 202);
  assert.equal(okHigh.body.requestId, idemId);
  assert.equal(okHigh.body.priority, "high");

  // Send duplicate Idempotency-Key to exercise Consumer branch 6a' (DUPLICATE_SKIPPED)
  const dupHigh = await postJson(
    DISPATCH_URL,
    { payload: { msg: "hello-high-duplicate" } },
    { ...auth, "X-Priority": "high", "Idempotency-Key": idemId }
  );
  assert.equal(dupHigh.status, 202);
  assert.equal(dupHigh.body.requestId, idemId);

  const t2LowId = `t2-low-${Date.now()}`;
  const okLow = await postJson(
    DISPATCH_URL,
    { requestId: t2LowId, payload: { msg: "hello-low" } },
    { ...auth, "X-Priority": "low" }
  );
  assert.equal(okLow.status, 202);
  assert.equal(okLow.body.priority, "low");

  // Doi 2 tin Test 2 hoan tat truoc khi sang Test 3 de tranh nhieu token bucket / last_high_ts
  const t2Ids = [idemId, t2LowId];
  const t2Done = {};
  for (let attempt = 0; attempt < 10; attempt++) {
    const pending = t2Ids.filter((id) => !t2Done[id]);
    if (!pending.length) break;
    Object.assign(t2Done, fetchCompletedBatch(pending));
    if (t2Ids.every((id) => t2Done[id])) break;
    await sleep(1500);
  }
  assert.equal(
    Object.keys(t2Done).length,
    t2Ids.length,
    `Test 2 chua hoan tat truoc Test 3: done=${JSON.stringify(Object.keys(t2Done))}`
  );

  console.log(
    `  -> PASS: Producer validate, doc Idempotency-Key (kem 1 ban trung ${idemId} de kiem chung DUPLICATE_SKIPPED) va dinh tuyen dung.`
  );
}

async function test3_PriorityAndRateLimiting() {
  console.log(
    "\n=== [TEST 3] Priority & Rate Limiting: 12 Low + 8 High (<= 5 req/s, 0 loi 429) ==="
  );
  const auth = { "x-api-key": INGRESS_API_KEY };
  const test3StartMs = Date.now();
  const runTag = `t3-${test3StartMs}`;

  const lowIds = [];
  for (let batch = 0; batch < 3; batch++) {
    const res = await Promise.all(
      Array.from({ length: 4 }, (_, j) => {
        const id = `${runTag}-low-${batch * 4 + j + 1}`;
        lowIds.push(id);
        return postJson(
          DISPATCH_URL,
          { requestId: id, payload: { type: "low" } },
          { ...auth, "X-Priority": "low" }
        );
      })
    );
    assert.ok(res.every((r) => r.status === 202));
  }

  const highIds = [];
  for (let batch = 0; batch < 2; batch++) {
    const res = await Promise.all(
      Array.from({ length: 4 }, (_, j) => {
        const id = `${runTag}-high-${batch * 4 + j + 1}`;
        highIds.push(id);
        return postJson(
          DISPATCH_URL,
          { requestId: id, payload: { type: "high" } },
          { ...auth, "X-Priority": "high" }
        );
      })
    );
    assert.ok(res.every((r) => r.status === 202));
  }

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
  assert.equal(highTimes.length, 8);
  assert.equal(lowTimes.length, 12);

  const avgHigh = Math.round(
    highTimes.reduce((a, b) => a + b, 0) / highTimes.length
  );
  const avgLow = Math.round(
    lowTimes.reduce((a, b) => a + b, 0) / lowTimes.length
  );
  const relHigh = avgHigh - test3StartMs;
  const relLow = avgLow - test3StartMs;
  console.log(
    `  -> Do tre hoan tat trung binh tu luc bat dau Test 3: High=${relHigh}ms vs Low=${relLow}ms (chenh lech ${relLow - relHigh}ms)`
  );
  assert.ok(
    avgHigh < avgLow,
    `Nhom HIGH phai xong som hon LOW (High=${relHigh}ms, Low=${relLow}ms)`
  );

  const bucket = awsJson([
    "dynamodb",
    "get-item",
    "--table-name",
    "rate-limit-token-bucket",
    "--key",
    JSON.stringify({ service_id: { S: "default-mock-api" } }),
  ]);
  const blockedUntil = Number(bucket?.Item?.blocked_until_ms?.N || 0);
  assert.ok(
    blockedUntil < test3StartMs,
    `Circuit Breaker bi kich hoat trong Test 3 (blocked_until_ms=${blockedUntil}, test3StartMs=${test3StartMs})`
  );
  console.log("  -> PASS: Uu tien High truoc Low chinh xac, 0% loi 429.");
}

async function test5_MlfqAging() {
  if (!RUN_AGING) {
    console.log("\n=== [TEST 5] MLFQ Aging: Bo qua (them co --full-aging de chay) ===");
    return;
  }
  console.log("\n=== [TEST 5] Priority Aging (MLFQ-inspired): 1 Low giua bao 115 High (preload truoc) ===");
  const auth = { "x-api-key": INGRESS_API_KEY };
  const runTs = Date.now();
  const highIds = [];

  const sendHighWave = async (tag) => {
    // Chia 3 + 2 de khop Reserved Concurrency = 4 cua rlg-producer
    const p1 = await Promise.all(
      Array.from({ length: 3 }, (_, k) => {
        const id = `t5-${runTs}-${tag}-${k}`;
        highIds.push(id);
        return postJson(
          DISPATCH_URL,
          { requestId: id, payload: { tag, k } },
          { ...auth, "X-Priority": "high" }
        );
      })
    );
    const p2 = await Promise.all(
      Array.from({ length: 2 }, (_, k) => {
        const id = `t5-${runTs}-${tag}-${k + 3}`;
        highIds.push(id);
        return postJson(
          DISPATCH_URL,
          { requestId: id, payload: { tag, k: k + 3 } },
          { ...auth, "X-Priority": "high" }
        );
      })
    );
    assert.ok(
      [...p1, ...p2].every((r) => r.status === 202),
      `Dot ${tag} co request khong nhan 202`
    );
  };

  // Preload 10 tin HIGH va doi last_high_ts cap nhat truoc khi gui LOW
  // Tranh truong hop LOW lot som duoi dang NORMAL_LOW khi HIGH dang ranh
  await sendHighWave("pre0");
  await sendHighWave("pre1");
  for (let i = 0; i < 6; i++) {
    const b = awsJson([
      "dynamodb",
      "get-item",
      "--table-name",
      "rate-limit-token-bucket",
      "--key",
      JSON.stringify({ service_id: { S: "default-mock-api" } }),
    ]);
    if (Number(b?.Item?.last_high_ts?.N || 0) >= runTs) break;
    await sleep(300);
  }
  await sendHighWave("pre2");

  // Gui tin LOW dung luc HIGH dang chiem giu Token Bucket
  const lowId = `t5-aged-low-${runTs}`;
  const lowRes = await postJson(
    DISPATCH_URL,
    { requestId: lowId, payload: { type: "aged-low" } },
    { ...auth, "X-Priority": "low" }
  );
  assert.equal(lowRes.status, 202);
  const lowEnqueuedMs = Number(lowRes.body?.enqueuedAtMs || Date.now());

  // Tiep tuc bom 20 dot HIGH (~18s) de giu last_high_ts ban >= 15s (tong 115 tin HIGH)
  for (let b = 0; b < 20; b++) {
    const waveStart = Date.now();
    await sendHighWave(`h${b}`);
    const remainingMs = 900 - (Date.now() - waveStart);
    if (remainingMs > 0) await sleep(remainingMs);
  }

  // Cho tin LOW hoan tat va kiem chung thoi gian cho thuc te >= 15000ms (AGED_LOW)
  let lowDoneMs = 0;
  for (let attempt = 0; attempt < 12; attempt++) {
    await sleep(2000);
    const lowItem = awsJson([
      "dynamodb",
      "get-item",
      "--table-name",
      "gateway-idempotency",
      "--key",
      JSON.stringify({ request_id: { S: lowId } }),
    ]);
    if (lowItem?.Item?.status?.S === "COMPLETED") {
      lowDoneMs = Number(lowItem.Item.updated_at_ms?.N || 0);
      break;
    }
  }
  assert.ok(lowDoneMs > 0, "Tin Low cho >= 15s phai hoan tat");
  const lowWaitMs = lowDoneMs - lowEnqueuedMs;
  assert.ok(
    lowWaitMs >= 15000,
    `Ky vong tin Low cho >= 15000ms (AGED_LOW), thuc te=${lowWaitMs}ms`
  );

  // Doi tin HIGH cuoi cung xong de xac nhan chen ngang va giam nhieu cho Test 4
  const lastHighId = highIds[highIds.length - 1];
  let lastHighMs = 0;
  for (let attempt = 0; attempt < 12; attempt++) {
    const m = fetchCompletedBatch([lastHighId]);
    if (m[lastHighId]) {
      lastHighMs = m[lastHighId];
      break;
    }
    await sleep(2000);
  }
  console.log(
    `  -> PASS: ${lowId} COMPLETED sau ${lowWaitMs}ms (>= 15000ms => AGED_LOW) | High cuoi: ${
      lastHighMs ? "+" + (lastHighMs - lowEnqueuedMs) + "ms" : "dang xu ly"
    }.`
  );
  if (lastHighMs === 0 || lowDoneMs < lastHighMs) {
    console.log(
      "  -> BANG CHUNG CHEN NGANG (ANTI-STARVATION): tin AGED_LOW da hoan tat TRUOC tin High cuoi cung giua bao 115 High."
    );
  }
  await sleep(2000);
}


async function test4_ErrorHandlingAndDlq() {
  console.log(
    "\n=== [TEST 4] Error Handling: 400 (DROPPED_400) vs 500 (Retry -> CB >=3 -> DLQ) ==="
  );
  const auth = { "x-api-key": INGRESS_API_KEY };
  const dlqName = `${ENV_PREFIX}-high-priority-dlq`;
  const { dlqUrl, count: initialDlqCount } = WAIT_DLQ
    ? getQueueVisibleCount(dlqName)
    : { dlqUrl: "", count: 0 };
  if (WAIT_DLQ) {
    console.log(`  -> So tin ban dau trong ${dlqName}: ${initialDlqCount}`);
  }

  const id400 = `t4-err400-${Date.now()}`;
  const id500 = `t4-err500-${Date.now()}`;

  const r400 = await postJson(
    DISPATCH_URL,
    { requestId: id400, payload: { simulateStatus: 400 } },
    { ...auth, "X-Priority": "high" }
  );
  const r500 = await postJson(
    DISPATCH_URL,
    { requestId: id500, payload: { simulateStatus: 500 } },
    { ...auth, "X-Priority": "high" }
  );
  assert.equal(r400.status, 202);
  assert.equal(r500.status, 202);

  // Poll gateway-idempotency up to ~20s in case HIGH queue still drains from test5
  let status400 = "";
  for (let attempt = 0; attempt < 10; attempt++) {
    await sleep(2000);
    const item400 = awsJson([
      "dynamodb",
      "get-item",
      "--table-name",
      "gateway-idempotency",
      "--key",
      JSON.stringify({ request_id: { S: id400 } }),
    ]);
    status400 = item400?.Item?.status?.S || "";
    if (status400 === "DROPPED_400") break;
  }
  assert.equal(
    status400,
    "DROPPED_400",
    `Ky vong ${id400} dat DROPPED_400 trong 20s, nhan: "${status400 || "NOT_FOUND"}"`
  );
  console.log("  -> PASS: Loi 400 bi loai bo ngay (DROPPED_400).");

  if (WAIT_DLQ) {
    console.log(`  -> Dang doi ~90s xac minh tin 500 tang so luong trong ${dlqName} (> ${initialDlqCount})...`);
    let dlqCount = initialDlqCount;
    for (let i = 0; i < 12; i++) {
      await sleep(10000);
      const attr = awsJson([
        "sqs",
        "get-queue-attributes",
        "--queue-url",
        dlqUrl,
        "--attribute-names",
        "ApproximateNumberOfMessages",
      ]);
      dlqCount = Number(attr?.Attributes?.ApproximateNumberOfMessages || 0);
      if (dlqCount > initialDlqCount) break;
    }
    assert.ok(
      dlqCount > initialDlqCount,
      `Tin 500 phai redrive vao ${dlqName} (initial=${initialDlqCount}, current=${dlqCount})`
    );
    console.log(
      `  -> PASS: ${dlqName} tang tu ${initialDlqCount} -> ${dlqCount} message.`
    );
  } else {
    console.log(
      "  -> Tin 500 dang retry (~75-85s) de vao DLQ (them --wait-dlq de doi xac minh tu dong)."
    );
  }
}

(async () => {
  try {
    printSessionBanner();
    printLambdaRcAndEsmSummary();
    await test0_IngressApiKeyAndValidator();
    await test1_MockApiAuthAndHardLimit();
    await test2_ProducerValidationAndRouting();
    await test3_PriorityAndRateLimiting();
    await test5_MlfqAging();
    await test4_ErrorHandlingAndDlq();
    console.log("\nTAT CA KICH BAN INTEGRATION TEST TUAN 3 DA PASS!");
  } catch (err) {
    console.error("\nINTEGRATION TEST THAT BAI:", err);
    process.exitCode = 1;
  } finally {
    httpAgent.destroy();
    httpsAgent.destroy();
  }
})();
