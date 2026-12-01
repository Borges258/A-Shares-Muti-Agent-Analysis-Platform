import test from "node:test";
import assert from "node:assert/strict";
import { FundamentalAnalysisAgent } from "../agents/fundamental_agent.js";
import { VERIFICATION_SCOPE } from "../data/evidence.js";

function report({ evidenceId, reportDate, status, scope }) {
  return { evidenceId, symbol: "600000", sourceType: "FINANCIAL_REPORT", status, verification: scope ? { verificationScope: scope } : null, publishedAt: reportDate, metadata: { reportDate, noticeDate: reportDate, reportType: "三季报", operatingRevenue: 100, netProfit: 20, revenueGrowth: 1, netProfitGrowth: 2, roe: 3, debtRatio: 40, operatingCashFlow: 10 } };
}

test("latest numerically reconciled report is ready while historical gaps remain warnings", () => {
  const agent = new FundamentalAnalysisAgent({ clock: () => new Date("2026-11-12T00:00:00Z") });
  const result = agent.analyze({ symbol: "600000", evidence: [
    report({ evidenceId: "old", reportDate: "2025-09-30T00:00:00Z", status: "PENDING" }),
    report({ evidenceId: "latest", reportDate: "2026-09-30T00:00:00Z", status: "VERIFIED", scope: VERIFICATION_SCOPE.FINANCIAL_NUMERIC_FIELDS })
  ] });
  assert.equal(result.status, "READY");
  assert.ok(result.warnings.includes("1_historical_financial_reports_pending_verification"));
  assert.ok(!result.warnings.includes("latest_financial_report_pending_verification"));
});

test("latest listing-only financial report remains limited", () => {
  const agent = new FundamentalAnalysisAgent();
  const result = agent.analyze({ symbol: "600000", evidence: [report({ evidenceId: "latest", reportDate: "2026-09-30T00:00:00Z", status: "VERIFIED", scope: VERIFICATION_SCOPE.FINANCIAL_REPORT_EXISTENCE })] });
  assert.equal(result.status, "LIMITED_VERIFICATION");
  assert.ok(result.warnings.includes("latest_financial_report_without_pdf_numeric_reconciliation"));
});
