import { RealSourceError } from "./real_sources.js";

function dataFetchPolicy(enabled, fetchImpl = globalThis.fetch) {
  return async (...args) => {
    if (enabled !== true) throw new RealSourceError("DATA_NETWORK_DISABLED: use local caches or explicitly enable data collection", { sourceId: "network-policy" });
    return fetchImpl(...args);
  };
}

export { dataFetchPolicy };
