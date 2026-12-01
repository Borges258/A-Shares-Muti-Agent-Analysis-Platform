import test from "node:test";
import assert from "node:assert/strict";
import { AuditLog, AuditLogError } from "../governance/audit_log.js";

test("audit log is append-only and queryable by entity", () => {
  const log = new AuditLog(() => new Date("2026-01-01T00:00:00Z"));
  const event = log.append({
    eventType: "RISK_DENIED",
    actorRole: "INDEPENDENT_RISK",
    entityType: "TRADE_INTENT",
    entityId: "intent-001",
    payload: { reason: "drawdown" }
  });
  assert.equal(log.size(), 1);
  assert.equal(log.query({ entityId: "intent-001" })[0].eventType, "RISK_DENIED");
  assert.throws(() => log.append({ eventType: "MISSING_ACTOR", entityType: "X", entityId: "1" }), AuditLogError);
  assert.ok(Object.isFrozen(event));
});
