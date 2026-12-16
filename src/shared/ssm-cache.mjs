let ssmClientPromise = null;
let cachedApiKey = process.env.MOCK_API_KEY || "";

async function getSsmClient() {
  if (!ssmClientPromise) {
    ssmClientPromise = import("@aws-sdk/client-ssm").then(({ SSMClient }) => ({
      client: new SSMClient({}),
    }));
  }
  return ssmClientPromise;
}

export async function getMockApiKey() {
  if (cachedApiKey) return cachedApiKey;

  const paramName =
    process.env.MOCK_API_KEY_PARAM || "/rate-limit-gateway/mock-api-key";
  const [{ client }, { GetParameterCommand }] = await Promise.all([
    getSsmClient(),
    import("@aws-sdk/client-ssm"),
  ]);

  const res = await client.send(
    new GetParameterCommand({
      Name: paramName,
      WithDecryption: true,
    })
  );

  const value = res.Parameter?.Value || "";
  if (!value) {
    throw new Error(`SSM parameter '${paramName}' is empty or missing`);
  }
  cachedApiKey = value;
  return cachedApiKey;
}