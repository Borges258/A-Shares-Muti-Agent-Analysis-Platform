import { assertTradeAuthorization } from "../governance/authorization.js";
import { AuditLog } from "../governance/audit_log.js";
import { AdmissionPipeline } from "../decision/admission.js";
import { PaperBroker } from "../execution/paper_broker.js";
import { OpportunityRegistry, OPPORTUNITY_STATES } from "../discovery/opportunity.js";
import { GATES } from "../decision/admission.js";
import { hashSnapshot } from "../storage/snapshot_integrity.js";

class PaperTradingEngineError extends Error {
  constructor(message) {
    super(message);
    this.name = "PaperTradingEngineError";
  }
}

class PaperTradingEngine {
  constructor({ clock = () => new Date(), opportunityRegistry = new OpportunityRegistry(clock), broker = new PaperBroker({ clock }), auditLog = new AuditLog(clock) } = {}) {
    this.clock = clock;
    this.opportunities = opportunityRegistry;
    this.broker = broker;
    this.audit = auditLog;
  }

  discoverOpportunity(input) {
    const existing = input.discoveryKey ? this.opportunities.findByDiscoveryKey(input.discoveryKey) : null;
    if (existing) return existing;
    const opportunity = this.opportunities.create(input);
    this.audit.append({ eventType: "OPPORTUNITY_DISCOVERED", actorRole: "DISCOVERY_AGENT", entityType: "OPPORTUNITY", entityId: opportunity.opportunityId, payload: { symbol: opportunity.symbol, evidenceIds: opportunity.evidenceIds } });
    return opportunity;
  }

  evaluateAdmission({ opportunityId, context, gateEvaluators }) {
    const opportunity = this.opportunities.get(opportunityId);
    if (!opportunity) throw new PaperTradingEngineError("Unknown opportunity");
    const evaluated = new AdmissionPipeline({ clock: this.clock, gateEvaluators }).evaluate(context);
    const result = Object.freeze({ ...evaluated, opportunityId, contextHash: hashSnapshot(context ?? {}), evaluatedAt: this.clock().toISOString() });
    this.audit.append({ eventType: "ADMISSION_EVALUATED", actorRole: "DECISION_AGENT", entityType: "OPPORTUNITY", entityId: opportunityId, payload: result });
    return result;
  }

  authorizeOpportunity({ opportunityId, admissionResult, evidenceIds, actorRole = "RISK_APPROVER" }) {
    if (!admissionResult?.authorized) throw new PaperTradingEngineError("Only a fully passed admission result can be authorized");
    if (actorRole !== "RISK_APPROVER") throw new PaperTradingEngineError("Only RISK_APPROVER can authorize an opportunity");
    const recorded = this.audit.query({ entityType: "OPPORTUNITY", entityId: opportunityId, eventType: "ADMISSION_EVALUATED" }).at(-1)?.payload;
    if (!recorded || hashSnapshot(recorded) !== hashSnapshot(admissionResult) || admissionResult.opportunityId !== opportunityId
      || admissionResult.gates.length !== GATES.length || !GATES.every((gate, index) => admissionResult.gates[index]?.gate === gate && admissionResult.gates[index]?.status === "PASS")) throw new PaperTradingEngineError("Admission must match the latest recorded seven-gate evaluation for this opportunity");
    const opportunity = this.opportunities.get(opportunityId);
    if (!opportunity || opportunity.state !== OPPORTUNITY_STATES.RISK_REVIEW) throw new PaperTradingEngineError("Opportunity must be in RISK_REVIEW before authorization");
    if (opportunity.researchOnly) throw new PaperTradingEngineError("Research-only opportunities cannot be authorized");
    if (!Array.isArray(evidenceIds) || !opportunity.evidenceIds.every((id) => evidenceIds.includes(id))) throw new PaperTradingEngineError("Authorization must retain the opportunity evidence set");
    const authorized = this.opportunities.transition(opportunityId, OPPORTUNITY_STATES.AUTHORIZED, { reason: "all admission gates passed", actorRole, evidenceIds, now: this.clock() });
    this.audit.append({ eventType: "OPPORTUNITY_AUTHORIZED", actorRole, entityType: "OPPORTUNITY", entityId: opportunityId, payload: { evidenceIds, gates: admissionResult.gates } });
    return authorized;
  }

