const NAMESPACE = process.env.METRICS_NAMESPACE || "RateLimitedGateway";

export async function publishGatewayMetrics({ priority, isSuccess, isThrottled429, latencyMs }) {
  // Bỏ qua khi chạy Unit Test cục bộ ngoài môi trường Lambda
  if (!process.env.AWS_LAMBDA_FUNCTION_NAME) return;

  const { CloudWatchClient, PutMetricDataCommand } = await import("@aws-sdk/client-cloudwatch");
  const cw = new CloudWatchClient({});

  await cw.send(
    new PutMetricDataCommand({
      Namespace: NAMESPACE,
      MetricData: [
        {
          MetricName: "SuccessRate",
          Dimensions: [{ Name: "Priority", Value: priority }],
          Value: isSuccess ? 100 : 0,
          Unit: "Percent",
        },
        {
          MetricName: "EndToEndLatency",
          Dimensions: [{ Name: "Priority", Value: priority }],
          Value: latencyMs,
          Unit: "Milliseconds",
        },
        {
          MetricName: "Mock429Count",
          Value: isThrottled429 ? 1 : 0,
          Unit: "Count",
        },
      ],
    })
  );
}