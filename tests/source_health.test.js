import test from "node:test";
import assert from "node:assert/strict";
import { SOURCE_HEALTH_STATES, SourceHealthRegistry, schemaSignature } from "../monitoring/source_health.js";

class MemoryStore {
  constructor(value = { version: 1, sources: {}, observations: [] }) { this.value = structuredClone(value); }
  read() { return structuredClone(this.value); }
  write(value) { this.value = structuredClone(value); }
}

function advancingClock() {
  let current = Date.parse("2026-11-11T00:00:00Z");
  return () => new Date(current += 1000);
}

test("source health tracks failures and records explicit recovery", () => {
  const store = new MemoryStore();
  const registry = new SourceHealthRegistry({ store, clock: advancingClock(), failureThreshold: 2 });
  registry.record({ sourceId: "feed-a", operation: "quotes", success: false, latencyMs: 20, recordCount: 0, error: new Error("timeout") });
  const failed = registry.record({ sourceId: "feed-a", operation: "quotes", success: false, latencyMs: 30, recordCount: 0, error: new Error("timeout") });
  assert.equal(failed.source.state, SOURCE_HEALTH_STATES.FAILED);
  assert.equal(failed.source.consecutiveFailures, 2);
  const recovered = registry.record({ sourceId: "feed-a", operation: "quotes", success: true, latencyMs: 10, recordCount: 1, records: [{ symbol: "600000", price: 10 }] });
  assert.equal(recovered.source.state, SOURCE_HEALTH_STATES.HEALTHY);
  assert.equal(recovered.source.recoveryCount, 1);
  assert.equal(recovered.observation.recovered, true);
  assert.equal(recovered.source.successRate, 1 / 3);
});

test("source health detects repeated empty responses, latency and schema drift", () => {
  const registry = new SourceHealthRegistry({ clock: advancingClock(), emptyThreshold: 2, latencyWarningMs: 100 });
  registry.record({ sourceId: "feed-a", operation: "news", success: true, latencyMs: 10, recordCount: 1, records: [{ title: "A", url: "u" }] });
  registry.record({ sourceId: "feed-a", operation: "news", success: true, latencyMs: 10, recordCount: 0, records: [] });
  const empty = registry.record({ sourceId: "feed-a", operation: "news", success: true, latencyMs: 10, recordCount: 0, records: [] });
  assert.equal(empty.source.state, SOURCE_HEALTH_STATES.DEGRADED);
  const drift = registry.record({ sourceId: "feed-a", operation: "news", success: true, latencyMs: 150, recordCount: 1, records: [{ headline: "A" }] });
  assert.equal(drift.observation.schemaDrift, true);
  assert.equal(drift.source.schema.driftCount, 1);
  assert.equal(drift.source.state, SOURCE_HEALTH_STATES.DEGRADED);
  assert.equal(registry.report().degradedCount, 1);
});

test("schema signature is stable across key order and record samples", () => {
  assert.equal(schemaSignature([{ price: 1, symbol: "600000" }, { symbol: "000001", volume: 10 }]), "price|symbol|volume");
  assert.equal(schemaSignature([]), null);
});

test("source operations remain isolated within the same upstream provider", () => {
  const registry = new SourceHealthRegistry({ clock: advancingClock(), failureThreshold: 1 });
  registry.record({ sourceId: "eastmoney", operation: "market_snapshot", success: true, latencyMs: 10, recordCount: 1, records: [{ symbol: "600000" }] });
  registry.record({ sourceId: "eastmoney", operation: "financial_report", success: false, latencyMs: 10, recordCount: 0, error: "bad response" });
  const report = registry.report();
  assert.equal(report.sourceCount, 2);
  assert.equal(report.healthyCount, 1);
  assert.equal(report.failedCount, 1);
  assert.deepEqual(registry.runtimeDataSnapshot(), { healthy: false, criticalHealthy: true, sourceHealthState: "FAILED", observedSourceCount: 2, criticalSourceCount: 1, healthyCriticalSourceCount: 1, degradedSourceCount: 0, failedSourceCount: 1 });
});

test("runtime data snapshot fails closed before any critical source is observed", () => {
  const registry = new SourceHealthRegistry();
  assert.deepEqual(registry.runtimeDataSnapshot(), { healthy: false, criticalHealthy: false, sourceHealthState: "HEALTHY", observedSourceCount: 0, criticalSourceCount: 0, healthyCriticalSourceCount: 0, degradedSourceCount: 0, failedSourceCount: 0 });
});

test("a healthy redundant market source keeps critical data available", () => {
  const registry = new SourceHealthRegistry({ failureThreshold: 1 });
  registry.record({ sourceId: "primary", operation: "market_snapshot", success: false, latencyMs: 10, recordCount: 0, error: "offline" });
  registry.record({ sourceId: "backup", operation: "market_snapshot", success: true, latencyMs: 20, recordCount: 1, records: [{ symbol: "600000" }] });
  const snapshot = registry.runtimeDataSnapshot();
  assert.equal(snapshot.healthy, false);
  assert.equal(snapshot.criticalHealthy, true);
  assert.equal(snapshot.healthyCriticalSourceCount, 1);
});
