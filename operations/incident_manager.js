import { assertApprovalSeparation, ROLES } from "../governance/authorization.js";
import { RISK_STATES } from "../risk/risk_state.js";

const INCIDENT_SEVERITIES = Object.freeze({ INFO: "INFO", GENERAL: "GENERAL", SEVERE: "SEVERE", HALT: "HALT" });
const INCIDENT_STATES = Object.freeze({ OPEN: "OPEN", HALTED: "HALTED", RECOVERING: "RECOVERING", CLOSED: "CLOSED" });
const RECOVERY_SEQUENCE = Object.freeze([RISK_STATES.HALTED, RISK_STATES.RESTRICTED, RISK_STATES.WARNING, RISK_STATES.NORMAL]);

class IncidentManagerError extends Error {
  constructor(message) {
    super(message);
    this.name = "IncidentManagerError";
  }
}

function requireText(value, field) {
  if (typeof value !== "string" || value.trim().length === 0) throw new IncidentManagerError(`${field} is required`);
}

function deriveIncidentActions({ severity, sourceVerified, hardRiskBreach = false }) {
  if (!Object.values(INCIDENT_SEVERITIES).includes(severity)) throw new IncidentManagerError(`Unknown incident severity: ${severity}`);
  if (typeof sourceVerified !== "boolean") throw new IncidentManagerError("sourceVerified must be boolean");
  const actions = new Set();
  if (!sourceVerified) actions.add("VERIFY_ORIGINAL_SOURCE");
  if (severity === INCIDENT_SEVERITIES.INFO) actions.add("OBSERVE");
  if (severity === INCIDENT_SEVERITIES.GENERAL) {
    actions.add("REVIEW_AFFECTED_SCOPE");
    actions.add("RESTRICT_AFFECTED_NEW_ORDERS");
  }
  if (severity === INCIDENT_SEVERITIES.SEVERE) {
    actions.add("STOP_AFFECTED_NEW_ORDERS");
    actions.add("RECALCULATE_PORTFOLIO_RISK");
    actions.add("ASSIGN_INCIDENT_OWNER");
  }
  if (severity === INCIDENT_SEVERITIES.HALT || hardRiskBreach) {
    actions.add("GLOBAL_STOP_NEW_ORDERS");
    actions.add("MANAGE_EXISTING_POSITIONS_BY_APPROVED_SAFETY_RULES");
    actions.add("REQUIRE_INDEPENDENT_REVIEW");
  }
  return Object.freeze({
    riskState: severity === INCIDENT_SEVERITIES.HALT || hardRiskBreach ? RISK_STATES.HALTED : severity === INCIDENT_SEVERITIES.SEVERE ? RISK_STATES.RESTRICTED : severity === INCIDENT_SEVERITIES.GENERAL ? RISK_STATES.WARNING : RISK_STATES.NORMAL,
    actions: [...actions],
    aggressiveTradingAllowed: sourceVerified && severity === INCIDENT_SEVERITIES.INFO && !hardRiskBreach
  });
}

class IncidentManager {
  constructor({ auditLog, store = null, clock = () => new Date() } = {}) {
    if (!auditLog || typeof auditLog.append !== "function") throw new IncidentManagerError("auditLog is required");
    this.auditLog = auditLog;
    this.store = store;
    this.clock = clock;
    const saved = store?.read() ?? [];
    if (!Array.isArray(saved)) throw new IncidentManagerError("Persisted incidents must be an array");
    this.incidents = new Map(saved.map((incident) => [incident.incidentId, Object.freeze(incident)]));
  }

