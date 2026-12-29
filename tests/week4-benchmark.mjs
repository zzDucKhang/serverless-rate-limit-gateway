import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import path from "node:path";

const DISPATCH_URL = process.env.DISPATCH_URL || "";
const INGRESS_API_KEY = process.env.INGRESS_API_KEY || "";
const MOCK_API_URL = process.env.MOCK_API_URL || "";
const MOCK_API_KEY = process.env.MOCK_API_KEY || "";
const REGION = process.env.AWS_REGION || "us-east-1";
const ENV_PREFIX = process.env.ENV_PREFIX || "rlg";
const BUCKET_TABLE_NAME =
  process.env.BUCKET_TABLE_NAME || "rate-limit-token-bucket";
const IDEMPOTENCY_TABLE_NAME =
  process.env.IDEMPOTENCY_TABLE_NAME || "gateway-idempotency";
const AGING_THRESHOLD_MS = Number(process.env.AGING_THRESHOLD_MS || 15000);
const QUICK_MODE = process.argv.includes("--quick");

function parseOutPath(argv) {
  const idx = argv.indexOf("--out");
  if (idx === -1) return "";
  const next = argv[idx + 1];
  if (!next || next.startsWith("--")) {
    console.error(
      "Loi tham so: co --out yeu cau duong dan file dau ra (vd: --out evidence/week4/benchmark-result.json)."
    );
    process.exit(1);
  }
  return next;
}

const OUT_PATH = parseOutPath(process.argv);

// Load profile tuned for Learner Lab (Producer RC=4, Mock hard limit 5 req/s)
const PHASE_A_LOW = QUICK_MODE ? 10 : 20;
const PHASE_A_HIGH = QUICK_MODE ? 10 : 15;
const PHASE_B_PRELOAD_WAVES = 2; // 2 * 5 = 10 HIGH preload
const PHASE_B_STORM_WAVES = QUICK_MODE ? 18 : 24; // 5 HIGH/wave -> 90 or 120 HIGH
const PHASE_B_AGED_LOW_COUNT = QUICK_MODE ? 8 : 15; // injected at wave 0..N-1

if (!DISPATCH_URL || !INGRESS_API_KEY) {
  console.error(
    "Thieu bien moi truong. Hay export DISPATCH_URL va INGRESS_API_KEY truoc khi chay!"
  );
  process.exit(1);
}

