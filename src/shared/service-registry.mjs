const SERVICE_CONFIGS = {
  "default-mock-api": {
    serviceId: "default-mock-api",
    capacity: 5,
    refillRatePerSec: 5,
  },
};

// check if serviceId is supported and return its config, otherwise throw an error
export function isSupportedService(serviceId) {
  return Boolean(
    serviceId && Object.prototype.hasOwnProperty.call(SERVICE_CONFIGS, serviceId)
  );
}

export function getServiceConfig(serviceId = "default-mock-api") {
  if (!isSupportedService(serviceId)) {
    throw new Error(`Unsupported target service: ${serviceId}`);
  }
  return SERVICE_CONFIGS[serviceId];
}