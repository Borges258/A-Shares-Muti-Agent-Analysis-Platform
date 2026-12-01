import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { evaluateRuntimeHealth, MONITOR_STATES } from "../monitoring/runtime_monitor.js";
import { HEALTH_STATES } from "../monitoring/strategy_health.js";
import { createLocalRuntime } from "../operations/local_runtime.js";

const thresholds = { warning: 0.05, restriction: 0.06 };
const healthy = { account: { drawdown: 0.01, accountStateKnown: true, riskEngineHealthy: true }, data: { healthy: true, criticalHealthy: true }, orders: [], strategyHealth: [] };

test("runtime monitoring stays healthy only when account, orders, data and strategies are healthy", () => {
  const report = evaluateRuntimeHealth(healthy, thresholds, { clock: () => new Date("2026-11-05T00:00:00Z") });
  assert.equal(report.state, MONITOR_STATES.HEALTHY);
  assert.equal(report.allowNewOrders, true);
  assert.deepEqual(report.alerts, []);
});

test("unknown orders and hard strategy breaches fail closed with explicit protection actions", () => {
  const report = evaluateRuntimeHealth({
    ...healthy,
    orders: [{ orderId: "order-1", state: "UNKNOWN" }],
    strategyHealth: [{ strategyId: "strategy-1", assessment: { state: HEALTH_STATES.HALT, reasons: ["hard_risk_breach"] } }]
  }, thresholds);
  assert.equal(report.state, MONITOR_STATES.PROTECTED);
  assert.equal(report.allowNewOrders, false);
  assert.ok(report.protectionActions.includes("STOP_NEW_ORDERS"));
  assert.ok(report.protectionActions.includes("RECONCILE_ORDERS_AND_POSITIONS"));
  assert.ok(report.protectionActions.includes("STOP_STRATEGY:strategy-1"));
});

test("local runtime persists monitoring reports and audit evidence inside the project root", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "quant-agent-monitor-"));
  const clock = () => new Date("2026-11-05T00:00:00Z");
  const runtime = createLocalRuntime({ projectRoot: root, env: { APP_MODE: "paper" }, clock });
  runtime.broker.submit({ idempotencyKey: "intent-unknown", accountId: "paper", strategyId: "s1", symbol: "600000", side: "BUY", quantity: 100 });
  runtime.broker.markUnknown("intent-unknown");
  const report = runtime.runtimeMonitor.capture({ account: healthy.account, data: healthy.data, riskThresholds: thresholds });
  assert.equal(report.allowNewOrders, false);
  assert.equal(runtime.monitoringStore.read().length, 1);
  assert.equal(runtime.audit.query({ eventType: "RUNTIME_HEALTH_EVALUATED" }).length, 1);
  assert.ok(runtime.config.monitoringFile.startsWith(root));
});

test("runtime monitoring derives fail-closed data health from persisted source observations", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "quant-agent-source-monitor-"));
  const clock = () => new Date("2026-11-05T00:00:00Z");
  const runtime = createLocalRuntime({ projectRoot: root, env: { APP_MODE: "paper" }, clock });
  const beforeObservation = runtime.runtimeMonitor.capture({ account: healthy.account, riskThresholds: thresholds });
  assert.equal(beforeObservation.state, MONITOR_STATES.PROTECTED);
  runtime.sourceHealth.record({ sourceId: "fixture-market", operation: "market_snapshot", success: true, latencyMs: 10, recordCount: 1, records: [{ symbol: "600000" }] });
  const afterObservation = runtime.runtimeMonitor.capture({ account: healthy.account, riskThresholds: thresholds });
  assert.equal(afterObservation.state, MONITOR_STATES.HEALTHY);
});
