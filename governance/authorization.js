const ROLES = Object.freeze({
  SYSTEM_OPERATOR: "SYSTEM_OPERATOR",
  STRATEGY_RESEARCH_AGENT: "STRATEGY_RESEARCH_AGENT",
  INVESTMENT_DECISION_AGENT: "INVESTMENT_DECISION_AGENT",
  INDEPENDENT_RISK: "INDEPENDENT_RISK",
  EXECUTION_MODULE: "EXECUTION_MODULE",
  STRATEGY_APPROVER: "STRATEGY_APPROVER",
  RISK_APPROVER: "RISK_APPROVER"
});

const LIVE_STRATEGY_STATES = new Set(["LIMITED_LIVE", "APPROVED_LIVE"]);
const ALLOWED_RISK_STATES_FOR_NEW_ORDERS = new Set(["S0", "S1"]);

class AuthorizationError extends Error {
  constructor(message) {
    super(message);
    this.name = "AuthorizationError";
  }
}

function requireText(value, field) {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new AuthorizationError(`${field} is required`);
  }
}

function assertApprovalSeparation({ requesterRole, approverRole, approvalId }) {
  requireText(requesterRole, "requesterRole");
  requireText(approverRole, "approverRole");
  requireText(approvalId, "approvalId");
  if (requesterRole === approverRole) {
    throw new AuthorizationError("Requester and approver must be separate roles");
  }
  if (![ROLES.STRATEGY_APPROVER, ROLES.RISK_APPROVER].includes(approverRole)) {
    throw new AuthorizationError("Approver role is not authorized for high-risk actions");
  }
}

function assertTradeAuthorization(instruction, now = new Date()) {
  if (!instruction || typeof instruction !== "object") {
    throw new AuthorizationError("Trade instruction is required");
  }
  requireText(instruction.authorizationId, "authorizationId");
  requireText(instruction.idempotencyKey, "idempotencyKey");
  if (instruction.authorizationStatus !== "AUTHORIZED") {
    throw new AuthorizationError("Trade instruction is not authorized");
  }
  if (!ALLOWED_RISK_STATES_FOR_NEW_ORDERS.has(instruction.riskState)) {
    throw new AuthorizationError(`Risk state ${instruction.riskState} blocks new orders`);
  }
  if (!LIVE_STRATEGY_STATES.has(instruction.strategyStatus)) {
    throw new AuthorizationError("Strategy is not authorized for live trading");
  }
  if (!instruction.riskDecision || !["PASS", "REDUCE"].includes(instruction.riskDecision.status)) {
    throw new AuthorizationError("Independent risk check did not pass");
  }
  if (!Number.isSafeInteger(instruction.riskDecision.approvedQuantity) || instruction.riskDecision.approvedQuantity <= 0) {
    throw new AuthorizationError("Approved quantity must be a positive safe integer");
  }
  if (!(now instanceof Date) || !Number.isFinite(now.valueOf())) throw new AuthorizationError("Authorization check requires a valid current time");
  const expiresAt = new Date(instruction.expiresAt);
  if (Number.isNaN(expiresAt.valueOf()) || expiresAt <= now) {
    throw new AuthorizationError("Trade authorization is expired");
  }
  return Object.freeze({
    authorizationId: instruction.authorizationId,
    idempotencyKey: instruction.idempotencyKey,
    approvedQuantity: instruction.riskDecision.approvedQuantity
  });
}

export { AuthorizationError, ROLES, assertApprovalSeparation, assertTradeAuthorization };
