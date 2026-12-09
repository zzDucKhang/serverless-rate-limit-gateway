import { tryAcquireTokenFromDynamoDB } from "../shared/rate-limiters/token-bucket.mjs";
import { getServiceConfig } from "../shared/service-registry.mjs";
import { publishGatewayMetrics } from "../shared/metrics.mjs";

const HIGH_QUEUE_URL = process.env.HIGH_QUEUE_URL || "";
const LOW_QUEUE_URL = process.env.LOW_QUEUE_URL || "";
const BUCKET_TABLE_NAME = process.env.BUCKET_TABLE_NAME || "rate-limit-token-bucket";
const MOCK_API_URL = process.env.MOCK_API_URL || "";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export const handler = async (_event, context) => {
  if (!HIGH_QUEUE_URL || !LOW_QUEUE_URL || !MOCK_API_URL) {
    return { statusCode: 200, message: "Week 1 Skeleton: AWS env vars not configured yet." };
  }

  const { SQSClient, ReceiveMessageCommand, DeleteMessageCommand } = await import(
    "@aws-sdk/client-sqs"
  );
  const sqs = new SQSClient({});
  let processedCount = 0;

  while (context.getRemainingTimeInMillis() > 5000) {
    // 1. Luôn ưu tiên đọc từ High Priority Queue trước
    let res = await sqs.send(
      new ReceiveMessageCommand({
        QueueUrl: HIGH_QUEUE_URL,
        MaxNumberOfMessages: 1,
        WaitTimeSeconds: 1,
      })
    );
    let activeQueueUrl = HIGH_QUEUE_URL;

    // 2. Chỉ đọc Low Priority Queue khi High Queue rỗng
    if (!res.Messages || res.Messages.length === 0) {
      res = await sqs.send(
        new ReceiveMessageCommand({
          QueueUrl: LOW_QUEUE_URL,
          MaxNumberOfMessages: 1,
          WaitTimeSeconds: 2,
        })
      );
      activeQueueUrl = LOW_QUEUE_URL;
    }

    if (!res.Messages || res.Messages.length === 0) break;

    const msg = res.Messages[0];
    const envelope = JSON.parse(msg.Body);
    const svcConfig = getServiceConfig(envelope.serviceId);

    // 3. Chờ xin token từ DynamoDB Token Bucket (đảm bảo <= 5 req/s)
    let tokenResult = await tryAcquireTokenFromDynamoDB({
      tableName: BUCKET_TABLE_NAME,
      serviceId: svcConfig.serviceId,
      capacity: svcConfig.capacity,
      refillRatePerSec: svcConfig.refillRatePerSec,
    });

    while (!tokenResult.allowed && context.getRemainingTimeInMillis() > 5000) {
      await sleep(Math.min(tokenResult.retryAfterMs, 250));
      tokenResult = await tryAcquireTokenFromDynamoDB({
        tableName: BUCKET_TABLE_NAME,
        serviceId: svcConfig.serviceId,
        capacity: svcConfig.capacity,
        refillRatePerSec: svcConfig.refillRatePerSec,
      });
    }

    if (!tokenResult.allowed) break;

    // 4. Gọi Mock Third-Party API và ghi nhận độ trễ
    const apiRes = await fetch(MOCK_API_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Request-Id": envelope.requestId },
      body: JSON.stringify(envelope.payload),
    });

    const endToEndLatencyMs = Date.now() - envelope.enqueuedAtMs;
    const isSuccess = apiRes.status >= 200 && apiRes.status < 300;

    await publishGatewayMetrics({
      priority: envelope.priority,
      isSuccess,
      isThrottled429: apiRes.status === 429,
      latencyMs: endToEndLatencyMs,
    });

    if (isSuccess) {
      await sqs.send(
        new DeleteMessageCommand({
          QueueUrl: activeQueueUrl,
          ReceiptHandle: msg.ReceiptHandle,
        })
      );
      processedCount += 1;
    }
  }

  return { statusCode: 200, processedCount };
};