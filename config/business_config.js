function loadBusinessConfig(values = {}) {
  const bool = (key) => { const value = values[key] ?? "false"; if (!["true", "false"].includes(value)) throw new Error("Invalid business switch"); return value === "true"; };
  const int = (key, fallback, min, max) => { const value = Number(values[key] ?? fallback); if (!Number.isSafeInteger(value) || value < min || value > max) throw new Error("Invalid business limit"); return value; };
  const symbols = (values.BUSINESS_SYMBOLS ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  if (symbols.length > 5 || new Set(symbols).size !== symbols.length || symbols.some((s) => !/^(?:6\d{5}|[03]\d{5}|[48]\d{5}|92\d{4})$/u.test(s))) throw new Error("Invalid business symbol list (maximum five)");
  const enabled = bool("BUSINESS_SCHEDULE_ENABLED");
  if (enabled && !symbols.length) throw new Error("Scheduled research requires explicit symbols");
  return Object.freeze({ enabled, unlimited: bool("BUSINESS_UNLIMITED"), symbols: Object.freeze(symbols), autoLlm: bool("BUSINESS_AUTO_LLM"), autoSearch: bool("BUSINESS_AUTO_SEARCH"),
    marketIntervalMs: int("BUSINESS_MARKET_INTERVAL_MIN", 15, 5, 1440) * 60000,
    newsIntervalMs: int("BUSINESS_NEWS_INTERVAL_MIN", 60, 15, 10080) * 60000,
    financialIntervalMs: int("BUSINESS_FINANCIAL_INTERVAL_MIN", 360, 60, 43200) * 60000,
    horizonBars: int("FORECAST_HORIZON_BARS", 5, 1, 20), quoteMaxAgeMs: int("FORECAST_QUOTE_MAX_AGE_MIN", 60, 1, 4320) * 60000,
    documentMaxAgeMs: int("FORECAST_DOCUMENT_MAX_AGE_DAYS", 120, 1, 366) * 86400000,
    minBars: int("FORECAST_MIN_BARS", 20, 20, 120), maxDailyRuns: int("BUSINESS_MAX_DAILY_RUNS", 24, 1, 100) });
}
export { loadBusinessConfig };
