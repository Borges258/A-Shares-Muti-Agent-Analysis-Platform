import test from "node:test";
import assert from "node:assert/strict";
import { HEALTH_STATES, assessStrategyHealth } from "../monitoring/strategy_health.js";

const thresholds = { minimumSampleSize: 30, maxDrawdown: 0.06, maxSlippageRatio: 0.01, minimumRiskAdjustedReturn: 0.1 };

test("strategy health distinguishes insufficient data, degradation, and hard breach", () => {
  assert.equal(assessStrategyHealth({ sampleSize: 10, drawdown: 0, slippageRatio: 0, riskAdjustedReturn: 1 }, thresholds).state, HEALTH_STATES.INSUFFICIENT_DATA);
  assert.equal(assessStrategyHealth({ sampleSize: 40, drawdown: 0.08, slippageRatio: 0, riskAdjustedReturn: 1 }, thresholds).state, HEALTH_STATES.DEGRADED);
  assert.equal(assessStrategyHealth({ sampleSize: 40, drawdown: 0, slippageRatio: 0, riskAdjustedReturn: 1, hardRiskBreach: true }, thresholds).state, HEALTH_STATES.HALT);
  assert.equal(assessStrategyHealth({ sampleSize: 40, drawdown: 0, slippageRatio: 0, riskAdjustedReturn: 1 }, thresholds).state, HEALTH_STATES.HEALTHY);
});
