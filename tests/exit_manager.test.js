import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { EXIT_STATES, EXIT_TRIGGERS, ExitManagerError, evaluateExit } from "../execution/exit_manager.js";
import { createLocalRuntime } from "../operations/local_runtime.js";

const base = { exitId: "exit-1", trigger: EXIT_TRIGGERS.PRICE_STOP, position: { symbol: "600000", quantity: 1000, sellableQuantity: 1000, reconciled: true }, market: { suspended: false, limitDownLocked: false, liquidityAvailable: true } };

test("price stop creates a non-cancellable exit plan without claiming a fill", () => {
  const plan = evaluateExit(base, { clock: () => new Date("2026-11-05T00:00:00Z") });
  assert.equal(plan.state, EXIT_STATES.READY);
  assert.equal(plan.approvedQuantity, 1000);
  assert.equal(plan.canAgentCancel, false);
  assert.ok(plan.actions.includes("SUBMIT_APPROVED_SELL_QUANTITY"));
  assert.equal(Object.hasOwn(plan, "fillPrice"), false);
});

test("T+1 restriction allows only sellable shares and retains the remaining exit intent", () => {
  const plan = evaluateExit({ ...base, position: { ...base.position, sellableQuantity: 400 } });
  assert.equal(plan.state, EXIT_STATES.PARTIALLY_READY);
  assert.equal(plan.approvedQuantity, 400);
  assert.equal(plan.remainingQuantity, 600);
  assert.ok(plan.reasons.includes("t_plus_one_or_settlement_restriction"));
  assert.ok(plan.actions.includes("RETAIN_REMAINING_EXIT_INTENT"));
});

test("suspension, locked limit-down and unreconciled positions block submission and escalate risk", () => {
  const plan = evaluateExit({ ...base, position: { ...base.position, reconciled: false }, market: { suspended: true, limitDownLocked: true, liquidityAvailable: false } });
  assert.equal(plan.state, EXIT_STATES.BLOCKED);
  assert.equal(plan.approvedQuantity, 0);
  assert.ok(plan.actions.includes("RECONCILE_POSITION"));
  assert.ok(plan.actions.includes("ESCALATE_RISK_EVENT"));
});

test("local exit manager is idempotent, persisted and audited", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "quant-agent-exit-"));
  const runtime = createLocalRuntime({ projectRoot: root, env: { APP_MODE: "paper" }, clock: () => new Date("2026-11-05T00:00:00Z") });
  const first = runtime.exitManager.plan(base);
  const second = runtime.exitManager.plan(base);
  assert.deepEqual(second, first);
  assert.equal(runtime.exitPlanStore.read().length, 1);
  assert.equal(runtime.audit.query({ eventType: "EXIT_PLAN_EVALUATED" }).length, 1);
  assert.throws(() => runtime.exitManager.plan({ ...base, requestedQuantity: 500 }), ExitManagerError);
});