const httpAgent = new http.Agent({ keepAlive: true, maxSockets: 8 });
const httpsAgent = new https.Agent({ keepAlive: true, maxSockets: 8 });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function awsJson(args, { allowEmpty = false } = {}) {
  let stdout = "";
  try {
    stdout = execFileSync("aws", [...args, "--region", REGION, "--no-cli-pager"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (err) {
    const stderr = (err?.stderr || "").toString().trim();
    const cmd = `aws ${args.slice(0, 2).join(" ")}`;
    throw new Error(
      `AWS CLI that bai (${cmd}, region=${REGION}, status=${err?.status ?? "unknown"}): ${
        stderr || err.message
      }`
    );
  }

  const trimmed = (stdout || "").trim();
  if (!trimmed) {
    if (allowEmpty) return null;
    throw new Error(
      `AWS CLI tra ve rong ngoai du kien (aws ${args.slice(0, 2).join(" ")})`
    );
  }

  try {
    return JSON.parse(trimmed);
  } catch (parseErr) {
    throw new Error(
      `Khong the parse JSON tu AWS CLI (aws ${args.slice(0, 2).join(" ")}): ${parseErr.message}`
    );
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

// DynamoDB batch-get-item supports max 100 keys per call
function fetchIdempotencyBatch(ids) {
  if (!ids.length) return {};
  const map = {};
  for (let offset = 0; offset < ids.length; offset += 100) {
    let pendingKeys = ids
      .slice(offset, offset + 100)
      .map((id) => ({ request_id: { S: id } }));
    for (let round = 0; round < 3 && pendingKeys.length; round++) {
      const requestItems = JSON.stringify({
        [IDEMPOTENCY_TABLE_NAME]: { Keys: pendingKeys },
      });
      const res = awsJson([
        "dynamodb",
        "batch-get-item",
        "--request-items",
        requestItems,
      ]);
      for (const item of res?.Responses?.[IDEMPOTENCY_TABLE_NAME] || []) {
        const id = item.request_id?.S;
        const status = item.status?.S;
        const updatedAtMs = item.updated_at_ms?.N
          ? Number(item.updated_at_ms.N)
          : 0;
        if (id && status && updatedAtMs > 0) {
          map[id] = { status, updatedAtMs };
        }
      }
      pendingKeys =
        res?.UnprocessedKeys?.[IDEMPOTENCY_TABLE_NAME]?.Keys || [];
    }
  }
  return map;
}

function getBucketSnapshot() {
  const res = awsJson(
    [
      "dynamodb",
      "get-item",
      "--table-name",
      BUCKET_TABLE_NAME,
      "--key",
      JSON.stringify({ service_id: { S: "default-mock-api" } }),
    ],
    { allowEmpty: true }
  );
  const item = res?.Item;
  if (!item) {
    return {
      exists: false,
      version: 0,
      lastHighTs: 0,
      blockedUntilMs: 0,
      consecutive5xx: 0,
    };
  }
  return {
    exists: true,
    version: Number(item.version?.N || 0),
    lastHighTs: Number(item.last_high_ts?.N || 0),
    blockedUntilMs: Number(item.blocked_until_ms?.N || 0),
    consecutive5xx: Number(item.consecutive_5xx?.N || 0),
  };
}

function getQueueVisibleCount(queueName) {
  const qUrlRes = awsJson(["sqs", "get-queue-url", "--queue-name", queueName]);
  const queueUrl = qUrlRes?.QueueUrl;
  assert.ok(queueUrl, `Khong lay duoc QueueUrl cho ${queueName}`);
  const attr = awsJson([
    "sqs",
    "get-queue-attributes",
    "--queue-url",
    queueUrl,
    "--attribute-names",
    "ApproximateNumberOfMessages",
  ]);
  const rawCount = attr?.Attributes?.ApproximateNumberOfMessages;
  assert.ok(
    rawCount !== undefined,
    `Thieu thuoc tinh ApproximateNumberOfMessages cho ${queueName}`
  );
  return Number(rawCount);
}

function getMetricStats({ metricName, startIso, endIso, stat, dimensions = [] }) {
  const args = [
    "cloudwatch",
    "get-metric-statistics",
    "--namespace",
    "RateLimitedGateway",
    "--metric-name",
    metricName,
    "--start-time",
    startIso,
    "--end-time",
    endIso,
    "--period",
    "60",
    "--statistics",
    stat,
  ];
  if (dimensions.length) {
    args.push(
      "--dimensions",
      ...dimensions.map((d) => `Name=${d.Name},Value=${d.Value}`)
    );
  }
  const res = awsJson(args);
  assert.ok(
    Array.isArray(res?.Datapoints),
    `Phan hoi CloudWatch khong hop le cho metric ${metricName}`
  );
  return res.Datapoints;
}

function percentile(sortedArr, p) {
  if (!sortedArr.length) return 0;
  const idx = Math.min(
    sortedArr.length - 1,
    Math.max(0, Math.ceil((p / 100) * sortedArr.length) - 1)
  );
  return Math.round(sortedArr[idx]);
}

function summarizeLatencies(values) {
  if (!values.length) {
    return { count: 0, min: 0, avg: 0, p50: 0, p95: 0, p99: 0, max: 0 };
  }
  const sorted = [...values].sort((a, b) => a - b);
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  return {
    count: sorted.length,
    min: Math.round(sorted[0]),
    avg: Math.round(sum / sorted.length),
    p50: percentile(sorted, 50),
    p95: percentile(sorted, 95),
    p99: percentile(sorted, 99),
    max: Math.round(sorted[sorted.length - 1]),
  };
}

async function sendBatch(items) {
  const auth = { "x-api-key": INGRESS_API_KEY };
  const results = [];
  // Keep <= 3 concurrent calls to stay comfortably within Producer RC=4
  for (let i = 0; i < items.length; i += 3) {
    const chunk = items.slice(i, i + 3);
    const resList = await Promise.all(
      chunk.map((item) =>
        postJson(
          DISPATCH_URL,
          { requestId: item.requestId, payload: item.payload },
          { ...auth, "X-Priority": item.priority }
        ).then((res) => ({ item, res }))
      )
    );
    results.push(...resList);
  }
  return results;
}

async function pollUntilSettled(records, maxWaitMs = 90000) {
  const ids = records.map((r) => r.requestId);
  const settled = {};
  const deadline = Date.now() + maxWaitMs;
  while (Date.now() < deadline) {
    const pending = ids.filter((id) => !settled[id]);
    if (!pending.length) break;
    const fetched = fetchIdempotencyBatch(pending);
    for (const [id, info] of Object.entries(fetched)) {
      if (info.status === "COMPLETED" || info.status.startsWith("DROPPED_")) {
        settled[id] = info;
      }
    }
    if (ids.every((id) => settled[id])) break;
    await sleep(2000);
  }
  return settled;
}

async function pollCloudWatchMetrics({ benchStartMs, expectedSuccess }) {
  const cwStartIso = new Date(
    Math.floor(benchStartMs / 60000) * 60000
  ).toISOString();
  const maxAttempts = 9; // toi da 90s (9 * 10s)

  let cwRpsPoints = [];
  let cw429Points = [];
  let cwSuccessSum = 0;
  let cwFailSum = 0;
  let cwMaxObservedRps = 0;
  let cwMock429Sum = 0;

  console.log(
    "  -> Dang poll CloudWatch EMF (toi da 90s) cho den khi du lieu dong bo..."
  );

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    await sleep(10000);
    const cwEndIso = new Date(Date.now() + 60000).toISOString();

    cwRpsPoints = getMetricStats({
      metricName: "MockObservedRps",
      startIso: cwStartIso,
      endIso: cwEndIso,
      stat: "Maximum",
    });
    cw429Points = getMetricStats({
      metricName: "Mock429Count",
      startIso: cwStartIso,
      endIso: cwEndIso,
      stat: "Sum",
    });
    const cwSuccessPoints = getMetricStats({
      metricName: "SuccessCount",
      startIso: cwStartIso,
      endIso: cwEndIso,
      stat: "Sum",
    });
    const cwFailPoints = getMetricStats({
      metricName: "FailCount",
      startIso: cwStartIso,
      endIso: cwEndIso,
      stat: "Sum",
    });

    cwMaxObservedRps = cwRpsPoints.reduce(
      (mx, p) => Math.max(mx, p.Maximum || 0),
      0
    );
    cwMock429Sum = cw429Points.reduce((acc, p) => acc + (p.Sum || 0), 0);
    cwSuccessSum = cwSuccessPoints.reduce((acc, p) => acc + (p.Sum || 0), 0);
    cwFailSum = cwFailPoints.reduce((acc, p) => acc + (p.Sum || 0), 0);

    console.log(
      `     [EMF poll ${attempt}/${maxAttempts}] rpsPoints=${cwRpsPoints.length}, maxRps=${cwMaxObservedRps}, 429Sum=${cwMock429Sum}, failSum=${cwFailSum}, successSum=${cwSuccessSum}/${expectedSuccess}`
    );

    if (
      attempt >= 2 &&
      cwRpsPoints.length > 0 &&
      cwMaxObservedRps > 0 &&
      cwSuccessSum >= expectedSuccess
    ) {
      break;
    }
  }

  return {
    cwStartIso,
    cwRpsPoints,
    cw429Points,
    cwMaxObservedRps,
    cwMock429Sum,
    cwSuccessSum,
    cwFailSum,
  };
}

function printMarkdownTable(summary) {
  console.log("\n=== [REPORT TABLE] Bang so lieu chuan cho Bao cao Tuan 4 ===");
  console.log(
    "| Priority Class | Completed | Min (ms) | Avg (ms) | p50 (ms) | p95 (ms) | p99 (ms) | Max (ms) |"
  );
  console.log(
    "| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |"
  );
  for (const cls of ["HIGH", "NORMAL_LOW", "AGED_LOW", "ALL"]) {
    const s = summary.latencyByClass[cls];
    console.log(
      `| **${cls}** | ${s.count} | ${s.min} | ${s.avg} | ${s.p50} | ${s.p95} | ${s.p99} | ${s.max} |`
    );
  }
}

async function warmupMockApi() {
  if (!MOCK_API_URL && !MOCK_API_KEY) {
    console.log(
      "[Pre-flight] Bo qua warm-up Mock API (chua export MOCK_API_URL / MOCK_API_KEY)."
    );
    return;
  }
  if (!MOCK_API_URL || !MOCK_API_KEY) {
    throw new Error(
      "Can export day du ca MOCK_API_URL va MOCK_API_KEY de warm-up Mock API (hoac bo ca hai de bo qua)."
    );
  }

  const runTs = Date.now();
  console.log("[Pre-flight] Warm-up 2 container rlg-mock-api (khop RC=2)...");
  const results = await Promise.all(
    [1, 2].map(async (idx) => {
      const t0 = Date.now();
      const res = await postJson(
        MOCK_API_URL,
        { warmup: true },
        {
          "X-Mock-Api-Key": MOCK_API_KEY,
          "X-Request-Id": `w4-warmup-${idx}-${runTs}`,
        }
      );
      return { idx, status: res.status, elapsedMs: Date.now() - t0 };
    })
  );

  for (const r of results) {
    console.log(`  -> warmup-${r.idx}: HTTP ${r.status} | ${r.elapsedMs}ms`);
  }
  assert.ok(
    results.every((r) => r.status === 200),
    `Warm-up Mock API that bai: ${JSON.stringify(results)}`
  );

  // Tach cua so second_epoch truoc khi Phase A bat dau
  await sleep(2000);
}

async function main() {
  const identity = awsJson(["sts", "get-caller-identity"]);
  assert.ok(
    identity?.Account,
    "Khong xac thuc duoc AWS Account ID (kiem tra lai phien AWS Learner Lab)"
  );

  // Neu phut hien tai da co Mock429Count > 0 (tu dot test truoc), doi sang dau phut sach
  const preNowMs = Date.now();
  const preMinStartIso = new Date(
    Math.floor(preNowMs / 60000) * 60000
  ).toISOString();
  const pre429Points = getMetricStats({
    metricName: "Mock429Count",
    startIso: preMinStartIso,
    endIso: new Date(preNowMs + 60000).toISOString(),
    stat: "Sum",
  });
  const pre429Sum = pre429Points.reduce((acc, p) => acc + (p.Sum || 0), 0);
  if (pre429Sum > 0) {
    const waitCleanMs = 60000 - (Date.now() % 60000) + 2000;
    console.log(
      `[Pre-flight] Phat hien Mock429Count=${pre429Sum} trong phut hien tai. Doi ${Math.ceil(
        waitCleanMs / 1000
      )}s sang dau phut sach...`
    );
    await sleep(waitCleanMs);
  }

  await warmupMockApi();

  const benchStartMs = Date.now();
  const runTag = `w4b-${benchStartMs}`;

  console.log(
    "=== [WEEK 4 BENCHMARK] Tong kiem thu tai hon hop & Do luong p50/p95/p99 ==="
  );
  console.log(
    `  -> Account: ${identity.Account} | Region: ${REGION} | Mode: ${
      QUICK_MODE ? "QUICK (smoke test)" : "FULL (report grade)"
    } | Start: ${new Date(benchStartMs).toISOString()}`
  );
  console.log(`  -> Principal: ${identity.Arn}`);
  if (QUICK_MODE) {
    console.log(
      "  -> Luu y: --quick chi dung smoke test nhanh; chay FULL mode (bo --quick) de lay so lieu bao cao."
    );
  }

  const bucketBefore = getBucketSnapshot();
  const highDlqBefore = getQueueVisibleCount(`${ENV_PREFIX}-high-priority-dlq`);
  const lowDlqBefore = getQueueVisibleCount(`${ENV_PREFIX}-low-priority-dlq`);

  // Ensure HIGH idle window (>= 1.2s) before Phase A so NORMAL_LOW drains cleanly
  await sleep(1300);

  const sentRecords = [];
  let ingressAccepted = 0;
  let ingressFailed = 0;

  // --- PHASE A: Light mixed traffic (NORMAL_LOW + HIGH) ---
  console.log(
    `\n[Phase A] Gui ${PHASE_A_LOW} LOW (khi HIGH ranh) + ${PHASE_A_HIGH} HIGH xen ke...`
  );
  const phaseALow = Array.from({ length: PHASE_A_LOW }, (_, idx) => ({
    requestId: `${runTag}-a-low-${idx + 1}`,
    priority: "low",
    phase: "A",
    payload: { bench: runTag, phase: "A", seq: idx + 1 },
  }));
  for (let i = 0; i < phaseALow.length; i += 4) {
    const waveStart = Date.now();
    const resList = await sendBatch(phaseALow.slice(i, i + 4));
    for (const { item, res } of resList) {
      if (res.status === 202) {
        ingressAccepted += 1;
        sentRecords.push({
          ...item,
          enqueuedAtMs: Number(res.body?.enqueuedAtMs || Date.now()),
        });
      } else {
        ingressFailed += 1;
      }
    }
    const rem = 1000 - (Date.now() - waveStart);
    if (rem > 0) await sleep(rem);
  }

  // Let Phase A LOW drain cleanly as NORMAL_LOW before starting HIGH burst
  await pollUntilSettled(sentRecords, 35000);

  const phaseAHigh = Array.from({ length: PHASE_A_HIGH }, (_, idx) => ({
    requestId: `${runTag}-a-high-${idx + 1}`,
    priority: "high",
    phase: "A",
    payload: { bench: runTag, phase: "A", seq: idx + 1 },
  }));
  for (let i = 0; i < phaseAHigh.length; i += 5) {
    const waveStart = Date.now();
    const resList = await sendBatch(phaseAHigh.slice(i, i + 5));
    for (const { item, res } of resList) {
      if (res.status === 202) {
        ingressAccepted += 1;
        sentRecords.push({
          ...item,
          enqueuedAtMs: Number(res.body?.enqueuedAtMs || Date.now()),
        });
      } else {
        ingressFailed += 1;
      }
    }
    const rem = 1000 - (Date.now() - waveStart);
    if (rem > 0) await sleep(rem);
  }
  await pollUntilSettled(sentRecords, 35000);

  // --- PHASE B: Saturated HIGH storm + AGED_LOW anti-starvation ---
  const totalPhaseBHigh = (PHASE_B_PRELOAD_WAVES + PHASE_B_STORM_WAVES) * 5;
  console.log(
    `\n[Phase B] Bao tai ${totalPhaseBHigh} HIGH + ${PHASE_B_AGED_LOW_COUNT} LOW (do thong luong bao hoa & AGED_LOW >= ${AGING_THRESHOLD_MS}ms)...`
  );
  const phaseBStartMs = Date.now();

  for (let w = 0; w < PHASE_B_PRELOAD_WAVES; w++) {
    const items = Array.from({ length: 5 }, (_, k) => ({
      requestId: `${runTag}-b-pre-${w}-${k}`,
      priority: "high",
      phase: "B",
      payload: { bench: runTag, phase: "B-preload", w, k },
    }));
    const resList = await sendBatch(items);
    for (const { item, res } of resList) {
      if (res.status === 202) {
        ingressAccepted += 1;
        sentRecords.push({
          ...item,
          enqueuedAtMs: Number(res.body?.enqueuedAtMs || Date.now()),
        });
      } else {
        ingressFailed += 1;
      }
    }
  }

  // Wait until Consumer High updates last_high_ts before injecting LOW
  let highActiveConfirmed = false;
  for (let i = 0; i < 20; i++) {
    const snap = getBucketSnapshot();
    if (snap.lastHighTs >= phaseBStartMs) {
      highActiveConfirmed = true;
      break;
    }
    await sleep(300);
  }
  assert.ok(
    highActiveConfirmed,
    "Consumer High chua cap nhat last_high_ts trong 6.0s sau preload (kiem tra Lambda/ESM)"
  );

  for (let w = 0; w < PHASE_B_STORM_WAVES; w++) {
    const waveStart = Date.now();
    const items = Array.from({ length: 5 }, (_, k) => ({
      requestId: `${runTag}-b-high-${w}-${k}`,
      priority: "high",
      phase: "B",
      payload: { bench: runTag, phase: "B-storm", w, k },
    }));
    if (w < PHASE_B_AGED_LOW_COUNT) {
      items.push({
        requestId: `${runTag}-b-low-${w}`,
        priority: "low",
        phase: "B",
        payload: { bench: runTag, phase: "B-aged-low", w },
      });
    }
    const resList = await sendBatch(items);
    for (const { item, res } of resList) {
      if (res.status === 202) {
        ingressAccepted += 1;
        sentRecords.push({
          ...item,
          enqueuedAtMs: Number(res.body?.enqueuedAtMs || Date.now()),
        });
      } else {
        ingressFailed += 1;
      }
    }
    const rem = 900 - (Date.now() - waveStart);
    if (rem > 0) await sleep(rem);
  }

  console.log(
    `  -> Da gui tong cong ${ingressAccepted}/${sentRecords.length + ingressFailed} req (202 Accepted). Dang doi xa het hang doi...`
  );
  const settledMap = await pollUntilSettled(sentRecords, 120000);
  const benchEndMs = Date.now();

  const bucketAfter = getBucketSnapshot();
  assert.ok(
    bucketAfter.exists,
    `Khong tim thay item default-mock-api trong bang ${BUCKET_TABLE_NAME} sau khi chay benchmark`
  );
  const highDlqAfter = getQueueVisibleCount(`${ENV_PREFIX}-high-priority-dlq`);
  const lowDlqAfter = getQueueVisibleCount(`${ENV_PREFIX}-low-priority-dlq`);

  const latencies = { HIGH: [], NORMAL_LOW: [], AGED_LOW: [], ALL: [] };
  let completedCount = 0;
  let droppedCount = 0;
  let pendingCount = 0;
  let phaseBFirstEnqueueMs = Infinity;
  let phaseBLastCompleteMs = 0;
  let phaseBCompleted = 0;

  for (const rec of sentRecords) {
    const info = settledMap[rec.requestId];
    if (!info) {
      pendingCount += 1;
      continue;
    }
    if (info.status !== "COMPLETED") {
      droppedCount += 1;
      continue;
    }
    completedCount += 1;
    const e2eMs = Math.max(0, info.updatedAtMs - rec.enqueuedAtMs);
    const cls =
      rec.priority === "high"
        ? "HIGH"
        : e2eMs >= AGING_THRESHOLD_MS
        ? "AGED_LOW"
        : "NORMAL_LOW";
    latencies[cls].push(e2eMs);
    latencies.ALL.push(e2eMs);

    if (rec.phase === "B") {
      phaseBCompleted += 1;
      if (rec.enqueuedAtMs < phaseBFirstEnqueueMs) {
        phaseBFirstEnqueueMs = rec.enqueuedAtMs;
      }
      if (info.updatedAtMs > phaseBLastCompleteMs) {
        phaseBLastCompleteMs = info.updatedAtMs;
      }
    }
  }

  const totalDurationSec = Number(((benchEndMs - benchStartMs) / 1000).toFixed(2));
  const phaseBDurationSec =
    phaseBLastCompleteMs > phaseBFirstEnqueueMs
      ? Number(((phaseBLastCompleteMs - phaseBFirstEnqueueMs) / 1000).toFixed(2))
      : 0;
  const saturatedThroughputRps =
    phaseBDurationSec > 0
      ? Number((phaseBCompleted / phaseBDurationSec).toFixed(2))
      : 0;
  const successRatePct =
    sentRecords.length > 0
      ? Number(((completedCount / sentRecords.length) * 100).toFixed(2))
      : 0;
  const circuitTrippedDuringRun = bucketAfter.blockedUntilMs >= benchStartMs;
  const tokenVersionDelta = bucketAfter.version - bucketBefore.version;
  const newHighDlq = Math.max(0, highDlqAfter - highDlqBefore);
  const newLowDlq = Math.max(0, lowDlqAfter - lowDlqBefore);

  const {
    cwStartIso,
    cwRpsPoints,
    cwMaxObservedRps,
    cwMock429Sum,
    cwSuccessSum,
    cwFailSum,
  } = await pollCloudWatchMetrics({
    benchStartMs,
    expectedSuccess: completedCount,
  });

  const summary = {
    meta: {
      runTag,
      accountId: identity.Account,
      region: REGION,
      mode: QUICK_MODE ? "QUICK" : "FULL",
      startedAt: new Date(benchStartMs).toISOString(),
      endedAt: new Date(benchEndMs).toISOString(),
      totalDurationSec,
      classificationNote:
        "AGED_LOW classified by server-side E2E (updated_at_ms - enqueuedAtMs >= AGING_THRESHOLD_MS), which approximates consumer token-acquisition aging by +1 upstream RTT (~50-300ms) at the 15s boundary.",
    },
    counts: {
      totalDispatched: sentRecords.length + ingressFailed,
      ingressAccepted,
      ingressFailed,
      completedCount,
      droppedCount,
      pendingCount,
      successRatePct,
      tokenVersionDelta,
      newHighDlq,
      newLowDlq,
    },
    rateLimitCompliance: {
      hardLimitRps: 5,
      saturatedPhaseBDurationSec: phaseBDurationSec,
      saturatedPhaseBCompleted: phaseBCompleted,
      saturatedThroughputRps,
      circuitTrippedDuringRun,
      cwQueryStartIso: cwStartIso,
      cwRpsDatapointsCount: cwRpsPoints.length,
      cwMaxObservedRps,
      cwMock429Sum,
      cwSuccessSum,
      cwFailSum,
    },
    latencyByClass: {
      HIGH: summarizeLatencies(latencies.HIGH),
      NORMAL_LOW: summarizeLatencies(latencies.NORMAL_LOW),
      AGED_LOW: summarizeLatencies(latencies.AGED_LOW),
      ALL: summarizeLatencies(latencies.ALL),
    },
  };

  console.log("\n=== [SUMMARY] Ket qua tong hop Benchmark Tuan 4 ===");
  console.log(
    `  -> Tong request: ${summary.counts.ingressAccepted} accepted / ${summary.counts.completedCount} COMPLETED (${summary.counts.successRatePct}%), dropped=${summary.counts.droppedCount}, pending=${summary.counts.pendingCount}`
  );
  console.log(
    `  -> Thong luong bao hoa (Phase B): ${saturatedThroughputRps} req/s (${phaseBCompleted} req / ${phaseBDurationSec}s, tran cung 5 req/s)`
  );
  console.log(
    `  -> Tuong thich Quota: Token version delta=${tokenVersionDelta} | Circuit Breaker tripped=${circuitTrippedDuringRun} | CW MaxObservedRps=${cwMaxObservedRps} (${cwRpsPoints.length} pts) | CW Mock429Count=${cwMock429Sum} | CW FailCount=${cwFailSum}`
  );
  console.log(
    `  -> False DLQ check: High DLQ +${newHighDlq} | Low DLQ +${newLowDlq}`
  );
  console.log(
    "  -> Ghi chu phan lop: AGED_LOW tinh theo E2E server-side (updated_at_ms - enqueuedAtMs >= 15000ms), lech toi da ~1 RTT upstream o bien 15s."
  );

  printMarkdownTable(summary);

  if (OUT_PATH) {
    fs.mkdirSync(path.dirname(OUT_PATH), { recursive: true });
    fs.writeFileSync(OUT_PATH, JSON.stringify(summary, null, 2) + "\n", "utf8");
    console.log(`\n  -> Da luu ket qua JSON tai: ${OUT_PATH}`);
  }

  assert.equal(ingressFailed, 0, "Tat ca request hop le phai duoc Ingress chap nhan (202)");
  assert.equal(completedCount, sentRecords.length, "100% request phai COMPLETED");
  assert.ok(
    tokenVersionDelta >= completedCount,
    `Token version delta (${tokenVersionDelta}) phai >= completedCount (${completedCount})`
  );
  assert.equal(
    circuitTrippedDuringRun,
    false,
    "Khong duoc kich hoat Circuit Breaker (0 loi 429 / 5xx lien tiep)"
  );
  assert.equal(newHighDlq, 0, "Khong duoc phat sinh False DLQ o High queue");
  assert.equal(newLowDlq, 0, "Khong duoc phat sinh False DLQ o Low queue");
  assert.ok(
    cwRpsPoints.length > 0 && cwMaxObservedRps > 0,
    `CloudWatch EMF chua ghi nhan MockObservedRps > 0 (points=${cwRpsPoints.length}, max=${cwMaxObservedRps})`
  );
  assert.ok(
    cwMaxObservedRps <= 5,
    `MockObservedRps phai <= 5 req/s (thuc te: ${cwMaxObservedRps})`
  );
  assert.equal(
    cwMock429Sum,
    0,
    `Mock429Count trong luong Gateway phai = 0 (thuc te: ${cwMock429Sum})`
  );
  assert.ok(summary.latencyByClass.HIGH.count > 0, "Phai co mau do HIGH");
  assert.ok(summary.latencyByClass.NORMAL_LOW.count > 0, "Phai co mau do NORMAL_LOW");
  assert.ok(summary.latencyByClass.AGED_LOW.count > 0, "Phai co mau do AGED_LOW (>= 15s)");
  assert.ok(
    summary.latencyByClass.HIGH.p50 < summary.latencyByClass.AGED_LOW.p50,
    "p50 cua HIGH phai thap hon ro ret so voi AGED_LOW"
  );

  console.log("\nBENCHMARK TUAN 4 HOAN TAT & DAT 100% TIEU CHI!");
}

main()
  .catch((err) => {
    console.error("\nBENCHMARK TUAN 4 THAT BAI:", err);
    process.exitCode = 1;
  })
  .finally(() => {
    httpAgent.destroy();
    httpsAgent.destroy();
  });
