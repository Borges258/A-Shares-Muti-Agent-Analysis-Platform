import test from "node:test";
import assert from "node:assert/strict";
import { BacktestError, runNextBarBacktest } from "../research/backtest.js";

const bars = Array.from({ length: 8 }, (_, index) => ({
  timestamp: new Date(Date.UTC(2026, 0, index + 1)).toISOString(),
  open: 10 + index,
  close: 10.5 + index
}));
const costs = { commissionRate: 0.0003, taxRate: 0.0005, slippageRate: 0.001 };

test("backtest executes signals on next bar and exits no earlier than T+1", () => {
  let maxHistoryLength = 0;
  const result = runNextBarBacktest({
    bars,
    holdingPeriod: 2,
    costs,
    signalGenerator: (history) => {
      maxHistoryLength = Math.max(maxHistoryLength, history.length);
      return history.length === 2 ? { action: "BUY", reason: "test signal" } : null;
    }
  });
  assert.equal(result.tradeCount, 1);
  assert.equal(result.trades[0].signalIndex, 1);
  assert.equal(result.trades[0].entryIndex, 2);
  assert.equal(result.trades[0].exitIndex, 3);
  assert.equal(maxHistoryLength, 6);
  assert.equal(result.status, "HISTORICAL_RESEARCH_ONLY");
});

test("backtest requires explicit costs and a holding period compatible with T+1", () => {
  assert.throws(() => runNextBarBacktest({ bars, holdingPeriod: 1, costs, signalGenerator: () => null }), BacktestError);
  assert.throws(() => runNextBarBacktest({ bars, holdingPeriod: 2, signalGenerator: () => null }), BacktestError);
});
