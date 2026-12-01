import test from "node:test";
import assert from "node:assert/strict";
import { QuantAnalysisError, analyzeBars, scoreOpportunity } from "../decision/quant_analysis.js";

function bars(count = 25) {
  return Array.from({ length: count }, (_, index) => ({
    timestamp: new Date(Date.UTC(2026, 0, index + 1)).toISOString(),
    open: 10 + index,
    high: 11 + index,
    low: 9 + index,
    close: 10.5 + index,
    volume: 1000,
    turnover: 100000
  }));
}

test("quant analysis returns timestamped descriptive metrics and rejects future data", () => {
  const result = analyzeBars(bars(), { lookback: 20, asOf: "2026-02-01T00:00:00Z" });
  assert.equal(result.status, "READY");
  assert.equal(result.asOf, bars().at(-1).timestamp);
  assert.ok(result.trendReturn > 0);
  assert.throws(() => analyzeBars(bars(), { asOf: "2026-01-10T00:00:00Z" }), QuantAnalysisError);
  assert.equal(analyzeBars(bars(4), { lookback: 10 }).status, "INSUFFICIENT_DATA");
});

test("opportunity score requires explicit normalized weights and never authorizes", () => {
  const names = ["expectedReturn", "lossRisk", "confidence", "tradingCost", "liquidity", "portfolioFit", "informationFreshness", "strategyHealth"];
  const dimensions = Object.fromEntries(names.map((name) => [name, 0.8]));
  const weights = Object.fromEntries(names.map((name) => [name, 1 / names.length]));
  const result = scoreOpportunity(dimensions, weights);
  assert.equal(result.authorized, false);
  assert.throws(() => scoreOpportunity(dimensions, {}), QuantAnalysisError);
});
