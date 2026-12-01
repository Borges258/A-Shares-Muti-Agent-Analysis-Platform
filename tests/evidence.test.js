import test from "node:test";
import assert from "node:assert/strict";
import { EVIDENCE_STATUS, EVENT_STATUS, EvidenceError, EvidenceRegistry, VERIFICATION_SCOPE } from "../data/evidence.js";

const baseEvidence = {
  sourceId: "source-a",
  sourceType: "NEWS",
  canonicalUrl: "https://example.test/a",
  publishedAt: "2026-01-01T00:00:00Z",
  collectedAt: "2026-01-01T00:01:00Z",
  content: "Company announces a new order.",
  symbol: "600000"
};

test("evidence registry identifies reposts by content fingerprint", () => {
  const registry = new EvidenceRegistry(() => new Date("2026-01-01T00:02:00Z"));
  const original = registry.ingest(baseEvidence);
  const repost = registry.ingest({ ...baseEvidence, sourceId: "source-b", canonicalUrl: "https://example.test/b", content: "  COMPANY announces a new order. " });
  assert.equal(original.duplicateOf, null);
  assert.equal(repost.duplicateOf, original.evidenceId);
});

test("unverified and expired evidence cannot be used for trading", () => {
  const registry = new EvidenceRegistry(() => new Date("2026-01-01T00:02:00Z"));
  const record = registry.ingest(baseEvidence);
  assert.equal(registry.isUsable(record.evidenceId), false);
  const verified = registry.verify(record.evidenceId, {
    status: EVIDENCE_STATUS.VERIFIED,
    verifierRole: "INDEPENDENT_RISK",
    verificationNote: "Confirmed by an independent filing.",
    independentEvidenceIds: ["filing-001"],
    expiresAt: "2026-01-01T00:03:00Z",
    eventStatus: EVENT_STATUS.NEW
  });
  assert.equal(verified.status, EVIDENCE_STATUS.VERIFIED);
  assert.equal(registry.isUsable(record.evidenceId, new Date("2026-01-01T00:02:30Z")), true);
  assert.equal(registry.isUsable(record.evidenceId, new Date("2026-01-01T00:04:00Z")), false);
});

test("non-official evidence cannot be verified without independent evidence", () => {
  const registry = new EvidenceRegistry();
  const record = registry.ingest(baseEvidence);
  assert.throws(() => registry.verify(record.evidenceId, {
    status: EVIDENCE_STATUS.VERIFIED,
    verifierRole: "INDEPENDENT_RISK",
    verificationNote: "Looks plausible."
  }), EvidenceError);
});

test("limited-scope verification is auditable but not trade-usable", () => {
  const registry = new EvidenceRegistry();
  const record = registry.ingest({ ...baseEvidence, sourceType: "FINANCIAL_REPORT" });
  const verified = registry.verify(record.evidenceId, {
    status: EVIDENCE_STATUS.VERIFIED,
    verifierRole: "FINANCIAL_REPORT_CROSS_VERIFIER",
    verificationScope: VERIFICATION_SCOPE.FINANCIAL_REPORT_EXISTENCE,
    verificationNote: "Official report exists but numeric fields were not reconciled.",
    independentEvidenceIds: ["official-report"]
  });
  assert.equal(verified.status, EVIDENCE_STATUS.VERIFIED);
  assert.equal(registry.isUsable(record.evidenceId), false);
});

test("legacy verified evidence without a scope fails closed after restore", () => {
  const source = new EvidenceRegistry();
  const record = source.ingest(baseEvidence);
  source.verify(record.evidenceId, {
    status: EVIDENCE_STATUS.VERIFIED,
    verifierRole: "INDEPENDENT_RISK",
    verificationNote: "Legacy verification.",
    independentEvidenceIds: ["filing-001"]
  });
  const persisted = source.list();
  delete persisted[0].verification.verificationScope;
  const restored = new EvidenceRegistry(() => new Date(), { store: { read: () => persisted, write: () => {} } });
  assert.equal(restored.isUsable(record.evidenceId), false);
});

test("recollecting the same source item is idempotent and enriches metadata", () => {
  const registry = new EvidenceRegistry();
  const first = registry.ingest(baseEvidence);
  const repeated = registry.ingest({ ...baseEvidence, metadata: { reportDate: "2026-01-01" } });
  assert.equal(repeated.evidenceId, first.evidenceId);
  assert.equal(registry.list().length, 1);
  assert.equal(registry.get(first.evidenceId).metadata.reportDate, "2026-01-01");
});
