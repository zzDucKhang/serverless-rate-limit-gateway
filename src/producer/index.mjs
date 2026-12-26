import { randomUUID } from "node:crypto";
import { isSupportedService } from "../shared/service-registry.mjs";

let sqsBundlePromise = null;

async function getSqsBundle() {
  if (!sqsBundlePromise) {
    sqsBundlePromise = import("@aws-sdk/client-sqs").then((mod) => ({
      client: new mod.SQSClient({ maxAttempts: 2 }),
      SendMessageCommand: mod.SendMessageCommand,
    }));
  }
  return sqsBundlePromise;
}

const DEFAULT_TTL_SEC = Number(process.env.DEFAULT_MESSAGE_TTL_SEC || 600);
const MAX_TTL_SEC = Number(process.env.MAX_MESSAGE_TTL_SEC || 86400);
const MAX_SQS_BYTES = 256 * 1024;
const MAX_REQUEST_ID_LEN = 128;

function getHeader(headers, targetName) {
  if (!headers) return undefined;
  const lower = targetName.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === lower) return value;
  }
  return undefined;
}

function jsonResponse(statusCode, payload) {
  return {
    statusCode,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  };
}

function resolveRequestId(headers, body) {
  const idemHeader = getHeader(headers, "idempotency-key");
  if (idemHeader !== undefined) {
    if (typeof idemHeader !== "string") {
      return { error: "Idempotency-Key header must be a non-empty string" };
    }
    const trimmed = idemHeader.trim();
    if (!trimmed || trimmed.length > MAX_REQUEST_ID_LEN) {
      return {
        error: `Idempotency-Key must be 1-${MAX_REQUEST_ID_LEN} characters`,
      };
    }
    return { requestId: trimmed };
  }

  if (body.requestId !== undefined) {
    if (typeof body.requestId !== "string") {
      return { error: "requestId must be a non-empty string" };
    }
    const trimmed = body.requestId.trim();
    if (!trimmed || trimmed.length > MAX_REQUEST_ID_LEN) {
      return {
        error: `requestId must be 1-${MAX_REQUEST_ID_LEN} characters`,
      };
    }
    return { requestId: trimmed };
  }

  return { requestId: randomUUID() };
}

export const handler = async (event, context = {}) => {
  const awsRequestId = context?.awsRequestId || "local";
  const headers = event?.headers || {};

  const priorityRaw = String(
    getHeader(headers, "x-priority") ?? "low"
  ).toLowerCase();
  if (priorityRaw !== "high" && priorityRaw !== "low") {
    return jsonResponse(400, { error: "X-Priority must be 'high' or 'low'" });
  }

  const serviceId = String(
    getHeader(headers, "x-target-service") || "default-mock-api"
  );
  if (!isSupportedService(serviceId)) {
    return jsonResponse(400, {
      error: `Unknown X-Target-Service: ${serviceId}`,
    });
  }

  let body = {};
  try {
    const rawBody = event?.isBase64Encoded
      ? Buffer.from(event.body || "", "base64").toString("utf8")
      : event?.body;
    body = typeof rawBody === "string" ? JSON.parse(rawBody) : rawBody ?? {};
  } catch {
    return jsonResponse(400, { error: "Invalid JSON payload" });
  }

  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return jsonResponse(400, { error: "Request body must be a JSON object" });
  }

  const idCheck = resolveRequestId(headers, body);
  if (idCheck.error) {
    return jsonResponse(400, { error: idCheck.error });
  }

  let ttlSec = DEFAULT_TTL_SEC;
  if (body.ttlSeconds !== undefined) {
    if (
      typeof body.ttlSeconds !== "number" ||
      !Number.isFinite(body.ttlSeconds) ||
      body.ttlSeconds < 1 ||
      body.ttlSeconds > MAX_TTL_SEC
    ) {
      return jsonResponse(400, {
        error: `ttlSeconds must be a number between 1 and ${MAX_TTL_SEC}`,
      });
    }
    ttlSec = body.ttlSeconds;
  }

  const enqueuedAtMs = Date.now();
  const expiresAtMs = enqueuedAtMs + Math.round(ttlSec * 1000);
  const messageEnvelope = {
    requestId: idCheck.requestId,
    serviceId,
    priority: priorityRaw,
    targetEndpoint:
      typeof body.targetEndpoint === "string" && body.targetEndpoint.trim()
        ? body.targetEndpoint.trim()
        : "/external/v1/notify",
    payload: body.payload ?? {},
    enqueuedAtMs,
    expiresAtMs,
  };

  const serializedBody = JSON.stringify(messageEnvelope);
  if (Buffer.byteLength(serializedBody, "utf8") > MAX_SQS_BYTES) {
    return jsonResponse(400, { error: "Message exceeds SQS 256 KB limit" });
  }

  const targetQueueUrl =
    priorityRaw === "high"
      ? process.env.HIGH_QUEUE_URL || ""
      : process.env.LOW_QUEUE_URL || "";

  if (!targetQueueUrl) {
    if (process.env.AWS_LAMBDA_FUNCTION_NAME) {
      console.error(
        JSON.stringify({
          event: "MISSING_QUEUE_URL",
          awsRequestId,
          priority: priorityRaw,
          requestId: messageEnvelope.requestId,
        })
      );
      return jsonResponse(500, { error: "Queue configuration missing" });
    }
  } else {
    try {
      const { client, SendMessageCommand } = await getSqsBundle();
      await client.send(
        new SendMessageCommand({
          QueueUrl: targetQueueUrl,
          MessageBody: serializedBody,
        })
      );
    } catch (err) {
      console.error(
        JSON.stringify({
          event: "SQS_SEND_FAILED",
          awsRequestId,
          requestId: messageEnvelope.requestId,
          error: err.message,
        })
      );
      return jsonResponse(503, { error: "Queue service temporarily unavailable" });
    }
  }

  return jsonResponse(202, {
    status: "QUEUED",
    requestId: messageEnvelope.requestId,
    serviceId,
    priority: priorityRaw,
    enqueuedAtMs,
    expiresAtMs,
  });
};
