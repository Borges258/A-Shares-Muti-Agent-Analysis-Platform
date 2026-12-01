import { createAgentReport } from "./contracts.js";

class MarketAnalysisAgent {
  constructor({ maxAgeMs = 24 * 60 * 60 * 1000, clock = () => new Date() } = {}) {
    this.agentId = "MARKET_ANALYSIS_AGENT";
    this.maxAgeMs = maxAgeMs;
    this.clock = clock;
  }

  analyze({ symbol, snapshot }) {
    const row = snapshot?.rows?.find((item) => item.symbol === symbol);
    const marketTime = row?.marketTimestamp ?? snapshot?.asOf ?? null;
    const ageMs = marketTime ? this.clock() - new Date(marketTime) : Infinity;
    const warnings = [];
    if (snapshot?.researchInput?.quoteStale || snapshot?.researchInput?.quoteUnavailable) warnings.push("latest_quote_channel_stale_or_unavailable");
    if (!row) warnings.push("symbol_missing_from_market_snapshot");
    if (!Number.isFinite(ageMs) || ageMs > this.maxAgeMs) warnings.push("market_snapshot_stale_or_unknown");
    if (ageMs < -30000) warnings.push("market_snapshot_from_future");
    if (row && (!Number.isFinite(row.lastPrice) || row.lastPrice <= 0 || !Number.isFinite(row.turnover) || row.turnover < 0)) warnings.push("market_snapshot_invalid_fields");
    return createAgentReport({
      agentId: this.agentId,
      symbol,
      status: !row ? "NO_DATA" : warnings.length > 0 ? "STALE" : "READY",
      asOf: Number.isFinite(new Date(marketTime ?? NaN).valueOf()) && ageMs >= -30000 ? marketTime : this.clock(),
      facts: row ? {
        name: row.name,
        market: row.market,
        industry: row.industry,
        industrySource: snapshot?.fieldLineage?.industry ?? null,
        lastPrice: row.lastPrice,
        changePercent: row.changePercent,
        turnover: row.turnover,
        volume: row.volume,
        pe: row.pe,
        pb: row.pb,
        marketTimestamp: row.marketTimestamp
      } : {},
      warnings,
      uncertainty: ["single-source public market snapshot", ...(row?.industry === "UNKNOWN" ? ["industry classification unavailable"] : ["industry classification is descriptive and may change upstream"])],
      clock: this.clock
    });
  }
}

export { MarketAnalysisAgent };