  open(input) {
    requireText(input?.incidentId, "incidentId");
    requireText(input?.summary, "summary");
    requireText(input?.ownerRole, "ownerRole");
    if (this.incidents.has(input.incidentId)) return structuredClone(this.incidents.get(input.incidentId));
    const response = deriveIncidentActions(input);
    const incident = Object.freeze({
      incidentId: input.incidentId,
      summary: input.summary.trim(),
      severity: input.severity,
      sourceVerified: input.sourceVerified,
      hardRiskBreach: Boolean(input.hardRiskBreach),
      affectedScope: structuredClone(input.affectedScope ?? {}),
      ownerRole: input.ownerRole,
      state: response.riskState === RISK_STATES.HALTED ? INCIDENT_STATES.HALTED : INCIDENT_STATES.OPEN,
      riskState: response.riskState,
      actions: response.actions,
      aggressiveTradingAllowed: response.aggressiveTradingAllowed,
      recoveryHistory: [],
      openedAt: this.clock().toISOString(),
      updatedAt: this.clock().toISOString()
    });
    this.#save(incident);
    this.auditLog.append({ eventType: incident.state === INCIDENT_STATES.HALTED ? "EMERGENCY_HALT_TRIGGERED" : "INCIDENT_OPENED", actorRole: input.ownerRole, entityType: "INCIDENT", entityId: incident.incidentId, payload: incident });
    return structuredClone(incident);
  }

  recover(incidentId, { targetRiskState, requesterRole, approverRole, approvalId, independentReviewCompleted, reason }) {
    const current = this.incidents.get(incidentId);
    if (!current) throw new IncidentManagerError("Unknown incident");
    requireText(reason, "reason");
    if (independentReviewCompleted !== true) throw new IncidentManagerError("Recovery requires completed independent review");
    if (requesterRole !== ROLES.SYSTEM_OPERATOR) throw new IncidentManagerError("Only the system operator may request incident recovery");
    if (approverRole !== ROLES.RISK_APPROVER) throw new IncidentManagerError("Incident recovery requires a risk approver");
    assertApprovalSeparation({ requesterRole, approverRole, approvalId });
    const currentIndex = RECOVERY_SEQUENCE.indexOf(current.riskState);
    if (currentIndex < 0 || RECOVERY_SEQUENCE[currentIndex + 1] !== targetRiskState) throw new IncidentManagerError("Recovery must proceed one risk state at a time");
    const event = Object.freeze({ from: current.riskState, to: targetRiskState, reason: reason.trim(), requesterRole, approverRole, approvalId, timestamp: this.clock().toISOString() });
    const closed = targetRiskState === RISK_STATES.NORMAL;
    const updated = Object.freeze({ ...current, state: closed ? INCIDENT_STATES.CLOSED : INCIDENT_STATES.RECOVERING, riskState: targetRiskState, actions: closed ? ["RESUME_ONLY_WITHIN_EXISTING_AUTHORIZATION"] : ["KEEP_REDUCED_RISK_BUDGET", "CONTINUE_MONITORING"], recoveryHistory: [...current.recoveryHistory, event], updatedAt: event.timestamp });
    this.#save(updated);
    this.auditLog.append({ eventType: closed ? "INCIDENT_CLOSED" : "INCIDENT_RECOVERY_STAGE_APPROVED", actorRole: approverRole, entityType: "INCIDENT", entityId: incidentId, payload: event });
    return structuredClone(updated);
  }

  get(incidentId) {
    const incident = this.incidents.get(incidentId);
    return incident ? structuredClone(incident) : null;
  }

  list({ state } = {}) {
    return [...this.incidents.values()].filter((incident) => !state || incident.state === state).map((incident) => structuredClone(incident));
  }

  #save(incident) {
    const previous = this.incidents.get(incident.incidentId);
    this.incidents.set(incident.incidentId, incident);
    try {
      this.store?.write([...this.incidents.values()]);
    } catch (error) {
      if (previous) this.incidents.set(incident.incidentId, previous); else this.incidents.delete(incident.incidentId);
      throw new IncidentManagerError(`Incident was not persisted: ${error.message}`);
    }
  }
}

export { INCIDENT_SEVERITIES, INCIDENT_STATES, IncidentManager, IncidentManagerError, deriveIncidentActions };
