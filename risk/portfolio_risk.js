class PortfolioRiskError extends Error {
  constructor(message) {
    super(message);
    this.name = "PortfolioRiskError";
  }
}

function finiteNonNegative(value, field) {
  if (!Number.isFinite(value) || value < 0) {
    throw new PortfolioRiskError(`${field} must be a finite non-negative number`);
  }
}

function validateLimits(limits) {
  const fields = ["maxSingleNameWeight", "maxIndustryWeight", "maxPortfolioRisk", "minCashBuffer", "singleTradeRiskBudget"];
  for (const field of fields) {
    finiteNonNegative(limits?.[field], field);
  }
  if (limits.maxSingleNameWeight > 1 || limits.maxIndustryWeight > 1 || limits.minCashBuffer > 1) {
    throw new PortfolioRiskError("Weight and cash buffer limits must be ratios between 0 and 1");
  }
}

function aggregatePositions(positions) {
  const bySymbol = new Map();
  const byIndustry = new Map();
  for (const position of positions ?? []) {
    for (const [field, value] of Object.entries({ symbol: position.symbol, industry: position.industry, marketValue: position.marketValue, risk: position.risk })) {
      if (field === "symbol" || field === "industry") {
        if (typeof value !== "string" || value.length === 0) throw new PortfolioRiskError(`${field} is required on every position`);
      } else {
        finiteNonNegative(value, `position.${field}`);
      }
    }
    bySymbol.set(position.symbol, (bySymbol.get(position.symbol) ?? 0) + position.marketValue);
    byIndustry.set(position.industry, (byIndustry.get(position.industry) ?? 0) + position.marketValue);
  }
  return { bySymbol, byIndustry };
}

function assessPortfolioTrade({ accountNetValue, cash, positions = [], candidate, limits, riskState = null, accountStateKnown = false, dataHealthy = false }) {
  finiteNonNegative(accountNetValue, "accountNetValue");
  finiteNonNegative(cash, "cash");
  validateLimits(limits);
  if (accountNetValue <= 0) throw new PortfolioRiskError("accountNetValue must be positive");
  if (!candidate || typeof candidate.symbol !== "string" || typeof candidate.industry !== "string") {
    throw new PortfolioRiskError("Candidate symbol and industry are required");
  }
  finiteNonNegative(candidate.notional, "candidate.notional");
  finiteNonNegative(candidate.risk, "candidate.risk");
  if (candidate.notional <= 0 || candidate.risk <= 0 || !candidate.symbol.trim() || !candidate.industry.trim() || candidate.industry === "UNKNOWN") {
    return { status: "REJECT", approvedNotional: 0, reasons: ["candidate_risk_notional_or_industry_unknown"] };
  }
  if (!accountStateKnown || !dataHealthy) {
    return { status: "REJECT", approvedNotional: 0, reasons: ["account_or_data_state_unknown"] };
  }
  if (!["S0", "S1"].includes(riskState)) {
    return { status: "REJECT", approvedNotional: 0, reasons: [`risk_state_${riskState}_blocks_new_orders`] };
  }
  const { bySymbol, byIndustry } = aggregatePositions(positions);
  const currentNameValue = bySymbol.get(candidate.symbol) ?? 0;
  const currentIndustryValue = byIndustry.get(candidate.industry) ?? 0;
  const currentRisk = (positions ?? []).reduce((total, position) => total + position.risk, 0);
  const availableCashAfterBuffer = Math.max(0, cash - accountNetValue * limits.minCashBuffer);
  const approvedNotional = Math.min(
    candidate.notional,
    availableCashAfterBuffer,
    Math.max(0, accountNetValue * limits.maxSingleNameWeight - currentNameValue),
    Math.max(0, accountNetValue * limits.maxIndustryWeight - currentIndustryValue),
    candidate.risk > 0 ? (Math.max(0, accountNetValue * limits.maxPortfolioRisk - currentRisk) / candidate.risk) * candidate.notional : candidate.notional,
    candidate.risk > 0 ? (accountNetValue * limits.singleTradeRiskBudget / candidate.risk) * candidate.notional : candidate.notional
  );
  const reasons = [];
  if (approvedNotional < candidate.notional) reasons.push("candidate_reduced_to_fit_limits");
  if (availableCashAfterBuffer <= 0) reasons.push("cash_buffer_limit");
  if (currentNameValue + approvedNotional > accountNetValue * limits.maxSingleNameWeight) reasons.push("single_name_limit");
  if (currentIndustryValue + approvedNotional > accountNetValue * limits.maxIndustryWeight) reasons.push("industry_limit");
  if (currentRisk + candidate.risk * (approvedNotional / Math.max(candidate.notional, 1)) > accountNetValue * limits.maxPortfolioRisk) reasons.push("portfolio_risk_limit");
  if (approvedNotional <= 0) {
    return { status: "REJECT", approvedNotional: 0, reasons: reasons.length ? reasons : ["no_risk_budget_available"] };
  }
  return {
    status: approvedNotional < candidate.notional ? "REDUCE" : "PASS",
    approvedNotional,
    reasons: reasons.length ? reasons : ["all_portfolio_limits_passed"],
    projected: {
      nameWeight: (currentNameValue + approvedNotional) / accountNetValue,
      industryWeight: (currentIndustryValue + approvedNotional) / accountNetValue,
      cashBuffer: (cash - approvedNotional) / accountNetValue,
      portfolioRisk: currentRisk + candidate.risk * (approvedNotional / Math.max(candidate.notional, 1))
    }
  };
}

export { PortfolioRiskError, assessPortfolioTrade, validateLimits };
