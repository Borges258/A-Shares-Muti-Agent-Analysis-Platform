import test from "node:test";
import assert from "node:assert/strict";
import { PortfolioRiskError, assessPortfolioTrade } from "../risk/portfolio_risk.js";

const limits = {
  maxSingleNameWeight: 0.2,
  maxIndustryWeight: 0.4,
  maxPortfolioRisk: 0.1,
  minCashBuffer: 0.1,
  singleTradeRiskBudget: 0.005
};

test("portfolio risk reduces a candidate to fit concentration and cash limits", () => {
  const result = assessPortfolioTrade({
    accountNetValue: 100000,
    accountStateKnown: true,
    dataHealthy: true,
    riskState: "S0",
    cash: 30000,
    positions: [{ symbol: "600000", industry: "BANK", marketValue: 15000, risk: 1000 }],
    candidate: { symbol: "600000", industry: "BANK", notional: 15000, risk: 1000 },
    limits
  });
  assert.equal(result.status, "REDUCE");
  assert.ok(result.approvedNotional > 0);
  assert.ok(result.approvedNotional < 15000);
  assert.ok(result.projected.nameWeight <= limits.maxSingleNameWeight);
});

test("portfolio risk rejects new orders in restricted states or unknown data", () => {
  const input = { accountNetValue: 100000, cash: 50000, candidate: { symbol: "000001", industry: "BANK", notional: 1000, risk: 100 }, limits, accountStateKnown: true, dataHealthy: true, riskState: "S0" };
  assert.equal(assessPortfolioTrade({ ...input, riskState: "S2" }).status, "REJECT");
  assert.equal(assessPortfolioTrade({ ...input, accountStateKnown: false }).status, "REJECT");
  assert.throws(() => assessPortfolioTrade({ ...input, accountNetValue: 0 }), PortfolioRiskError);
  assert.equal(assessPortfolioTrade({ ...input, accountStateKnown: undefined, dataHealthy: undefined, riskState: undefined }).status, "REJECT");
  assert.equal(assessPortfolioTrade({ ...input, candidate: { ...input.candidate, risk: 0 } }).status, "REJECT");
  assert.equal(assessPortfolioTrade({ ...input, candidate: { ...input.candidate, industry: "UNKNOWN" } }).status, "REJECT");
});
