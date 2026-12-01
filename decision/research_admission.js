import { GATES } from "./admission.js";

// Readiness diagnostics are not authorization. Missing inputs stay explicit.
function researchAdmission(analysis) {
  const byId = Object.fromEntries(analysis.reports.map((report) => [report.agentId, report]));
  const fact = byId.FACT_VERIFICATION_AGENT;
  const quant = byId.QUANT_ANALYSIS_AGENT;
  const market = byId.MARKET_ANALYSIS_AGENT;
  const checks = [
    { gate: GATES[0], status: fact?.status === "READY" ? "PASS" : "PENDING", reason: fact?.status === "READY" ? "recorded_evidence_usable" : "evidence_missing_unverified_expired_conflicting_or_not_independent" },
    { gate: GATES[1], status: "PENDING", reason: quant?.facts?.calibrated === true && quant?.facts?.admissionReady === true ? "quantification_requires_independent_review" : "return_risk_cost_and_exit_calibration_missing" },
    { gate: GATES[2], status: "PENDING", reason: "approved_strategy_and_market_regime_match_required" },
    { gate: GATES[3], status: "PENDING", reason: "independent_account_positions_and_approved_limits_required" },
    { gate: GATES[4], status: "PENDING", reason: market?.status === "READY" ? "session_suspension_price_limit_and_live_account_checks_required" : "market_data_stale_missing_or_invalid" },
    { gate: GATES[5], status: "REJECT", reason: "research_run_has_no_trade_authorization" },
    { gate: GATES[6], status: "PENDING", reason: "authorized_instruction_and_reconciled_execution_state_required" }
  ];
  return { version: "1.0.0", status: "RESEARCH_ONLY", checks, firstBlockingGate: checks.find((check) => check.status !== "PASS").gate,
    authorized: false, tradeAuthorization: false };
}

export { researchAdmission };
