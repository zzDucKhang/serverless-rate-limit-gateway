let windowStartSec = Math.floor(Date.now() / 1000);
let countInWindow = 0;
const MAX_RPS = 5;

export const handler = async (event) => {
  const currentSec = Math.floor(Date.now() / 1000);
  if (currentSec !== windowStartSec) {
    windowStartSec = currentSec;
    countInWindow = 0;
  }

  countInWindow += 1;

  if (countInWindow > MAX_RPS) {
    return {
      statusCode: 429,
      headers: { "Content-Type": "application/json", "Retry-After": "1" },
      body: JSON.stringify({
        error: "Too Many Requests",
        message: `Rate limit of ${MAX_RPS} req/s exceeded`,
      }),
    };
  }

  return {
    statusCode: 200,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      status: "DELIVERED",
      requestId: event.headers?.["x-request-id"] || "unknown",
      processedAt: new Date().toISOString(),
    }),
  };
};