class CollectionConfigError extends Error { constructor() { super("Invalid collection configuration"); this.name = "CollectionConfigError"; } }
function loadCollectionConfig(values = {}) {
  const boolean = (key, fallback) => { const value = values[key] ?? fallback; if (!["true", "false"].includes(value)) throw new CollectionConfigError(); return value === "true"; };
  const integer = (key, fallback, maximum) => { const value = Number(values[key] ?? fallback); if (!Number.isSafeInteger(value) || value <= 0 || value > maximum) throw new CollectionConfigError(); return value; };
  const key = values.TAVILY_API_KEY ?? values.tavily_api_key ?? "";
  if (typeof key !== "string") throw new CollectionConfigError();
  const search = { enabled: boolean("TAVILY_ENABLED", key ? "true" : "false"), configured: Boolean(key),
    unlimited: boolean("TAVILY_UNLIMITED", "false"),
    maxDailyCalls: integer("TAVILY_MAX_DAILY_CALLS", 3, 100), maxResults: integer("TAVILY_MAX_RESULTS", 5, 10) };
  Object.defineProperty(search, "apiKey", { value: key, enumerable: false });
  return Object.freeze({ networkEnabled: boolean("COLLECTION_NETWORK_ENABLED", values.DATA_NETWORK_ENABLED ?? "false"),
    timeoutMs: integer("COLLECTION_TIMEOUT_MS", 15000, 30000), maxRequests: integer("COLLECTION_MAX_REQUESTS", 12, 30),
    maxResponseBytes: integer("COLLECTION_MAX_RESPONSE_BYTES", 2097152, 8388608), maxRecordsPerSource: integer("COLLECTION_MAX_RECORDS_PER_SOURCE", 20, 50),
    cooldownMs: integer("COLLECTION_COOLDOWN_MS", 30000, 3600000), cacheFreshMs: integer("COLLECTION_CACHE_FRESH_MS", 300000, 86400000),
    search: Object.freeze(search) });
}
export { loadCollectionConfig, CollectionConfigError };
