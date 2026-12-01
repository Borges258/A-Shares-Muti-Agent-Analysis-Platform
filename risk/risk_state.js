const RISK_STATES = Object.freeze({
  NORMAL: "S0",
  WARNING: "S1",
  RESTRICTED: "S2",
  HALTED: "S3"
});

const RISK_STATE_ORDER = Object.freeze({ S0: 0, S1: 1, S2: 2, S3: 3 });

class RiskStateError extends Error {
  constructor(message) {
    super(message);
    this.name = "RiskStateError";
  }
}

function assertRiskState(state) {
  if (!Object.hasOwn(RISK_STATE_ORDER, state)) {
    throw new RiskStateError(`Unknown risk state: ${state}`);
  }
}

function validateThresholds(thresholds) {
  if (!thresholds || !Number.isFinite(thresholds.warning) || !Number.isFinite(thresholds.restriction)) {
    throw new RiskStateError("Risk thresholds must include finite warning and restriction values");
  }
  if (thresholds.warning < 0 || thresholds.restriction <= thresholds.warning || thresholds.restriction > 1) {
    throw new RiskStateError("Risk thresholds must satisfy 0 <= warning < restriction <= 1");
  }
}

function validateDrawdown(drawdown) {
  if (!Number.isFinite(drawdown) || drawdown < 0 || drawdown > 1) {
    throw new RiskStateError("Drawdown must be a finite ratio between 0 and 1");
  }
}

/**
 * Derives the safest account state from observable facts.
 * Thresholds are required inputs so candidate values cannot silently become production policy.
 */
function deriveRiskState(snapshot, thresholds) {
  validateThresholds(thresholds);
  if (!Number.isFinite(snapshot?.drawdown)) return { state: RISK_STATES.HALTED, reasons: ["account_drawdown_unknown"] };
  validateDrawdown(snapshot.drawdown);

  const reasons = [];
  if (snapshot?.riskEngineHealthy !== true) {
    reasons.push("risk_engine_unhealthy");
    return { state: RISK_STATES.HALTED, reasons };
  }
  if (snapshot?.accountStateKnown !== true) {
    reasons.push("account_state_unknown");
  }
  if (snapshot?.orderStateKnown !== true) {
    reasons.push("order_state_unknown");
  }
  if (snapshot?.criticalDataHealthy !== true) {
    reasons.push("critical_data_unhealthy");
  }
  if (reasons.length > 0) {
    return { state: RISK_STATES.HALTED, reasons };
  }
  if (snapshot?.dataHealthy !== true) {
    reasons.push("data_unhealthy");
  }
  if ((snapshot?.drawdown ?? 0) >= thresholds.restriction) {
    reasons.push("drawdown_restriction_threshold");
    return { state: RISK_STATES.RESTRICTED, reasons };
  }
  if ((snapshot?.drawdown ?? 0) >= thresholds.warning) {
    reasons.push("drawdown_warning_threshold");
    return { state: RISK_STATES.WARNING, reasons };
  }
  if (reasons.length > 0) {
    return { state: RISK_STATES.WARNING, reasons };
  }
  return { state: RISK_STATES.NORMAL, reasons: ["no_restriction_triggered"] };
}

class RiskStateMachine {
  #state;
  #history;

  constructor(initialState = RISK_STATES.NORMAL, clock = () => new Date()) {
    assertRiskState(initialState);
    this.#state = initialState;
    this.#history = [];
    this.clock = clock;
  }

  get state() {
    return this.#state;
  }

  history() {
    return this.#history.map((entry) => ({ ...entry }));
  }

  transition(nextState, { reason, actorRole, approvalId = null } = {}) {
    assertRiskState(nextState);
    if (typeof reason !== "string" || reason.trim().length === 0) {
      throw new RiskStateError("A risk state transition requires a reason");
    }
    if (typeof actorRole !== "string" || actorRole.trim().length === 0) {
      throw new RiskStateError("A risk state transition requires an actor role");
    }

    const currentOrder = RISK_STATE_ORDER[this.#state];
    const nextOrder = RISK_STATE_ORDER[nextState];
    if (nextOrder < currentOrder && !approvalId) {
      throw new RiskStateError("Risk state recovery requires an independent approval ID");
    }
    if (nextOrder < currentOrder && (actorRole !== "RISK_APPROVER" || currentOrder - nextOrder !== 1)) throw new RiskStateError("Recovery requires independent risk approval and one-step recovery");
    if (nextState === this.#state) {
      return this.#history.at(-1) ?? null;
    }

    const event = Object.freeze({
      from: this.#state,
      to: nextState,
      reason: reason.trim(),
      actorRole,
      approvalId,
      timestamp: this.clock().toISOString()
    });
    this.#state = nextState;
    this.#history.push(event);
    return event;
  }
}

export {
  RISK_STATES,
  RiskStateError,
  RiskStateMachine,
  deriveRiskState,
  validateThresholds
};
