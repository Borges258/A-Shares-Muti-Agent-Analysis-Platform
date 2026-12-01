function loadQuoteConfig(values = {}) {
  const raw = values.QUOTE_NETWORK_ENABLED ?? "false";
  if (!["true", "false"].includes(raw)) throw new Error("Invalid quote switch");
  const number = (key, fallback, min, max) => {
    const n = Number(values[key] ?? fallback);
    if (!Number.isSafeInteger(n) || n < min || n > max) throw new Error("Invalid quote limit");
    return n;
  };
  return Object.freeze({ networkEnabled: raw === "true", intervalMs: number("QUOTE_INTERVAL_MS", 5000, 3000, 60000),
    barsIntervalMs: number("QUOTE_BARS_INTERVAL_MS", 60000, 30000, 300000), staleMs: number("QUOTE_STALE_MS", 15000, 3000, 300000),
    maxRequestsPerMinute: number("QUOTE_MAX_REQUESTS_PER_MINUTE", 90, 3, 180), maxSymbols: 5, maxClients: 8 });
}
export { loadQuoteConfig };
