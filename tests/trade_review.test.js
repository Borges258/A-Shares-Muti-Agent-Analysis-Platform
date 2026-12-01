import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { REVIEW_STATES, createDecisionSnapshot, reviewTrade } from "../monitoring/trade_review.js";
import { createLocalRuntime } from "../operations/local_runtime.js";

const decision = {
  snapshotId: "snapshot-1",
  tradeId: "trade-1",
  opportunity: { opportunityId: "opportunity-1", symbol: "600000" },
  evidence: [{ evidenceId: "evidence-1", version: 1 }],
  marketData: { asOf: "2026-11-04T07:00:00Z", close: 10 },
  agentDecision: { expectedReturn: 0.1, confidence: 0.7 },
  strategy: { strategyId: "strategy-1", version: 3 },
  ranking: { score: 0.8, rank: 1 },
  admission: { status: "PASS", gates: [] },
  riskDecision: { status: "PASS", approvedQuantity: 100 },
  authorization: { authorizationId: "authorization-1" },
  order: { orderId: "order-1", state: "FILLED" },
  dataVersions: { market: "snapshot-v1", evidence: "registry-v2" }
};

test("complete decision snapshot and actual outcome produce a reproducible review", () => {
  const snapshot = createDecisionSnapshot(decision, { clock: () => new Date("2026-11-05T00:00:00Z") });
  const review = reviewTrade({ reviewId: "review-1", snapshot, actual: { entryValue: 1000, exitValue: 1060, totalCosts: 10, slippageRatio: 0.002, fills: [], positionTimeline: [], anomalies: [] }, conclusion: "closed normally" });
  assert.equal(snapshot.reproducible, true);
  assert.equal(review.state, REVIEW_STATES.COMPLETE);
  assert.equal(review.actualReturn, 0.05);
  assert.equal(review.predictionError, -0.05);
  assert.equal(review.productionChangeAuthorized, false);
  assert.ok(review.researchHypotheses.includes("investigate_prediction_calibration"));
});

test("missing decision evidence is explicitly marked not reproducible", () => {
  const snapshot = createDecisionSnapshot({ ...decision, snapshotId: "snapshot-2", evidence: null });
  const review = reviewTrade({ reviewId: "review-2", snapshot, actual: { entryValue: 1000, exitValue: 1000, fills: [], positionTimeline: [], anomalies: [] } });
  assert.equal(review.state, REVIEW_STATES.NOT_REPRODUCIBLE);
  assert.deepEqual(review.missingSnapshotFields, ["evidence"]);
});

test("local review registry persists snapshots, reviews and audit events", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "quant-agent-review-"));
  const runtime = createLocalRuntime({ projectRoot: root, env: { APP_MODE: "paper" }, clock: () => new Date("2026-11-05T00:00:00Z") });
  const snapshot = runtime.tradeReviews.capture(decision);
  const review = runtime.tradeReviews.review({ reviewId: "review-local", snapshotId: snapshot.snapshotId, actual: { entryValue: 1000, exitValue: 1010, totalCosts: 5, fills: [], positionTimeline: [], anomalies: ["delayed_fill"] } });
  assert.equal(review.state, REVIEW_STATES.COMPLETE);
  assert.ok(review.researchHypotheses.includes("investigate_execution_anomalies"));
  assert.equal(runtime.tradeReviewStore.read().snapshots.length, 1);
  assert.equal(runtime.tradeReviewStore.read().reviews.length, 1);
  assert.equal(runtime.audit.query({ entityId: "trade-1" }).length, 2);
});
