import { randomUUID } from "node:crypto";

const HIGH_QUEUE_URL = process.env.HIGH_QUEUE_URL || "";
const LOW_QUEUE_URL = process.env.LOW_QUEUE_URL || "";

export const handler = async (event) => {
  const headers = event.headers || {};
  const priorityHeader = (headers["x-priority"] || headers["X-Priority"] || "low").toLowerCase();
  const priority = priorityHeader === "high" ? "high" : "low";
  const serviceId = headers["x-target-service"] || headers["X-Target-Service"] || "default-mock-api";

  let body = {};
  try {
    body = typeof event.body === "string" ? JSON.parse(event.body) : event.body || {};
  } catch {
    return {
      statusCode: 400,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ error: "Invalid JSON payload" }),
    };
  }

  const messageEnvelope = {
    requestId: body.requestId || randomUUID(),
    serviceId,
    priority,
    targetEndpoint: body.targetEndpoint || "/external/v1/notify",
    payload: body.payload || {},
    enqueuedAtMs: Date.now(),
  };

  const targetQueueUrl = priority === "high" ? HIGH_QUEUE_URL : LOW_QUEUE_URL;

  if (targetQueueUrl) {
    const { SQSClient, SendMessageCommand } = await import("@aws-sdk/client-sqs");
    const sqs = new SQSClient({});
    await sqs.send(
      new SendMessageCommand({
        QueueUrl: targetQueueUrl,
        MessageBody: JSON.stringify(messageEnvelope),
      })
    );
  }

  return {
    statusCode: 202,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      status: "QUEUED",
      requestId: messageEnvelope.requestId,
      serviceId,
      priority,
      enqueuedAtMs: messageEnvelope.enqueuedAtMs,
    }),
  };
};