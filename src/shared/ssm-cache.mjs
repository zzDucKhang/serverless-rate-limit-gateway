let ssmClientPromise = null;
let cachedApiKey = "";
let cachedAtMs = 0;
let inFlightPromise = null;
let inFlightIsForce = false;
let customFetcherForTest = null;

export const DEFAULT_SSM_CACHE_TTL_MS = 5 * 60 * 1000;

function getCacheTtlMs() {
  const parsed = Number(process.env.SSM_CACHE_TTL_MS);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_SSM_CACHE_TTL_MS;
}

async function getSsmBundle() {
  if (!ssmClientPromise) {
    ssmClientPromise = import("@aws-sdk/client-ssm").then(
      ({ SSMClient, GetParameterCommand }) => ({
        client: new SSMClient({ maxAttempts: 2 }),
        GetParameterCommand,
      })
    );
  }
  return ssmClientPromise;
}

async function fetchParameterValue(paramName) {
  if (customFetcherForTest) {
    return customFetcherForTest(paramName);
  }
  const { client, GetParameterCommand } = await getSsmBundle();
  const res = await client.send(
    new GetParameterCommand({
      Name: paramName,
      WithDecryption: true,
    })
  );
  return res.Parameter?.Value || "";
}

export async function getMockApiKey({ forceRefresh = false, nowMs = Date.now() } = {}) {
  if (!customFetcherForTest && process.env.MOCK_API_KEY) {
    return process.env.MOCK_API_KEY;
  }

  const ttlMs = getCacheTtlMs();
  if (!forceRefresh && cachedApiKey && nowMs - cachedAtMs < ttlMs) {
    return cachedApiKey;
  }

  if (inFlightPromise && (!forceRefresh || inFlightIsForce)) {
    return inFlightPromise;
  }

  const paramName =
    process.env.MOCK_API_KEY_PARAM || "/rate-limit-gateway/mock-api-key";
  const isForcedCall = Boolean(forceRefresh);

  const fetchPromise = (async () => {
    const value = await fetchParameterValue(paramName);
    if (!value) {
      throw new Error(`SSM parameter '${paramName}' is empty or missing`);
    }
    cachedApiKey = value;
    cachedAtMs = Date.now();
    if (process.env.AWS_LAMBDA_FUNCTION_NAME) {
      console.info(
        JSON.stringify({
          event: isForcedCall ? "SSM_CACHE_FORCE_REFRESHED" : "SSM_CACHE_LOADED",
          paramName,
          ttlMs,
        })
      );
    }
    return cachedApiKey;
  })();

  inFlightPromise = fetchPromise;
  inFlightIsForce = isForcedCall;

  try {
    return await fetchPromise;
  } finally {
    if (inFlightPromise === fetchPromise) {
      inFlightPromise = null;
      inFlightIsForce = false;
    }
  }
}

export function resetMockApiKeyCache() {
  cachedApiKey = "";
  cachedAtMs = 0;
  inFlightPromise = null;
  inFlightIsForce = false;
}

export function setSsmFetcherForTest(fn) {
  customFetcherForTest = fn || null;
  resetMockApiKeyCache();
}
