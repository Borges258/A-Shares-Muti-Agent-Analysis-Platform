import test from "node:test";
import assert from "node:assert/strict";
import { OPPORTUNITY_STATES, OpportunityError, OpportunityRegistry } from "../discovery/opportunity.js";

test("opportunity follows a guarded lifecycle and requires evidence at authorization", () => {
  const registry = new OpportunityRegistry(() => new Date("2026-01-01T00:00:00Z"));
  const opportunity = registry.create({
    symbol: "600000",
    opportunityType: "EVENT",
    discoveryReason: "filing change",
    evidenceIds: ["evidence-001"],
    candidateStrategies: ["event-v1"],
    risks: ["liquidity"]
  });
  registry.transition(opportunity.opportunityId, OPPORTUNITY_STATES.VERIFYING, { reason: "start verification", actorRole: "FACT_AGENT" });
  registry.transition(opportunity.opportunityId, OPPORTUNITY_STATES.QUANTIFIED, { reason: "verified and quantified", actorRole: "QUANT_AGENT" });
  registry.transition(opportunity.opportunityId, OPPORTUNITY_STATES.STRATEGY_MATCHED, { reason: "strategy matched", actorRole: "DECISION_AGENT" });
  registry.transition(opportunity.opportunityId, OPPORTUNITY_STATES.RISK_REVIEW, { reason: "risk review", actorRole: "INDEPENDENT_RISK" });
  assert.throws(() => registry.transition(opportunity.opportunityId, OPPORTUNITY_STATES.AUTHORIZED, { reason: "authorize", actorRole: "APPROVER" }), OpportunityError);
  const authorized = registry.transition(opportunity.opportunityId, OPPORTUNITY_STATES.AUTHORIZED, { reason: "authorized", actorRole: "RISK_APPROVER", evidenceIds: ["evidence-001", "risk-001"] });
  assert.equal(authorized.state, OPPORTUNITY_STATES.AUTHORIZED);
});

test("invalid transitions and expired opportunities are blocked", () => {
  const registry = new OpportunityRegistry(() => new Date("2026-01-01T00:00:00Z"));
  const opportunity = registry.create({ symbol: "000001", opportunityType: "TREND", discoveryReason: "breakout", evidenceIds: ["e-1"] });
  assert.throws(() => registry.transition(opportunity.opportunityId, OPPORTUNITY_STATES.FILLED), OpportunityError);
  const expired = registry.expire(opportunity.opportunityId);
  assert.equal(expired.state, OPPORTUNITY_STATES.EXPIRED);
  assert.throws(() => registry.transition(opportunity.opportunityId, OPPORTUNITY_STATES.VERIFYING, { reason: "retry", actorRole: "SYSTEM" }), OpportunityError);
});

test("stable discovery keys prevent duplicate opportunities and reject conflicts", () => {
  const registry = new OpportunityRegistry(() => new Date("2026-01-01T00:00:00Z"));
  const input = { symbol: "600000", opportunityType: "TREND", discoveryReason: "snapshot signal", discoveryKey: "snapshot-key", evidenceIds: ["e-1"] };
  const first = registry.create(input);
  const repeated = registry.create(input);
  assert.equal(repeated.opportunityId, first.opportunityId);
  assert.equal(registry.list().length, 1);
  assert.throws(() => registry.create({ ...input, symbol: "000001" }), /conflicts/u);
});
