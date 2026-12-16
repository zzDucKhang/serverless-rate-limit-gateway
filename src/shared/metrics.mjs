const NAMESPACE = process.env.METRICS_NAMESPACE || "RateLimitedGateway";

function shouldEmitMetrics() {
  return Boolean(
    process.env.AWS_LAMBDA_FUNCTION_NAME || process.env.ENABLE_LOCAL_EMF === "true"
  );
}

export function publishGatewayMetrics({
  priorityClass,
  isSuccess,
  isExpired = false,
  isThrottled429 = false,
  latencyMs = 0,
}) {
  if (!shouldEmitMetrics()) return;

  const metricEntry = {
    _aws: {
      Timestamp: Date.now(),
      CloudWatchMetrics: [
        {
          Namespace: NAMESPACE,
          // Phát đồng thời theo từng Class và tổng hợp ([]) cho Dashboard Metric Math
          Dimensions: [["Class"], []],
          Metrics: [
            { Name: "SuccessCount", Unit: "Count" },
            { Name: "FailCount", Unit: "Count" },
            { Name: "ExpiredCount", Unit: "Count" },
            { Name: "EndToEndLatency", Unit: "Milliseconds" },
          ],
        },
        {
          Namespace: NAMESPACE,
          // Tách riêng theo Class để không trùng với Mock429Count ([]) của Mock API
          Dimensions: [["Class"]],
          Metrics: [{ Name: "Mock429Count", Unit: "Count" }],
        },
      ],
    },
    Class: priorityClass,
    SuccessCount: !isExpired && isSuccess ? 1 : 0,
    FailCount: !isExpired && !isSuccess ? 1 : 0,
    ExpiredCount: isExpired ? 1 : 0,
    Mock429Count: isThrottled429 ? 1 : 0,
    EndToEndLatency: Math.max(0, Math.round(latencyMs)),
  };

  console.log(JSON.stringify(metricEntry));
}

export function publishMockMetrics({ observedCountInSec, isThrottled429 }) {
  if (!shouldEmitMetrics()) return;

  const metricEntry = {
    _aws: {
      Timestamp: Date.now(),
      CloudWatchMetrics: [
        {
          Namespace: NAMESPACE,
          Dimensions: [[]],
          Metrics: [
            { Name: "MockObservedRps", Unit: "Count" },
            { Name: "Mock429Count", Unit: "Count" },
          ],
        },
      ],
    },
    MockObservedRps: observedCountInSec,
    Mock429Count: isThrottled429 ? 1 : 0,
  };

  console.log(JSON.stringify(metricEntry));
}