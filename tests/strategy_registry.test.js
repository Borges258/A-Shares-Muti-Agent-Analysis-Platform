import test from "node:test";
import assert from "node:assert/strict";
import { STRATEGY_STATES, StrategyError, StrategyRegistry, hashCoreRules } from "../research/strategy_registry.js";

test("strategy cannot enter live state before all validation stages and approval", () => {
  const registry = new StrategyRegistry(() => new Date("2026-01-01T00:00:00Z"));
  const strategy = registry.create({ name: "event-v1", direction: "EVENT", coreRules: { entry: "verified_event" } });
  registry.transition(strategy.strategyId, STRATEGY_STATES.BACKTEST, { actorRole: "RESEARCH", reason: "start backtest" });
  registry.recordValidation(strategy.strategyId, { backtest: true, outOfSample: true, stressTest: true, paperTrading: false });
  registry.transition(strategy.strategyId, STRATEGY_STATES.OUT_OF_SAMPLE, { actorRole: "RESEARCH", reason: "run OOS" });
  registry.transition(strategy.strategyId, STRATEGY_STATES.STRESS_TEST, { actorRole: "RESEARCH", reason: "run stress" });
  registry.transition(strategy.strategyId, STRATEGY_STATES.PAPER_TRADING, { actorRole: "RESEARCH", reason: "paper trade" });
  assert.throws(() => registry.transition(strategy.strategyId, STRATEGY_STATES.LIMITED_LIVE, { actorRole: "APPROVER", reason: "approve", approvalId: "a-1" }), StrategyError);
  registry.recordValidation(strategy.strategyId, { paperTrading: true });
  const live = registry.transition(strategy.strategyId, STRATEGY_STATES.PENDING_APPROVAL, { actorRole: "RESEARCH", reason: "request approval" });
  assert.equal(live.state, STRATEGY_STATES.PENDING_APPROVAL);
  const limited = registry.transition(strategy.strategyId, STRATEGY_STATES.LIMITED_LIVE, { actorRole: "RISK_APPROVER", reason: "limited approval", approvalId: "a-1" });
  assert.equal(limited.state, STRATEGY_STATES.LIMITED_LIVE);
});

test("core rule revisions create a new research version", () => {
  const registry = new StrategyRegistry();
  const original = registry.create({ name: "trend-v1", direction: "TREND", coreRules: { lookback: 20 } });
  const revision = registry.createRevision(original.strategyId, { coreRules: { lookback: 30 }, reason: "validated lookback change", actorRole: "RESEARCH" });
  assert.equal(revision.parentStrategyId, original.strategyId);
  assert.equal(revision.version, 1);
  assert.equal(revision.state, STRATEGY_STATES.RESEARCH);
  assert.notEqual(revision.coreRulesHash, original.coreRulesHash);
});

test("core rule fingerprint is stable across key order and captures nested changes", () => {
  assert.equal(hashCoreRules({ entry: { volume: 2, price: 1 } }), hashCoreRules({ entry: { price: 1, volume: 2 } }));
  assert.notEqual(hashCoreRules({ entry: { price: 1 } }), hashCoreRules({ entry: { price: 2 } }));
});
