import { createHash } from "node:crypto";
import { deepFreeze } from "../storage/snapshot_integrity.js";

const REVIEW_STATES = Object.freeze({ COMPLETE: "COMPLETE", PARTIAL: "PARTIAL", NOT_REPRODUCIBLE: "NOT_REPRODUCIBLE" });
const REQUIRED_SNAPSHOT_FIELDS = Object.freeze(["opportunity", "evidence", "agentDecision", "strategy", "admission", "riskDecision", "authorization", "order"]);

class TradeReviewError extends Error {
  constructor(message) {
    super(message);
    this.name = "TradeReviewError";
  }
}

function canonicalize(value) {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === "object") return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonicalize(value[key])]));
  return value;
}

function snapshotHash(snapshot) {
  return createHash("sha256").update(JSON.stringify(canonicalize(snapshot))).digest("hex");
}

function requireText(value, field) {
  if (typeof value !== "string" || value.trim().length === 0) throw new TradeReviewError(`${field} is required`);
}

function createDecisionSnapshot(input, { clock = () => new Date() } = {}) {
  requireText(input?.snapshotId, "snapshotId");
  requireText(input?.tradeId, "tradeId");
  const missingFields = REQUIRED_SNAPSHOT_FIELDS.filter((field) => input[field] === undefined || input[field] === null);
  const snapshot = {
    snapshotId: input.snapshotId,
    tradeId: input.tradeId,
    capturedAt: input.capturedAt ?? clock().toISOString(),
    opportunity: input.opportunity ?? null,
    evidence: input.evidence ?? null,
    marketData: input.marketData ?? null,
    agentDecision: input.agentDecision ?? null,
    strategy: input.strategy ?? null,
    ranking: input.ranking ?? null,
    admission: input.admission ?? null,
    riskDecision: input.riskDecision ?? null,
    authorization: input.authorization ?? null,
    order: input.order ?? null,
    dataVersions: input.dataVersions ?? null,
    missingFields
  };
  return deepFreeze(structuredClone({ ...snapshot, snapshotHash: snapshotHash(snapshot), reproducible: missingFields.length === 0 }));
}

function finiteOrNull(value, field) {
  if (value === null || value === undefined) return null;
  if (!Number.isFinite(value)) throw new TradeReviewError(`${field} must be finite when provided`);
  return value;
}

function reviewTrade({ reviewId, snapshot, actual, conclusion = null }, { clock = () => new Date() } = {}) {
  requireText(reviewId, "reviewId");
  if (!snapshot?.snapshotId || !snapshot?.snapshotHash) throw new TradeReviewError("A decision snapshot is required");
  const { snapshotHash: expectedHash, reproducible, ...hashed } = snapshot;
  if (snapshotHash(hashed) !== expectedHash) throw new TradeReviewError("Decision snapshot integrity check failed");
  const exitValue = finiteOrNull(actual?.exitValue, "actual.exitValue");
  const entryValue = finiteOrNull(actual?.entryValue, "actual.entryValue");
  const totalCosts = finiteOrNull(actual?.totalCosts, "actual.totalCosts") ?? 0;
  const predictedReturn = finiteOrNull(snapshot.agentDecision?.expectedReturn, "snapshot.agentDecision.expectedReturn");
  const actualReturn = entryValue !== null && exitValue !== null && entryValue > 0 ? (exitValue - entryValue - totalCosts) / entryValue : null;
  const predictionError = predictedReturn !== null && actualReturn !== null ? actualReturn - predictedReturn : null;
  const missingActualFields = [];
  for (const field of ["fills", "positionTimeline", "anomalies"]) if (!Array.isArray(actual?.[field])) missingActualFields.push(field);
  if (entryValue === null) missingActualFields.push("entryValue");
  if (exitValue === null) missingActualFields.push("exitValue");
  const researchHypotheses = [];
  if (predictionError !== null && Math.abs(predictionError) >= 0.05) researchHypotheses.push("investigate_prediction_calibration");
  if (Array.isArray(actual?.anomalies) && actual.anomalies.length > 0) researchHypotheses.push("investigate_execution_anomalies");
  if (actual?.slippageRatio !== undefined && finiteOrNull(actual.slippageRatio, "actual.slippageRatio") > 0) researchHypotheses.push("revalidate_slippage_assumptions");
  const state = !snapshot.reproducible ? REVIEW_STATES.NOT_REPRODUCIBLE : missingActualFields.length > 0 ? REVIEW_STATES.PARTIAL : REVIEW_STATES.COMPLETE;
  return Object.freeze({
    reviewId,
    tradeId: snapshot.tradeId,
    snapshotId: snapshot.snapshotId,
    snapshotHash: snapshot.snapshotHash,
    reviewedAt: clock().toISOString(),
    state,
    reproducible: snapshot.reproducible && missingActualFields.length === 0,
    missingSnapshotFields: [...snapshot.missingFields],
    missingActualFields,
    predictedReturn,
    actualReturn,
    predictionError,
    totalCosts,
    fills: structuredClone(actual?.fills ?? []),
    positionTimeline: structuredClone(actual?.positionTimeline ?? []),
    anomalies: structuredClone(actual?.anomalies ?? []),
    conclusion,
    researchHypotheses: [...new Set(researchHypotheses)],
    productionChangeAuthorized: false
  });
}

