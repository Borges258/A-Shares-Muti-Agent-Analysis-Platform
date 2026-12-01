class QuantAnalysisError extends Error {
  constructor(message) {
    super(message);
    this.name = "QuantAnalysisError";
  }
}

function validateBars(bars) {
  if (!Array.isArray(bars) || bars.length === 0) throw new QuantAnalysisError("bars must be a non-empty array");
  let previousTime = -Infinity;
  for (const bar of bars) {
    const time = new Date(bar?.timestamp).valueOf();
    if (!Number.isFinite(time) || time <= previousTime) throw new QuantAnalysisError("Bar timestamps must be valid and strictly increasing");
    previousTime = time;
    for (const field of ["open", "high", "low", "close", "volume", "turnover"]) {
      if (!Number.isFinite(bar[field]) || bar[field] < 0) throw new QuantAnalysisError(`Bar ${field} must be a finite non-negative number`);
    }
    if (bar.low > Math.min(bar.open, bar.close) || bar.high < Math.max(bar.open, bar.close) || bar.low > bar.high) {
      throw new QuantAnalysisError("Bar OHLC values are inconsistent");
    }
    if (bar.close <= 0 || bar.open <= 0) throw new QuantAnalysisError("Bar open and close must be positive");
  }
}

function mean(values) {
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function analyzeBars(bars, { asOf, lookback = 20 } = {}) {
  validateBars(bars);
  if (!Number.isInteger(lookback) || lookback < 2) throw new QuantAnalysisError("lookback must be an integer >= 2");
  const latest = bars.at(-1);
  if (asOf !== undefined && !Number.isFinite(new Date(asOf).valueOf())) throw new QuantAnalysisError("asOf must be a valid timestamp");
  if (asOf && new Date(latest.timestamp) > new Date(asOf)) throw new QuantAnalysisError("Bars contain data after the requested asOf time");
  const window = bars.slice(-lookback);
  if (window.length < lookback) return { status: "INSUFFICIENT_DATA", requiredBars: lookback, availableBars: window.length, asOf: latest.timestamp };
  const returns = window.slice(1).map((bar, index) => bar.close / window[index].close - 1);
  const averageReturn = mean(returns);
  const volatility = Math.sqrt(mean(returns.map((value) => (value - averageReturn) ** 2)));
  let peak = window[0].close;
  let maxDrawdown = 0;
  for (const bar of window) {
    peak = Math.max(peak, bar.close);
    maxDrawdown = Math.max(maxDrawdown, (peak - bar.close) / peak);
  }
  return {
    status: "READY",
    asOf: latest.timestamp,
    lookback,
    close: latest.close,
    averageTurnover: mean(window.map((bar) => bar.turnover)),
    returnVolatility: volatility,
    maxDrawdown,
    trendReturn: window.at(-1).close / window[0].close - 1,
    assumptions: ["descriptive historical metrics only", "not a return forecast", "no future bars included"]
  };
}

function scoreOpportunity(dimensions, weights) {
  const names = ["expectedReturn", "lossRisk", "confidence", "tradingCost", "liquidity", "portfolioFit", "informationFreshness", "strategyHealth"];
  if (!weights || names.some((name) => !Number.isFinite(weights[name]) || weights[name] < 0)) {
    throw new QuantAnalysisError("All non-negative score weights must be provided explicitly");
  }
  if (!dimensions || names.some((name) => !Number.isFinite(dimensions[name]) || dimensions[name] < 0 || dimensions[name] > 1)) {
    throw new QuantAnalysisError("All score dimensions must be provided as ratios between 0 and 1");
  }
  const totalWeight = names.reduce((sum, name) => sum + weights[name], 0);
  if (Math.abs(totalWeight - 1) > 1e-9) throw new QuantAnalysisError("Score weights must sum to 1");
  const direction = { expectedReturn: 1, lossRisk: -1, confidence: 1, tradingCost: -1, liquidity: 1, portfolioFit: 1, informationFreshness: 1, strategyHealth: 1 };
  const contributions = Object.fromEntries(names.map((name) => [name, weights[name] * (direction[name] > 0 ? dimensions[name] : 1 - dimensions[name])]));
  return { score: names.reduce((sum, name) => sum + contributions[name], 0), contributions, authorized: false };
}

export { QuantAnalysisError, analyzeBars, scoreOpportunity, validateBars };
