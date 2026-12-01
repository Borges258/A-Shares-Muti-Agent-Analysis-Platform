import { ORDER_INTENT_STATES } from "../execution/idempotency.js";
import { RISK_STATES, deriveRiskState } from "../risk/risk_state.js";
import { HEALTH_STATES } from "./strategy_health.js";

const MONITOR_STATES = Object.freeze({ HEALTHY: "HEALTHY", DEGRADED: "DEGRADED", PROTECTED: "PROTECTED" });
const ALERT_SEVERITIES = Object.freeze({ INFO: "INFO", WARNING: "WARNING", CRITICAL: "CRITICAL" });

class RuntimeMonitorError extends Error {
  constructor(message) {
    super(message);
    this.name = "RuntimeMonitorError";
  }
}

function requireBoolean(value, field) {
  if (typeof value !== "boolean") throw new RuntimeMonitorError(`${field} must be boolean`);
}

function normalizeStrategyHealth(entries) {
  if (!Array.isArray(entries)) throw new RuntimeMonitorError("strategyHealth must be an array");
  return entries.map((entry) => {
    if (typeof entry?.strategyId !== "string" || entry.strategyId.length === 0) throw new RuntimeMonitorError("strategy health requires strategyId");
    if (!Object.values(HEALTH_STATES).includes(entry?.assessment?.state)) throw new RuntimeMonitorError(`Unknown strategy health state for ${entry.strategyId}`);
    return { strategyId: entry.strategyId, assessment: structuredClone(entry.assessment) };
  });
}

function evaluateRuntimeHealth(snapshot, riskThresholds, { clock = () => new Date() } = {}) {
  if (!snapshot?.account || !snapshot?.data) throw new RuntimeMonitorError("account and data snapshots are required");
  if (!Array.isArray(snapshot.orders)) throw new RuntimeMonitorError("orders snapshot must be an array");
  requireBoolean(snapshot.account.accountStateKnown, "account.accountStateKnown");
  requireBoolean(snapshot.account.riskEngineHealthy, "account.riskEngineHealthy");
  requireBoolean(snapshot.data.healthy, "data.healthy");
  requireBoolean(snapshot.data.criticalHealthy, "data.criticalHealthy");
  const strategyHealth = normalizeStrategyHealth(snapshot.strategyHealth ?? []);
  const unknownOrders = snapshot.orders.filter((order) => order?.state === ORDER_INTENT_STATES.UNKNOWN || !Object.values(ORDER_INTENT_STATES).includes(order?.state));
  const risk = deriveRiskState({
    drawdown: snapshot.account.drawdown,
    accountStateKnown: snapshot.account.accountStateKnown,
    riskEngineHealthy: snapshot.account.riskEngineHealthy,
    orderStateKnown: unknownOrders.length === 0,
    dataHealthy: snapshot.data.healthy,
    criticalDataHealthy: snapshot.data.criticalHealthy
  }, riskThresholds);
  const alerts = [];
  const protectionActions = new Set();
  if (risk.state === RISK_STATES.HALTED) {
    alerts.push({ code: "ACCOUNT_RISK_HALTED", severity: ALERT_SEVERITIES.CRITICAL, details: { reasons: risk.reasons } });
    protectionActions.add("STOP_NEW_ORDERS");
    protectionActions.add("REQUIRE_INDEPENDENT_REVIEW");
  } else if (risk.state === RISK_STATES.RESTRICTED) {
    alerts.push({ code: "ACCOUNT_RISK_RESTRICTED", severity: ALERT_SEVERITIES.CRITICAL, details: { reasons: risk.reasons } });
    protectionActions.add("STOP_NEW_ORDERS");
  } else if (risk.state === RISK_STATES.WARNING) {
    alerts.push({ code: "ACCOUNT_RISK_WARNING", severity: ALERT_SEVERITIES.WARNING, details: { reasons: risk.reasons } });
    protectionActions.add("REDUCE_RISK_BUDGET");
  }
  for (const order of unknownOrders) {
    alerts.push({ code: "ORDER_STATE_UNKNOWN", severity: ALERT_SEVERITIES.CRITICAL, entityId: order.orderId ?? order.idempotencyKey ?? null });
    protectionActions.add("RECONCILE_ORDERS_AND_POSITIONS");
  }
  for (const entry of strategyHealth) {
    if (entry.assessment.state === HEALTH_STATES.HALT) {
      alerts.push({ code: "STRATEGY_HALT", severity: ALERT_SEVERITIES.CRITICAL, entityId: entry.strategyId, details: { reasons: entry.assessment.reasons ?? [] } });
      protectionActions.add(`STOP_STRATEGY:${entry.strategyId}`);
    } else if (entry.assessment.state === HEALTH_STATES.DEGRADED) {
      alerts.push({ code: "STRATEGY_DEGRADED", severity: ALERT_SEVERITIES.WARNING, entityId: entry.strategyId, details: { reasons: entry.assessment.reasons ?? [] } });
      protectionActions.add(`REDUCE_STRATEGY_RISK:${entry.strategyId}`);
    } else if (entry.assessment.state === HEALTH_STATES.INSUFFICIENT_DATA) {
      alerts.push({ code: "STRATEGY_INSUFFICIENT_DATA", severity: ALERT_SEVERITIES.INFO, entityId: entry.strategyId });
    }
  }
  const protectedState = [RISK_STATES.RESTRICTED, RISK_STATES.HALTED].includes(risk.state) || alerts.some((alert) => alert.severity === ALERT_SEVERITIES.CRITICAL);
  return Object.freeze({
    generatedAt: clock().toISOString(),
    state: protectedState ? MONITOR_STATES.PROTECTED : alerts.some((alert) => alert.severity === ALERT_SEVERITIES.WARNING) ? MONITOR_STATES.DEGRADED : MONITOR_STATES.HEALTHY,
    allowNewOrders: !protectedState,
    risk,
    alerts,
    protectionActions: [...protectionActions],
    observed: { orderCount: snapshot.orders.length, unknownOrderCount: unknownOrders.length, strategyCount: strategyHealth.length }
  });
}