class TradeReviewRegistry {
  constructor({ auditLog, store = null, clock = () => new Date() } = {}) {
    if (!auditLog || typeof auditLog.append !== "function") throw new TradeReviewError("auditLog is required");
    this.auditLog = auditLog;
    this.store = store;
    this.clock = clock;
    const saved = store?.read() ?? { snapshots: [], reviews: [] };
    if (!Array.isArray(saved.snapshots) || !Array.isArray(saved.reviews)) throw new TradeReviewError("Persisted trade review state must include snapshots and reviews arrays");
    this.snapshots = new Map(saved.snapshots.map((entry) => [entry.snapshotId, entry]));
    this.reviews = new Map(saved.reviews.map((entry) => [entry.reviewId, entry]));
  }

  capture(input) {
    const snapshot = createDecisionSnapshot(input, { clock: this.clock });
    const existing = this.snapshots.get(snapshot.snapshotId);
    if (existing) {
      if (existing.snapshotHash !== snapshot.snapshotHash) throw new TradeReviewError("snapshotId reused with different decision data");
      return structuredClone(existing);
    }
    this.snapshots.set(snapshot.snapshotId, snapshot);
    this.#persist();
    this.auditLog.append({ eventType: "DECISION_SNAPSHOT_CAPTURED", actorRole: "MONITORING_SYSTEM", entityType: "TRADE", entityId: snapshot.tradeId, payload: { snapshotId: snapshot.snapshotId, snapshotHash: snapshot.snapshotHash, reproducible: snapshot.reproducible, missingFields: snapshot.missingFields } });
    return structuredClone(snapshot);
  }

  review({ reviewId, snapshotId, actual, conclusion = null }) {
    const snapshot = this.snapshots.get(snapshotId);
    if (!snapshot) throw new TradeReviewError("Unknown decision snapshot");
    const review = reviewTrade({ reviewId, snapshot, actual, conclusion }, { clock: this.clock });
    const existing = this.reviews.get(reviewId);
    if (existing) {
      if (JSON.stringify(canonicalize(existing)) !== JSON.stringify(canonicalize(review))) throw new TradeReviewError("reviewId reused with different review data");
      return structuredClone(existing);
    }
    this.reviews.set(review.reviewId, review);
    this.#persist();
    this.auditLog.append({ eventType: "TRADE_REVIEW_COMPLETED", actorRole: "REVIEW_SYSTEM", entityType: "TRADE", entityId: review.tradeId, payload: review });
    return structuredClone(review);
  }

  getSnapshot(snapshotId) {
    const snapshot = this.snapshots.get(snapshotId);
    return snapshot ? structuredClone(snapshot) : null;
  }

  getReview(reviewId) {
    const review = this.reviews.get(reviewId);
    return review ? structuredClone(review) : null;
  }

  #persist() {
    this.store?.write({ snapshots: [...this.snapshots.values()], reviews: [...this.reviews.values()] });
  }
}

export { REQUIRED_SNAPSHOT_FIELDS, REVIEW_STATES, TradeReviewError, TradeReviewRegistry, createDecisionSnapshot, reviewTrade };
