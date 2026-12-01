import test from "node:test";
import assert from "node:assert/strict";
import { AuthorizationError, ROLES, assertApprovalSeparation, assertTradeAuthorization } from "../governance/authorization.js";

test("high-risk approval requires role separation", () => {
  assert.throws(
    () => assertApprovalSeparation({ requesterRole: ROLES.STRATEGY_APPROVER, approverRole: ROLES.STRATEGY_APPROVER, approvalId: "a" }),
    AuthorizationError
  );
  assert.doesNotThrow(() => assertApprovalSeparation({
    requesterRole: ROLES.STRATEGY_RESEARCH_AGENT,
    approverRole: ROLES.STRATEGY_APPROVER,
    approvalId: "strategy-approval-001"
  }));
});

test("trade authorization blocks expired, unapproved, and halted instructions", () => {
  const valid = {
    authorizationId: "auth-001",
    idempotencyKey: "intent-001",
    authorizationStatus: "AUTHORIZED",
    riskState: "S1",
    strategyStatus: "LIMITED_LIVE",
    riskDecision: { status: "REDUCE", approvedQuantity: 100 },
    expiresAt: "2026-01-01T00:05:00Z"
  };
  assert.deepEqual(assertTradeAuthorization(valid, new Date("2026-01-01T00:00:00Z")), {
    authorizationId: "auth-001",
    idempotencyKey: "intent-001",
    approvedQuantity: 100
  });
  assert.throws(() => assertTradeAuthorization({ ...valid, riskState: "S2" }, new Date("2026-01-01T00:00:00Z")), AuthorizationError);
  assert.throws(() => assertTradeAuthorization({ ...valid, expiresAt: "2025-12-31T23:59:00Z" }, new Date("2026-01-01T00:00:00Z")), AuthorizationError);
});
