import test from "node:test";
import assert from "node:assert/strict";
import { MultiAgentCoordinator } from "../agents/coordinator.js";
import { VERIFICATION_SCOPE } from "../data/evidence.js";

const clock = () => new Date("2026-01-02T00:00:00Z");

test("multi-agent coordinator keeps pending real-world evidence in observe state", () => {
  const evidence = [
    { evidenceId: "f1", symbol: "600000", sourceType: "FINANCIAL_REPORT", status: "PENDING", publishedAt: "2026-01-01T00:00:00Z", metadata: { reportDate: "2025-12-31", noticeDate: "2026-01-01", operatingRevenue: 100, netProfit: 20, revenueGrowth: 5, netProfitGrowth: 6, operatingCashFlow: 10 } },
    { evidenceId: "a1", symbol: "600000", sourceType: "AGGREGATED_DISCLOSURE", status: "PENDING", publishedAt: "2026-01-01T00:00:00Z", content: "浦发银行回购公告", metadata: { title: "回购公告" } },
    { evidenceId: "n1", symbol: "600000", sourceType: "PUBLIC_FINANCE_NEWS", status: "PENDING", publishedAt: "2026-01-01T12:00:00Z", content: "浦发银行增长消息", metadata: { title: "增长消息", linkedSymbols: [{ symbol: "600000" }] } }
  ];
  const snapshot = { asOf: "2026-01-01T23:00:00Z", rows: [{ symbol: "600000", name: "浦发银行", market: "SH", lastPrice: 10, changePercent: 1, turnover: 1000, volume: 100, marketTimestamp: "2026-01-01T23:00:00Z" }] };
  const result = new MultiAgentCoordinator({ clock }).analyzeSymbol({ symbol: "600000", snapshot, evidence });
  assert.equal(result.status, "OBSERVE");
  assert.equal(result.tradeAuthorization, false);
  assert.ok(result.blockers.some((blocker) => blocker.includes("PENDING_VERIFICATION")));
  assert.equal(result.reports.length, 7);
  assert.equal(result.coordinatorVersion, "1.3.0");
  assert.ok(result.collaboration.rounds.length >= 2);
  assert.ok(result.reports.some((report) => report.agentId === "FACT_VERIFICATION_AGENT" && report.status === "PENDING_VERIFICATION"));
  assert.ok(result.reports.some((report) => report.agentId === "QUANT_ANALYSIS_AGENT" && report.status === "INSUFFICIENT_DATA"));
  assert.ok(result.reports.some((report) => report.agentId === "STRATEGY_ASSESSMENT_AGENT" && report.status === "NO_DATA"));
  assert.equal(result.synthesis.readiness, "LIMITED");
  assert.equal(result.synthesis.sourceCoverage.evidenceCount, 3);
  assert.equal(result.synthesis.sourceCoverage.tradeUsableVerifiedCount, 0);
  assert.equal(result.synthesis.tradeAuthorization, false);
  assert.equal(result.synthesis.expectedReturn, null);
});

test("multi-agent coordinator blocks listing-only and report-existence verification", () => {
  const evidence = [
    { evidenceId: "f1", symbol: "600000", sourceType: "FINANCIAL_REPORT", status: "VERIFIED", verification: { verificationScope: VERIFICATION_SCOPE.FINANCIAL_REPORT_EXISTENCE }, publishedAt: "2026-01-01T00:00:00Z", metadata: { reportDate: "2025-12-31", noticeDate: "2026-01-01", operatingRevenue: 100, netProfit: 20, revenueGrowth: 5, netProfitGrowth: 6, operatingCashFlow: 10 } },
    { evidenceId: "a1", symbol: "600000", sourceType: "AGGREGATED_DISCLOSURE", status: "VERIFIED", verification: { verificationScope: VERIFICATION_SCOPE.DISCLOSURE_LISTING_MATCH }, publishedAt: "2026-01-01T00:00:00Z", content: "浦发银行回购公告", metadata: { title: "回购公告" } }
  ];
  const snapshot = { asOf: "2026-01-01T23:00:00Z", rows: [{ symbol: "600000", name: "浦发银行", market: "SH", lastPrice: 10, changePercent: 1, turnover: 1000, volume: 100, marketTimestamp: "2026-01-01T23:00:00Z" }] };
  const result = new MultiAgentCoordinator({ clock }).analyzeSymbol({ symbol: "600000", snapshot, evidence });
  assert.equal(result.status, "OBSERVE");
  assert.ok(result.blockers.includes("FUNDAMENTAL_ANALYSIS_AGENT:LIMITED_VERIFICATION"));
  assert.ok(result.blockers.includes("DISCLOSURE_ANALYSIS_AGENT:LIMITED_VERIFICATION"));
  assert.equal(result.tradeAuthorization, false);
});

test("multi-agent synthesis exposes financial divergence and mixed event evidence without predicting returns", () => {
  const evidence = [
    { evidenceId: "f1", sourceId: "finance-source", symbol: "600000", sourceType: "FINANCIAL_REPORT", status: "PENDING", publishedAt: "2026-01-01T00:00:00Z", metadata: { reportDate: "2025-12-31", noticeDate: "2026-01-01", operatingRevenue: 100, netProfit: 20, revenueGrowth: 8, netProfitGrowth: -5, operatingCashFlow: 10 } },
    { evidenceId: "a1", sourceId: "disclosure-source", symbol: "600000", sourceType: "AGGREGATED_DISCLOSURE", status: "PENDING", publishedAt: "2026-01-01T00:00:00Z", content: "浦发银行回购及风险提示公告", metadata: { title: "回购及风险提示公告" } },
    { evidenceId: "n1", sourceId: "news-source", symbol: "600000", sourceType: "PUBLIC_FINANCE_NEWS", status: "PENDING", publishedAt: "2026-01-01T12:00:00Z", content: "浦发银行增长但面临调查风险", metadata: { title: "浦发银行增长但面临调查风险", linkedSymbols: [{ symbol: "600000" }] } }
  ];
  const snapshot = { asOf: "2026-01-01T23:00:00Z", rows: [{ symbol: "600000", name: "浦发银行", market: "SH", lastPrice: 10, changePercent: 1, turnover: 1000, volume: 100, marketTimestamp: "2026-01-01T23:00:00Z" }] };
  const result = new MultiAgentCoordinator({ clock }).analyzeSymbol({ symbol: "600000", snapshot, evidence });
  assert.ok(result.synthesis.conflicts.includes("revenue_growth_and_profit_decline_diverge"));
  assert.ok(result.synthesis.conflicts.includes("positive_and_negative_event_signals_coexist"));
  assert.ok(result.synthesis.catalysts.length > 0);
  assert.ok(result.synthesis.risks.length > 0);
  assert.equal(result.synthesis.expectedReturn, null);
});
