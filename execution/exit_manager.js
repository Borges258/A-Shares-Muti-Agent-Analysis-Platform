import { createHash } from "node:crypto";

const EXIT_TRIGGERS = Object.freeze({ PRICE_STOP: "PRICE_STOP", LOGIC_STOP: "LOGIC_STOP", PORTFOLIO_RISK: "PORTFOLIO_RISK" });
const EXIT_STATES = Object.freeze({ READY: "READY", PARTIALLY_READY: "PARTIALLY_READY", BLOCKED: "BLOCKED", NO_POSITION: "NO_POSITION" });

class ExitManagerError extends Error {
  constructor(message) {
    super(message);
    this.name = "ExitManagerError";
  }
}

function stableFingerprint(value) {
  const canonicalize = (item) => Array.isArray(item)
    ? item.map(canonicalize)
    : item && typeof item === "object"
      ? Object.fromEntries(Object.keys(item).sort().map((key) => [key, canonicalize(item[key])]))
      : item;
  return createHash("sha256").update(JSON.stringify(canonicalize(value))).digest("hex");
}

function requireQuantity(value, field) {
  if (!Number.isInteger(value) || value < 0) throw new ExitManagerError(`${field} must be a non-negative integer`);
}

function evaluateExit(input, { clock = () => new Date() } = {}) {
  if (typeof input?.exitId !== "string" || input.exitId.length === 0) throw new ExitManagerError("exitId is required");
  if (!Object.values(EXIT_TRIGGERS).includes(input.trigger)) throw new ExitManagerError(`Unknown exit trigger: ${input.trigger}`);
  if (!/^\d{6}$/u.test(input?.position?.symbol ?? "")) throw new ExitManagerError("position symbol must be a six-digit A-share code");
  requireQuantity(input.position.quantity, "position.quantity");
  requireQuantity(input.position.sellableQuantity, "position.sellableQuantity");
  if (input.position.sellableQuantity > input.position.quantity) throw new ExitManagerError("sellableQuantity cannot exceed position quantity");
  if (typeof input.position.reconciled !== "boolean") throw new ExitManagerError("position.reconciled must be boolean");
  const requestedQuantity = input.requestedQuantity ?? input.position.quantity;
  requireQuantity(requestedQuantity, "requestedQuantity");
  if (requestedQuantity > input.position.quantity) throw new ExitManagerError("requestedQuantity cannot exceed position quantity");
  const market = input.market ?? {};
  for (const field of ["suspended", "limitDownLocked", "liquidityAvailable"]) {
    if (typeof market[field] !== "boolean") throw new ExitManagerError(`market.${field} must be boolean`);
  }
  const reasons = [];
  const actions = new Set();
  if (!input.position.reconciled) {
    reasons.push("position_not_reconciled");
    actions.add("RECONCILE_POSITION");
  }
  if (market.suspended) reasons.push("market_suspended");
  if (market.limitDownLocked) reasons.push("limit_down_locked");
  if (!market.liquidityAvailable) reasons.push("insufficient_liquidity");
  const sellableQuantity = Math.min(requestedQuantity, input.position.sellableQuantity);
  if (sellableQuantity < requestedQuantity) reasons.push("t_plus_one_or_settlement_restriction");
  if (reasons.some((reason) => reason !== "t_plus_one_or_settlement_restriction")) {
    actions.add("RETAIN_EXIT_INTENT");
    actions.add("ESCALATE_RISK_EVENT");
    return Object.freeze({ exitId: input.exitId, trigger: input.trigger, symbol: input.position.symbol, state: EXIT_STATES.BLOCKED, requestedQuantity, approvedQuantity: 0, remainingQuantity: requestedQuantity, canAgentCancel: input.trigger !== EXIT_TRIGGERS.PRICE_STOP, reasons, actions: [...actions], evaluatedAt: clock().toISOString() });
  }
  if (input.position.quantity === 0 || requestedQuantity === 0) {
    return Object.freeze({ exitId: input.exitId, trigger: input.trigger, symbol: input.position.symbol, state: EXIT_STATES.NO_POSITION, requestedQuantity, approvedQuantity: 0, remainingQuantity: 0, canAgentCancel: input.trigger !== EXIT_TRIGGERS.PRICE_STOP, reasons: ["no_position_to_exit"], actions: ["CLOSE_EXIT_INTENT"], evaluatedAt: clock().toISOString() });
  }
  if (sellableQuantity === 0) {
    actions.add("RETAIN_EXIT_INTENT");
    actions.add("ESCALATE_RISK_EVENT");
    return Object.freeze({ exitId: input.exitId, trigger: input.trigger, symbol: input.position.symbol, state: EXIT_STATES.BLOCKED, requestedQuantity, approvedQuantity: 0, remainingQuantity: requestedQuantity, canAgentCancel: input.trigger !== EXIT_TRIGGERS.PRICE_STOP, reasons, actions: [...actions], evaluatedAt: clock().toISOString() });
  }
  actions.add("SUBMIT_APPROVED_SELL_QUANTITY");
  if (sellableQuantity < requestedQuantity) {
    actions.add("RETAIN_REMAINING_EXIT_INTENT");
    actions.add("ESCALATE_RISK_EVENT");
  }
  return Object.freeze({ exitId: input.exitId, trigger: input.trigger, symbol: input.position.symbol, state: sellableQuantity < requestedQuantity ? EXIT_STATES.PARTIALLY_READY : EXIT_STATES.READY, requestedQuantity, approvedQuantity: sellableQuantity, remainingQuantity: requestedQuantity - sellableQuantity, canAgentCancel: input.trigger !== EXIT_TRIGGERS.PRICE_STOP, reasons: reasons.length > 0 ? reasons : ["exit_conditions_satisfied"], actions: [...actions], evaluatedAt: clock().toISOString() });
}

class ExitManager {
  constructor({ auditLog, store = null, clock = () => new Date() } = {}) {
    if (!auditLog || typeof auditLog.append !== "function") throw new ExitManagerError("auditLog is required");
    this.auditLog = auditLog;
    this.store = store;
    this.clock = clock;
    const saved = store?.read() ?? [];
    if (!Array.isArray(saved)) throw new ExitManagerError("Persisted exit plans must be an array");
    this.plans = new Map(saved.map((entry) => [entry.exitId, entry]));
  }

  plan(input) {
    const fingerprint = stableFingerprint(input);
    const existing = this.plans.get(input?.exitId);
    if (existing) {
      if (existing.inputFingerprint !== fingerprint) throw new ExitManagerError("exitId reused with different exit inputs");
      return structuredClone(existing);
    }
    const evaluation = evaluateExit(input, { clock: this.clock });
    const plan = Object.freeze({ ...evaluation, inputFingerprint: fingerprint });
    const plans = [...this.plans.values(), plan];
    this.store?.write(plans);
    this.plans.set(plan.exitId, plan);
    this.auditLog.append({ eventType: "EXIT_PLAN_EVALUATED", actorRole: "EXECUTION_RISK_CONTROL", entityType: "EXIT_PLAN", entityId: plan.exitId, payload: plan });
    return structuredClone(plan);
  }

  get(exitId) {
    const plan = this.plans.get(exitId);
    return plan ? structuredClone(plan) : null;
  }
}

export { EXIT_STATES, EXIT_TRIGGERS, ExitManager, ExitManagerError, evaluateExit };