class RuntimeMonitor {
  constructor({ broker, auditLog, sourceHealth = null, store = null, clock = () => new Date() } = {}) {
    if (!broker || typeof broker.listOrders !== "function") throw new RuntimeMonitorError("broker with listOrders is required");
    if (!auditLog || typeof auditLog.append !== "function") throw new RuntimeMonitorError("auditLog is required");
    this.broker = broker;
    this.auditLog = auditLog;
    if (sourceHealth && typeof sourceHealth.runtimeDataSnapshot !== "function") throw new RuntimeMonitorError("sourceHealth must provide runtimeDataSnapshot");
    this.sourceHealth = sourceHealth;
    this.store = store;
    this.clock = clock;
    if (store && !Array.isArray(store.read())) throw new RuntimeMonitorError("Persisted monitoring reports must be an array");
  }

  capture({ account, data = null, strategyHealth = [], riskThresholds }) {
    const resolvedData = data ?? this.sourceHealth?.runtimeDataSnapshot();
    if (!resolvedData) throw new RuntimeMonitorError("data snapshot is required when source health is unavailable");
    const report = evaluateRuntimeHealth({ account, data: resolvedData, strategyHealth, orders: this.broker.listOrders() }, riskThresholds, { clock: this.clock });
    const reports = this.store ? this.store.read() : [];
    this.store?.write([...reports, report]);
    this.auditLog.append({ eventType: "RUNTIME_HEALTH_EVALUATED", actorRole: "MONITORING_SYSTEM", entityType: "RUNTIME_HEALTH", entityId: report.generatedAt, payload: report });
    return structuredClone(report);
  }
}

export { ALERT_SEVERITIES, MONITOR_STATES, RuntimeMonitor, RuntimeMonitorError, evaluateRuntimeHealth };
