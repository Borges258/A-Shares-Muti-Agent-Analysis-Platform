import { TRADE_USABLE_SCOPES } from "../data/evidence.js";

function unique(values) {
  return [...new Set(values.filter((value) => value !== null && value !== undefined))];
}

function finite(value) {
  return Number.isFinite(value);
}

function synthesizeAgentReports({ reports, evidence, generatedAt }) {
  const byAgent = Object.fromEntries(reports.map((report) => [report.agentId, report]));
  const evidenceIds = new Set(reports.flatMap((report) => report.evidenceIds));
  const relevantEvidence = evidence.filter((record) => evidenceIds.has(record.evidenceId));
  const verified = relevantEvidence.filter((record) => record.status === "VERIFIED");
  const tradeUsableVerified = verified.filter((record) => TRADE_USABLE_SCOPES.has(record.verification?.verificationScope));
  const sourceCoverage = {
    evidenceCount: relevantEvidence.length,
    uniqueSourceCount: new Set(relevantEvidence.map((record) => record.sourceId)).size,
    sourceIds: unique(relevantEvidence.map((record) => record.sourceId)).sort(),
    sourceTypes: unique(relevantEvidence.map((record) => record.sourceType)).sort(),
    pendingCount: relevantEvidence.filter((record) => record.status === "PENDING").length,
    verifiedCount: verified.length,
    tradeUsableVerifiedCount: tradeUsableVerified.length,
    duplicateCount: relevantEvidence.filter((record) => record.duplicateOf).length
  };
  const agentCoverage = reports.map((report) => ({ agentId: report.agentId, status: report.status, asOf: report.asOf, evidenceCount: report.evidenceIds.length, warningCount: report.warnings.length, uncertaintyCount: report.uncertainty.length }));
  const news = byAgent.NEWS_ANALYSIS_AGENT?.facts ?? {};
  const disclosures = byAgent.DISCLOSURE_ANALYSIS_AGENT?.facts ?? {};
  const fundamental = byAgent.FUNDAMENTAL_ANALYSIS_AGENT?.facts ?? {};
  const market = byAgent.MARKET_ANALYSIS_AGENT?.facts ?? {};
  const catalysts = [
    ...(news.catalystFlags ?? []).map((flag) => ({ origin: "NEWS", ...flag })),
    ...(disclosures.eventFlags ?? []).map((flag) => ({ origin: "DISCLOSURE", ...flag }))
  ];
  const risks = [
    ...(news.riskFlags ?? []).map((flag) => ({ origin: "NEWS", ...flag })),
    ...(disclosures.riskFlags ?? []).map((flag) => ({ origin: "DISCLOSURE", ...flag }))
  ];
  const latestFinancials = fundamental.latest ?? null;
  const conflicts = [];
  if (catalysts.length > 0 && risks.length > 0) conflicts.push("positive_and_negative_event_signals_coexist");
  if (finite(latestFinancials?.revenueGrowth) && finite(latestFinancials?.netProfitGrowth) && latestFinancials.revenueGrowth > 0 && latestFinancials.netProfitGrowth < 0) conflicts.push("revenue_growth_and_profit_decline_diverge");
  if (finite(market.changePercent) && market.changePercent > 0 && risks.length > 0) conflicts.push("positive_price_move_coexists_with_risk_flags");
  if (sourceCoverage.evidenceCount > 0 && sourceCoverage.uniqueSourceCount === 1) conflicts.push("single_source_concentration");
  const unresolvedAgents = reports.filter((report) => report.status !== "READY").map((report) => report.agentId);
  const readiness = unresolvedAgents.length > 0 || sourceCoverage.tradeUsableVerifiedCount < sourceCoverage.evidenceCount ? "LIMITED" : "EVIDENCE_COMPLETE";
  return Object.freeze({
    generatedAt,
    readiness,
    sourceCoverage,
    agentCoverage,
    marketSnapshot: Object.keys(market).length > 0 ? { lastPrice: market.lastPrice ?? null, changePercent: market.changePercent ?? null, turnover: market.turnover ?? null, marketTimestamp: market.marketTimestamp ?? null } : null,
    latestFinancials,
    catalysts,
    risks,
    conflicts,
    unresolvedAgents,
    limitations: unique(reports.flatMap((report) => [...report.warnings, ...report.uncertainty])),
    expectedReturn: null,
    tradeAuthorization: false,
    interpretation: "Evidence synthesis for research only; no calibrated return forecast or trade authorization."
  });
}

export { synthesizeAgentReports };
