const SERVICE_CONFIGS = {
  "default-mock-api": {
    serviceId: "default-mock-api",
    capacity: 5,
    refillRatePerSec: 5,
  },
};

export function getServiceConfig(serviceId = "default-mock-api") {
  return SERVICE_CONFIGS[serviceId] || SERVICE_CONFIGS["default-mock-api"];
}