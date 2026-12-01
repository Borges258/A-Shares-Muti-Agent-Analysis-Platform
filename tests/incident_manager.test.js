import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ROLES } from "../governance/authorization.js";
import { INCIDENT_SEVERITIES, INCIDENT_STATES, IncidentManagerError, deriveIncidentActions } from "../operations/incident_manager.js";
import { createLocalRuntime } from "../operations/local_runtime.js";

test("unverified incidents never authorize aggressive trading and can still trigger protective halt", () => {
  const response = deriveIncidentActions({ severity: INCIDENT_SEVERITIES.HALT, sourceVerified: false });
  assert.equal(response.riskState, "S3");
  assert.equal(response.aggressiveTradingAllowed, false);
  assert.ok(response.actions.includes("VERIFY_ORIGINAL_SOURCE"));
  assert.ok(response.actions.includes("GLOBAL_STOP_NEW_ORDERS"));
});

test("S3 recovery requires independent approval and proceeds one stage at a time", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "quant-agent-incident-"));
  const runtime = createLocalRuntime({ projectRoot: root, env: { APP_MODE: "paper" }, clock: () => new Date("2026-11-05T00:00:00Z") });
  const incident = runtime.incidents.open({ incidentId: "incident-1", summary: "risk engine unavailable", severity: INCIDENT_SEVERITIES.HALT, sourceVerified: true, hardRiskBreach: true, ownerRole: ROLES.SYSTEM_OPERATOR });
  assert.equal(incident.state, INCIDENT_STATES.HALTED);
  assert.throws(() => runtime.incidents.recover(incident.incidentId, { targetRiskState: "S0", requesterRole: ROLES.SYSTEM_OPERATOR, approverRole: ROLES.RISK_APPROVER, approvalId: "approval-1", independentReviewCompleted: true, reason: "fixed" }), IncidentManagerError);
  assert.throws(() => runtime.incidents.recover(incident.incidentId, { targetRiskState: "S2", requesterRole: ROLES.INVESTMENT_DECISION_AGENT, approverRole: ROLES.RISK_APPROVER, approvalId: "approval-1", independentReviewCompleted: true, reason: "fixed" }), IncidentManagerError);
  const recovering = runtime.incidents.recover(incident.incidentId, { targetRiskState: "S2", requesterRole: ROLES.SYSTEM_OPERATOR, approverRole: ROLES.RISK_APPROVER, approvalId: "approval-1", independentReviewCompleted: true, reason: "independent review passed" });
  assert.equal(recovering.state, INCIDENT_STATES.RECOVERING);
  assert.equal(recovering.riskState, "S2");
  assert.ok(recovering.actions.includes("KEEP_REDUCED_RISK_BUDGET"));
  assert.equal(runtime.incidentStore.read().length, 1);
  assert.equal(runtime.audit.query({ entityType: "INCIDENT" }).length, 2);
});

test("incident closes only after separately approved S2, S1 and S0 recovery stages", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "quant-agent-recovery-stages-"));
  const runtime = createLocalRuntime({ projectRoot: root, env: { APP_MODE: "paper" } });
  runtime.incidents.open({ incidentId: "incident-2", summary: "critical data unavailable", severity: INCIDENT_SEVERITIES.HALT, sourceVerified: true, ownerRole: ROLES.SYSTEM_OPERATOR });
  for (const [index, targetRiskState] of ["S2", "S1", "S0"].entries()) {
    runtime.incidents.recover("incident-2", { targetRiskState, requesterRole: ROLES.SYSTEM_OPERATOR, approverRole: ROLES.RISK_APPROVER, approvalId: `approval-${index}`, independentReviewCompleted: true, reason: `stage ${targetRiskState} verified` });
  }
  const closed = runtime.incidents.get("incident-2");
  assert.equal(closed.state, INCIDENT_STATES.CLOSED);
  assert.equal(closed.recoveryHistory.length, 3);
  assert.deepEqual(closed.actions, ["RESUME_ONLY_WITHIN_EXISTING_AUTHORIZATION"]);
});
