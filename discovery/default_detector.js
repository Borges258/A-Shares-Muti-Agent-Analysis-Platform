class DefaultDetectorError extends Error {
  constructor(message) {
    super(message);
    this.name = "DefaultDetectorError";
  }
}

function createDefaultOpportunityDetector({ minimumTurnover = 100_000_000, priceMovePercent = 3, maximumPriceMovePercent = 11, maximumPb = 1, maximumPe = 15, includeSpecialTreatment = false } = {}) {
  const limits = { minimumTurnover, priceMovePercent, maximumPriceMovePercent, maximumPb, maximumPe };
  if (Object.values(limits).some((value) => !Number.isFinite(value) || value <= 0)) throw new DefaultDetectorError("Detector limits must be positive finite numbers");
  return (row) => {
    if (!includeSpecialTreatment && /(?:\*?ST|退市)/iu.test(row.name ?? "")) return [];
    if (row.turnover < minimumTurnover) return [];
    const opportunities = [];
    const absoluteChange = Math.abs(row.changePercent);
    if (Number.isFinite(absoluteChange) && absoluteChange >= priceMovePercent && absoluteChange <= maximumPriceMovePercent) {
      opportunities.push({
        type: row.changePercent >= 0 ? "PRICE_MOMENTUM" : "PRICE_REVERSAL_WATCH",
        reason: `${row.symbol} absolute price change ${absoluteChange.toFixed(2)}% with turnover ${Math.round(row.turnover)}`,
        priorityScore: Math.min(1, absoluteChange / maximumPriceMovePercent) * 0.7 + Math.min(1, row.turnover / 1_000_000_000) * 0.3,
        metrics: { changePercent: row.changePercent, turnover: row.turnover, lastPrice: row.lastPrice },
        candidateStrategies: [row.changePercent >= 0 ? "price-momentum-research-v1" : "price-reversal-research-v1"],
        risks: ["single_snapshot_signal", "price_limit_or_suspension_status_unavailable", "requires_multi_source_verification"]
      });
    }
    if (Number.isFinite(row.pb) && row.pb > 0 && row.pb <= maximumPb && Number.isFinite(row.pe) && row.pe > 0 && row.pe <= maximumPe) {
      opportunities.push({
        type: "LOW_VALUATION_WATCH",
        reason: `${row.symbol} PB ${row.pb} and PE ${row.pe} passed research-only valuation thresholds`,
        priorityScore: Math.min(1, (maximumPb - row.pb) / maximumPb + 0.5) * 0.6 + Math.min(1, row.turnover / 1_000_000_000) * 0.4,
        metrics: { pb: row.pb, pe: row.pe, turnover: row.turnover, lastPrice: row.lastPrice },
        candidateStrategies: ["fundamental-value-research-v1"],
        risks: ["value_trap", "industry_relative_valuation_missing", "financial_numeric_fields_require_pdf_reconciliation"]
      });
    }
    return opportunities;
  };
}

export { DefaultDetectorError, createDefaultOpportunityDetector };
