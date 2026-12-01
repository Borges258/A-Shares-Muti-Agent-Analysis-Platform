import test from "node:test";
import assert from "node:assert/strict";
import { FinancialAnalysisError, analyzeFinancialSeries } from "../decision/financial_analysis.js";

test("financial analysis summarizes latest report facts and warnings", () => {
  const result = analyzeFinancialSeries([
    { symbol: "600000", reportDate: "2025-12-31", operatingRevenue: 100, netProfit: 20, operatingCashFlow: 8, revenueGrowth: 5, netProfitGrowth: 10, evidenceId: "e1" },
    { symbol: "600000", reportDate: "2026-06-30", operatingRevenue: 120, netProfit: 18, operatingCashFlow: -2, revenueGrowth: 20, netProfitGrowth: -10, evidenceId: "e2" }
  ]);
  assert.equal(result.status, "READY");
  assert.equal(result.latest.netProfit, 18);
  assert.ok(result.warnings.includes("latest_operating_cash_flow_negative"));
  assert.ok(result.warnings.includes("latest_net_profit_growth_negative"));
  assert.deepEqual(result.evidenceIds, ["e1", "e2"]);
});

test("financial analysis refuses an empty or unparseable report set", () => {
  assert.throws(() => analyzeFinancialSeries([]), FinancialAnalysisError);
  assert.throws(() => analyzeFinancialSeries([{ reportDate: "not-a-date" }]), FinancialAnalysisError);
});
