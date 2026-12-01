import { partitionSnapshotRows } from "../discovery/market_scanner.js";
import { ModelRouter } from "../agents/model_router.js";

function inspectLocalRuntime(runtime, { clock = () => new Date() } = {}) {
  const snapshot = runtime.marketSnapshotStore.read();
  const orders = runtime.broker.listOrders();
  const analyses = runtime.analysisStore.read();
  const opportunities = runtime.opportunities.list();
  const strategies = runtime.strategies.list();
  const evidence = runtime.evidence.list();
  const incidents = runtime.incidentStore.read();
  const checks = [];
  const check = (id, state, detail) => checks.push({ id, state, detail });
  check("mode", runtime.config.mode === "paper" ? "PASS" : "BLOCKED", "paper_only");
  check("data_network", "INFO", runtime.config.dataNetworkEnabled ? "explicitly_enabled" : "disabled_by_default");
  try {
    const partition = partitionSnapshotRows(snapshot, { now: clock(), maxAgeMs: runtime.config.researchMaxMarketAgeMs, maxFutureSkewMs: runtime.config.researchMaxFutureSkewMs });
    check("market_snapshot", partition.snapshot.rows.length > 0 ? "PASS" : "BLOCKED", { asOf: snapshot.asOf, eligibleRows: partition.snapshot.rows.length, excludedRows: partition.excluded.length });
  } catch (error) { check("market_snapshot", "BLOCKED", error.message); }
  const unknown = orders.filter((order) => order.state === "UNKNOWN");
  check("orders", unknown.length ? "BLOCKED" : "PASS", { count: orders.length, unknown: unknown.length });
  const halted = incidents.filter((incident) => incident.state !== "CLOSED" && ["S2", "S3"].includes(incident.riskState));
  check("incidents", halted.length ? "BLOCKED" : "PASS", { openSevere: halted.length });
  check("strategies", strategies.length ? "INFO" : "PENDING", { count: strategies.length, liveApprovedCount: strategies.filter((strategy) => ["LIMITED_LIVE", "APPROVED_LIVE"].includes(strategy.state)).length });
  check("evidence", evidence.length ? "INFO" : "PENDING", { count: evidence.length, usable: evidence.filter((record) => runtime.evidence.isUsable(record.evidenceId, clock())).length });
  check("execution_readiness", "BLOCKED", "live_broker_account_adapter_and_formal_approval_not_enabled");
  const model = runtime.multiAgent.modelRouter ?? new ModelRouter({ config: runtime.config.llm });
  return { version: "1.0.0", generatedAt: clock().toISOString(), mode: runtime.config.mode,
    researchReady: checks.find((entry) => entry.id === "market_snapshot").state === "PASS",
    executionReady: false, checks, counts: { evidence: evidence.length, opportunities: opportunities.length, analyses: analyses.length,
      strategies: strategies.length, orders: orders.length, positions: runtime.broker.listPositions().length, auditEvents: runtime.audit.size() },
    llm: model.status(), tradeAuthorization: false };
}

export { inspectLocalRuntime };
