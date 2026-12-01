import test from "node:test";
import assert from "node:assert/strict";
import { AdmissionPipeline, GATES, buildDefaultAdmissionEvaluators } from "../decision/admission.js";

function allPassed() {
  return new AdmissionPipeline({
    clock: () => new Date("2026-01-01T00:00:00Z"),
    gateEvaluators: buildDefaultAdmissionEvaluators({
      evidenceUsable: true,
      quantificationPassed: true,
      strategyApproved: true,
      portfolioRiskPassed: true,
      realTimeConditionsPassed: true,
      authorizationValid: true,
      executionReady: true
    })
  });
}

test("all seven admission gates must pass before authorization", () => {
  const result = allPassed().evaluate({ opportunityId: "op-1" });
  assert.equal(result.authorized, true);
  assert.deepEqual(result.gates.map((gate) => gate.gate), GATES);
});

test("pending evidence stops the pipeline and does not evaluate downstream gates", () => {
  const pipeline = new AdmissionPipeline({
    gateEvaluators: buildDefaultAdmissionEvaluators({
      evidenceUsable: false,
      quantificationPassed: true,
      strategyApproved: true,
      portfolioRiskPassed: true,
      realTimeConditionsPassed: true,
      authorizationValid: true,
      executionReady: true
    })
  });
  const result = pipeline.evaluate({});
  assert.equal(result.status, "PENDING");
  assert.equal(result.authorized, false);
  assert.equal(result.failedGate, "FACT_VERIFICATION");
  assert.equal(result.gates.length, 1);
});
