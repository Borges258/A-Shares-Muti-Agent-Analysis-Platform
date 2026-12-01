import test from "node:test";
import assert from "node:assert/strict";
import { PaperTradingEngine } from "../operations/paper_trading_engine.js";
import { OPPORTUNITY_STATES } from "../discovery/opportunity.js";
import { buildDefaultAdmissionEvaluators } from "../decision/admission.js";

test("paper trading engine integrates discovery, seven gates, authorization, audit, and execution", () => {
  const engine = new PaperTradingEngine({ clock: () => new Date("2026-01-01T00:00:00Z") });
  const opportunity = engine.discoverOpportunity({ symbol: "600000", opportunityType: "EVENT", discoveryReason: "filing", evidenceIds: ["e-1"] });
  engine.opportunities.transition(opportunity.opportunityId, OPPORTUNITY_STATES.VERIFYING, { reason: "verify", actorRole: "FACT_AGENT" });
  engine.opportunities.transition(opportunity.opportunityId, OPPORTUNITY_STATES.QUANTIFIED, { reason: "quantified", actorRole: "QUANT_AGENT" });
  engine.opportunities.transition(opportunity.opportunityId, OPPORTUNITY_STATES.STRATEGY_MATCHED, { reason: "matched", actorRole: "DECISION_AGENT" });
  engine.opportunities.transition(opportunity.opportunityId, OPPORTUNITY_STATES.RISK_REVIEW, { reason: "risk review", actorRole: "INDEPENDENT_RISK" });
  const admission = engine.evaluateAdmission({
    opportunityId: opportunity.opportunityId,
    context: {},
    gateEvaluators: buildDefaultAdmissionEvaluators({ evidenceUsable: true, quantificationPassed: true, strategyApproved: true, portfolioRiskPassed: true, realTimeConditionsPassed: true, authorizationValid: true, executionReady: true })
  });
  engine.authorizeOpportunity({ opportunityId: opportunity.opportunityId, admissionResult: admission, evidenceIds: ["e-1", "risk-1"] });
  const order = engine.submitAuthorizedTrade({
    opportunityId: opportunity.opportunityId,
    instruction: {
      authorizationId: "auth-1",
      idempotencyKey: "intent-1",
      authorizationStatus: "AUTHORIZED",
      riskState: "S0",
      strategyStatus: "LIMITED_LIVE",
      riskDecision: { status: "PASS", approvedQuantity: 100 },
      expiresAt: "2026-01-01T00:05:00Z",
      accountId: "paper-account",
      strategyId: "strategy-1",
      symbol: "600000",
      side: "BUY",
      quantity: 100,
      signalVersion: "signal-1",
      evidenceIds: ["e-1"]
    }
  });
  assert.equal(order.state, "SUBMITTED");
  assert.equal(engine.opportunities.get(opportunity.opportunityId).state, OPPORTUNITY_STATES.EXECUTING);
  assert.equal(engine.audit.size(), 5);
  assert.equal(engine.audit.query({ eventType: "PAPER_ORDER_INTENT" }).length, 1);
});
