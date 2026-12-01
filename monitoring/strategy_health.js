const HEALTH_STATES = Object.freeze({ HEALTHY: "HEALTHY", DEGRADED: "DEGRADED", INSUFFICIENT_DATA: "INSUFFICIENT_DATA", HALT: "HALT" });

class StrategyHealthError extends Error {
  constructor(message) {
    super(message);
    this.name = "StrategyHealthError";
  }
}

function finite(value, field) {
  if (!Number.isFinite(value)) throw new StrategyHealthError(`${field} must be finite`);
}

function assessStrategyHealth(metrics, thresholds) {
  for (const field of ["sampleSize", "drawdown", "slippageRatio", "riskAdjustedReturn"]) finite(metrics?.[field], field);
  for (const field of ["minimumSampleSize", "maxDrawdown", "maxSlippageRatio", "minimumRiskAdjustedReturn"]) finite(thresholds?.[field], field);
  if (metrics.sampleSize < thresholds.minimumSampleSize) {
    return { state: HEALTH_STATES.INSUFFICIENT_DATA, reasons: ["sample_size_below_minimum"], actions: ["keep_or_reduce_risk", "continue_observation"] };
  }
  if (metrics.hardRiskBreach === true) {
    return { state: HEALTH_STATES.HALT, reasons: ["hard_risk_breach"], actions: ["stop_new_orders", "independent_review"] };
  }
  const reasons = [];
  if (metrics.drawdown > thresholds.maxDrawdown) reasons.push("drawdown_degraded");
  if (metrics.slippageRatio > thresholds.maxSlippageRatio) reasons.push("slippage_degraded");
  if (metrics.riskAdjustedReturn < thresholds.minimumRiskAdjustedReturn) reasons.push("risk_adjusted_return_degraded");
  if (reasons.length > 0) {
    return { state: HEALTH_STATES.DEGRADED, reasons, actions: ["reduce_risk", "diagnose_market_state"] };
  }
  return { state: HEALTH_STATES.HEALTHY, reasons: ["metrics_within_thresholds"], actions: ["continue_authorized_scope"] };
}

export { HEALTH_STATES, StrategyHealthError, assessStrategyHealth };
