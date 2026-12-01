import fs from "node:fs";
import path from "node:path";
import { createLocalRuntime } from "./local_runtime.js";
import { JsonFileStore } from "../storage/json_file_store.js";

// Deliberately synthetic broker fault drill. No opportunity/strategy is promoted.
function runPaperDrill({ projectRoot = process.cwd() } = {}) {
  const directory = path.join(projectRoot, "var", "exercises");
  fs.mkdirSync(directory, { recursive: true });
  const drillRoot = fs.mkdtempSync(path.join(directory, "paper-"));
  const clock = () => new Date("2026-11-27T07:05:00Z");
  const runtime = createLocalRuntime({ projectRoot: drillRoot, env: {}, clock });
  const checks = [];
  const check = (id, passed) => { checks.push({ id, passed }); if (!passed) throw new Error(`Paper drill failed: ${id}`); };
  const blocked = (action) => { try { action(); return false; } catch { return true; } };
  const intent = { idempotencyKey: "synthetic-intent", accountId: "synthetic-paper", strategyId: "synthetic-unapproved", symbol: "600000", side: "BUY", quantity: 100 };
  runtime.audit.append({ eventType: "PAPER_DRILL_STARTED", actorRole: "SYSTEM_OPERATOR", entityType: "PAPER_DRILL", entityId: "synthetic", payload: { synthetic: true, tradeAuthorization: false } });
  const order = runtime.broker.submit(intent);
  check("duplicate_intent_reuses_order", runtime.broker.submit(intent).orderId === order.orderId);
  runtime.broker.fill(intent.idempotencyKey, { quantity: 40, price: 10 });
  runtime.broker.markUnknown(intent.idempotencyKey);
  check("unknown_blocks_new_intent", blocked(() => runtime.broker.submit({ ...intent, idempotencyKey: "synthetic-new-key" })));
  const account = { drawdown: 0, accountStateKnown: true, riskEngineHealthy: true };
  const data = { healthy: true, criticalHealthy: true };
  const riskThresholds = { warning: 0.05, restriction: 0.06 }; // Drill fixtures, not approved account policy.
  const halted = runtime.runtimeMonitor.capture({ account, data, riskThresholds });
  check("unknown_causes_s3_and_order_stop", halted.risk.state === "S3" && !halted.allowNewOrders);
  runtime.incidents.open({ incidentId: "synthetic-incident", summary: "合成 UNKNOWN 订单演练", severity: "HALT", sourceVerified: true, ownerRole: "SYSTEM_OPERATOR" });
  const recovery = { requesterRole: "SYSTEM_OPERATOR", approverRole: "RISK_APPROVER", approvalId: "synthetic-only", independentReviewCompleted: true, reason: "synthetic review fixture" };
  check("direct_s3_to_s0_rejected", blocked(() => runtime.incidents.recover("synthetic-incident", { ...recovery, targetRiskState: "S0" })));
  runtime.broker.reconcileOrder(intent.idempotencyKey, { state: "PARTIALLY_FILLED", filledQuantity: 40, averagePrice: 10, positionQuantity: 40, actorRole: "SYSTEM_OPERATOR", reason: "synthetic paper ledger matched" });
  runtime.audit.append({ eventType: "PAPER_ORDER_RECONCILED", actorRole: "SYSTEM_OPERATOR", entityType: "ORDER", entityId: order.orderId, payload: runtime.broker.getOrder(intent.idempotencyKey) });
  runtime.broker.requestCancel(intent.idempotencyKey);
  runtime.broker.confirmCancel(intent.idempotencyKey);
  check("cancel_preserves_partial_position", runtime.broker.getPosition("600000").quantity === 40 && runtime.broker.getOrder(intent.idempotencyKey).state === "CANCELLED");
  const exit = runtime.exitManager.plan({ exitId: "synthetic-stop", trigger: "PRICE_STOP", position: { symbol: "600000", quantity: 40, sellableQuantity: 0, reconciled: true },
    market: { suspended: false, limitDownLocked: false, liquidityAvailable: true } });
  check("t_plus_one_keeps_price_stop_intent", exit.state === "BLOCKED" && exit.canAgentCancel === false && exit.remainingQuantity === 40);
  for (const targetRiskState of ["S2", "S1", "S0"]) runtime.incidents.recover("synthetic-incident", { ...recovery, approvalId: `synthetic-${targetRiskState}`, targetRiskState });
  check("staged_recovery_retains_approval_trail", runtime.incidents.get("synthetic-incident").recoveryHistory.length === 3);
  // An execution-only exercise lacks decision evidence; its review must say so.
  const snapshot = runtime.tradeReviews.capture({ snapshotId: "synthetic-snapshot", tradeId: order.orderId, order: runtime.broker.getOrder(intent.idempotencyKey) });
  const review = runtime.tradeReviews.review({ reviewId: "synthetic-review", snapshotId: snapshot.snapshotId,
    actual: { entryValue: 400, fills: [{ quantity: 40, price: 10 }], positionTimeline: [{ symbol: "600000", quantity: 40 }], anomalies: ["synthetic_unknown_then_cancelled"] } });
  check("incomplete_decision_is_not_reproducible", review.state === "NOT_REPRODUCIBLE");
  const restarted = createLocalRuntime({ projectRoot: drillRoot, env: {}, clock });
  check("restart_restores_order_position_incident", restarted.broker.getPosition("600000").quantity === 40 && restarted.broker.getOrder(intent.idempotencyKey).state === "CANCELLED" && restarted.incidents.get("synthetic-incident").state === "CLOSED");
  const reportFile = path.join(drillRoot, "drill-report.json");
  const report = { version: "1.0.0", status: "PASSED", synthetic: true, drillRoot, reportFile, checks, thresholdScope: "synthetic_fixture_only",
    order: restarted.broker.getOrder(intent.idempotencyKey), exit, review, tradeAuthorization: false, liveOrderSubmissionCount: 0 };
  new JsonFileStore(reportFile).write(report);
  return report;
}

export { runPaperDrill };
