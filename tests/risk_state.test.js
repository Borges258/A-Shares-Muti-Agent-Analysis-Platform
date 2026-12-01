import test from "node:test";
import assert from "node:assert/strict";
import { RISK_STATES, RiskStateError, RiskStateMachine, deriveRiskState } from "../risk/risk_state.js";

const thresholds = { warning: 0.05, restriction: 0.06 };
const known = { riskEngineHealthy: true, accountStateKnown: true, orderStateKnown: true, criticalDataHealthy: true, dataHealthy: true };

test("risk derivation uses the safest state for account and order uncertainty", () => {
  assert.deepEqual(deriveRiskState({ ...known, drawdown: 0, accountStateKnown: false }, thresholds), {
    state: RISK_STATES.HALTED,
    reasons: ["account_state_unknown"]
  });
  assert.deepEqual(deriveRiskState({ ...known, drawdown: 0.055, dataHealthy: false }, thresholds), {
    state: RISK_STATES.WARNING,
    reasons: ["data_unhealthy", "drawdown_warning_threshold"]
  });
  assert.equal(deriveRiskState({ ...known, drawdown: 0.08 }, thresholds).state, RISK_STATES.RESTRICTED);
  assert.equal(deriveRiskState({}, thresholds).state, RISK_STATES.HALTED);
  assert.equal(deriveRiskState({ drawdown: 0 }, thresholds).state, RISK_STATES.HALTED);
});

test("risk state recovery requires an independent approval", () => {
  let tick = 0;
  const clock = () => new Date(`2026-01-01T00:00:0${tick++}Z`);
  const machine = new RiskStateMachine(RISK_STATES.NORMAL, clock);
  machine.transition(RISK_STATES.RESTRICTED, { reason: "drawdown", actorRole: "INDEPENDENT_RISK" });
  assert.throws(
    () => machine.transition(RISK_STATES.WARNING, { reason: "temporary improvement", actorRole: "SYSTEM_OPERATOR" }),
    RiskStateError
  );
  const event = machine.transition(RISK_STATES.WARNING, {
    reason: "independent review completed",
    actorRole: "RISK_APPROVER",
    approvalId: "approval-001"
  });
  assert.equal(event.to, RISK_STATES.WARNING);
  assert.equal(machine.history().length, 2);
});
