const GATES = Object.freeze([
  "FACT_VERIFICATION",
  "QUANTIFICATION",
  "STRATEGY_MATCH",
  "PORTFOLIO_RISK",
  "REAL_TIME_CONDITIONS",
  "AUTHORIZATION",
  "EXECUTION_CHECK"
]);

class AdmissionError extends Error {
  constructor(message) {
    super(message);
    this.name = "AdmissionError";
  }
}

function normalizeGateResult(result) {
  if (!result || !["PASS", "REJECT", "PENDING"].includes(result.status)) {
    throw new AdmissionError("Each gate must return PASS, REJECT, or PENDING");
  }
  if (typeof result.reason !== "string" || result.reason.trim().length === 0) {
    throw new AdmissionError("Each gate must include a reason");
  }
  return Object.freeze({ status: result.status, reason: result.reason.trim(), details: result.details ?? null });
}

class AdmissionPipeline {
  #clock;

  constructor({ clock = () => new Date(), gateEvaluators = {} } = {}) {
    this.#clock = clock;
    this.gateEvaluators = { ...gateEvaluators };
  }

  evaluate(context) {
    const results = [];
    for (const gate of GATES) {
      const evaluator = this.gateEvaluators[gate];
      if (typeof evaluator !== "function") {
        throw new AdmissionError(`Missing evaluator for gate: ${gate}`);
      }
      let result;
      try {
        result = normalizeGateResult(evaluator(context, results));
      } catch (error) {
        result = Object.freeze({ status: "REJECT", reason: `gate_error:${error.message}`, details: null });
      }
      const event = Object.freeze({
        gate,
        ...result,
        evaluatedAt: this.#clock().toISOString()
      });
      results.push(event);
      if (event.status !== "PASS") {
        return Object.freeze({ status: event.status, authorized: false, failedGate: gate, gates: results });
      }
    }
    return Object.freeze({ status: "PASS", authorized: true, failedGate: null, gates: results });
  }
}

function buildDefaultAdmissionEvaluators({ evidenceUsable, quantificationPassed, strategyApproved, portfolioRiskPassed, realTimeConditionsPassed, authorizationValid, executionReady }) {
  for (const [name, value] of Object.entries({ evidenceUsable, quantificationPassed, strategyApproved, portfolioRiskPassed, realTimeConditionsPassed, authorizationValid, executionReady })) {
    if (typeof value !== "boolean") throw new AdmissionError(`${name} must be boolean`);
  }
  return {
    FACT_VERIFICATION: () => evidenceUsable ? { status: "PASS", reason: "all required evidence is usable" } : { status: "PENDING", reason: "required evidence is not verified or is expired" },
    QUANTIFICATION: () => quantificationPassed ? { status: "PASS", reason: "quantification completed" } : { status: "REJECT", reason: "quantification did not meet requirements" },
    STRATEGY_MATCH: () => strategyApproved ? { status: "PASS", reason: "approved live strategy matched" } : { status: "REJECT", reason: "no approved live strategy matched" },
    PORTFOLIO_RISK: () => portfolioRiskPassed ? { status: "PASS", reason: "portfolio risk passed" } : { status: "REJECT", reason: "portfolio risk denied" },
    REAL_TIME_CONDITIONS: () => realTimeConditionsPassed ? { status: "PASS", reason: "real-time conditions passed" } : { status: "PENDING", reason: "real-time conditions are unavailable or stale" },
    AUTHORIZATION: () => authorizationValid ? { status: "PASS", reason: "authorization is valid" } : { status: "REJECT", reason: "authorization is absent or expired" },
    EXECUTION_CHECK: () => executionReady ? { status: "PASS", reason: "execution preconditions passed" } : { status: "REJECT", reason: "execution preconditions failed" }
  };
}

export { AdmissionError, AdmissionPipeline, GATES, buildDefaultAdmissionEvaluators };
