import { randomUUID } from "node:crypto";
import { isSupportedService } from "../shared/service-registry.mjs";

let sqsBundlePromise = null;

async function getSqsBundle() {
  if (!sqsBundlePromise) {
    sqsBundlePromise = import("@aws-sdk/client-sqs").then((mod) => ({
      client: new mod.SQSClient({}),
      SendMessageCommand: mod.SendMessageCommand,
    }));
  }
  return sqsBundlePromise;
}

const HIGH_QUEUE_URL = process.env.HIGH_QUEUE_URL || "";
const LOW_QUEUE_URL = process.env.LOW_QUEUE_URL || "";
const DEFAULT_TTL_SEC = Number(process.env.DEFAULT_MESSAGE_TTL_SEC || 600);
const MAX_SQS_BYTES = 256 * 1024;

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

export const handler = async (event) => {
  const headers = event?.headers || {};
  const priorityRaw = String(getHeader(headers, "x-priority") ?? "low").toLowerCase();
  if (priorityRaw !== "high" && priorityRaw !== "low") {
    return jsonResponse(400, { error: "X-Priority must be 'high' or 'low'" });
  }

  const serviceId = String(getHeader(headers, "x-target-service") || "default-mock-api");
  if (!isSupportedService(serviceId)) {
    return jsonResponse(400, { error: `Unknown X-Target-Service: ${serviceId}` });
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

  const enqueuedAtMs = Date.now();
  const parsedTtl = Number(body.ttlSeconds);
  const ttlSec =
    Number.isFinite(parsedTtl) && parsedTtl > 0 ? parsedTtl : DEFAULT_TTL_SEC;
  const expiresAtMs = enqueuedAtMs + Math.round(ttlSec * 1000);

  const messageEnvelope = {
    requestId: body.requestId || randomUUID(),
    serviceId,
    priority: priorityRaw,
    targetEndpoint: body.targetEndpoint || "/external/v1/notify",
    payload: body.payload ?? {},
    enqueuedAtMs,
    expiresAtMs,
  };

  const serializedBody = JSON.stringify(messageEnvelope);
  if (Buffer.byteLength(serializedBody, "utf8") > MAX_SQS_BYTES) {
    return jsonResponse(400, { error: "Message exceeds SQS 256 KB limit" });
  }

  const targetQueueUrl = priorityRaw === "high" ? HIGH_QUEUE_URL : LOW_QUEUE_URL;
  if (targetQueueUrl) {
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