  submitAuthorizedTrade({ opportunityId, instruction, now = this.clock() }) {
    const opportunity = this.opportunities.get(opportunityId);
    if (!opportunity || ![OPPORTUNITY_STATES.AUTHORIZED, OPPORTUNITY_STATES.EXECUTING].includes(opportunity.state) || opportunity.researchOnly) throw new PaperTradingEngineError("Opportunity is not authorized");
    if (instruction?.symbol !== opportunity.symbol) throw new PaperTradingEngineError("Instruction symbol does not match the authorized opportunity");
    const finalEvidence = opportunity.transitions.findLast((event) => event.to === OPPORTUNITY_STATES.AUTHORIZED)?.evidenceIds ?? [];
    if (!Array.isArray(instruction.evidenceIds) || instruction.evidenceIds.length === 0 || !instruction.evidenceIds.every((id) => finalEvidence.includes(id))) throw new PaperTradingEngineError("Instruction must reference authorized evidence");
    const existing = this.broker.getOrder(instruction.idempotencyKey);
    const recordedIntents = this.audit.query({ eventType: "PAPER_ORDER_INTENT" });
    const priorIntent = recordedIntents.find((event) => event.entityId === opportunityId);
    const sameKeyIntent = recordedIntents.find((event) => event.payload.idempotencyKey === instruction.idempotencyKey);
    if ((priorIntent && (priorIntent.payload.idempotencyKey !== instruction.idempotencyKey || priorIntent.payload.instructionHash !== hashSnapshot(instruction)))
      || (sameKeyIntent && sameKeyIntent.entityId !== opportunityId)) throw new PaperTradingEngineError("Order intent is already bound to an opportunity and instruction");
    const previous = this.audit.query({ eventType: "PAPER_ORDER_SUBMITTED", entityType: "ORDER" }).find((event) => event.payload.opportunityId === opportunityId);
    if (previous && previous.payload.order.idempotencyKey !== instruction.idempotencyKey) throw new PaperTradingEngineError("Opportunity already has an order intent");
    if (opportunity.state === OPPORTUNITY_STATES.EXECUTING) {
      if (!previous || !existing || hashSnapshot(existing.intent) !== hashSnapshot({ ...instruction, quantity: existing.quantity })) throw new PaperTradingEngineError("Executing opportunity requires an identical existing order intent");
      return existing;
    }
    const authorization = assertTradeAuthorization(instruction, now);
    if (instruction.quantity !== authorization.approvedQuantity) throw new PaperTradingEngineError("Instruction quantity must match approved quantity");
    // Record the intent before broker persistence so an interruption remains visible.
    if (!priorIntent) this.audit.append({ eventType: "PAPER_ORDER_INTENT", actorRole: "EXECUTION_MODULE", entityType: "OPPORTUNITY", entityId: opportunityId,
      payload: { idempotencyKey: instruction.idempotencyKey, authorizationId: authorization.authorizationId, instructionHash: hashSnapshot(instruction) } });
    const submitted = this.broker.submit({ ...instruction, idempotencyKey: authorization.idempotencyKey, quantity: authorization.approvedQuantity });
    this.opportunities.transition(opportunityId, OPPORTUNITY_STATES.EXECUTING, { reason: "paper order submitted", actorRole: "EXECUTION_MODULE", evidenceIds: instruction.evidenceIds ?? [], now });
    this.audit.append({ eventType: "PAPER_ORDER_SUBMITTED", actorRole: "EXECUTION_MODULE", entityType: "ORDER", entityId: submitted.orderId, payload: { opportunityId, authorizationId: authorization.authorizationId, order: submitted } });
    return submitted;
  }
}

export { PaperTradingEngine, PaperTradingEngineError };
