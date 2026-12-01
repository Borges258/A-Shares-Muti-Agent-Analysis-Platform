import { createHash, randomUUID } from "node:crypto";
import { hashSnapshot } from "../storage/snapshot_integrity.js";

const EVIDENCE_STATUS = Object.freeze({
  PENDING: "PENDING",
  VERIFIED: "VERIFIED",
  REJECTED: "REJECTED"
});

const EVENT_STATUS = Object.freeze({
  NEW: "NEW",
  DEVELOPING: "DEVELOPING",
  CLARIFIED: "CLARIFIED",
  REALIZED: "REALIZED",
  PRICED_IN: "PRICED_IN",
  EXPIRED: "EXPIRED",
  INVALIDATED: "INVALIDATED"
});

const VERIFICATION_SCOPE = Object.freeze({
  GENERAL: "GENERAL",
  OFFICIAL_LISTING: "OFFICIAL_LISTING",
  DISCLOSURE_LISTING_MATCH: "DISCLOSURE_LISTING_MATCH",
  OFFICIAL_DISCLOSURE_CONTENT: "OFFICIAL_DISCLOSURE_CONTENT",
  FINANCIAL_REPORT_EXISTENCE: "FINANCIAL_REPORT_EXISTENCE",
  NEWS_OFFICIAL_EVENT_MATCH: "NEWS_OFFICIAL_EVENT_MATCH",
  FULL_CONTENT: "FULL_CONTENT",
  FINANCIAL_NUMERIC_FIELDS: "FINANCIAL_NUMERIC_FIELDS"
});

const TRADE_USABLE_SCOPES = new Set([
  VERIFICATION_SCOPE.GENERAL,
  VERIFICATION_SCOPE.FULL_CONTENT,
  VERIFICATION_SCOPE.OFFICIAL_DISCLOSURE_CONTENT,
  VERIFICATION_SCOPE.FINANCIAL_NUMERIC_FIELDS
]);

class EvidenceError extends Error {
  constructor(message) {
    super(message);
    this.name = "EvidenceError";
  }
}

function requireText(value, field) {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new EvidenceError(`${field} is required`);
  }
}

function parseDate(value, field) {
  const date = new Date(value);
  if (Number.isNaN(date.valueOf())) {
    throw new EvidenceError(`${field} must be a valid date`);
  }
  return date;
}

function normalizeContent(content) {
  requireText(content, "content");
  return content.replace(/\s+/g, " ").trim().toLowerCase();
}

function fingerprintContent(content) {
  return createHash("sha256").update(normalizeContent(content)).digest("hex");
}

function clone(value) {
  return structuredClone(value);
}

function evidenceUsability(record, now = new Date()) {
  const reasons = [];
  const time = new Date(now).valueOf();
  if (!record) return { usable: false, reasons: ["missing_evidence"] };
  if (!Number.isFinite(time)) return { usable: false, reasons: ["invalid_evaluation_time"] };
  if (record.status !== EVIDENCE_STATUS.VERIFIED) reasons.push("not_verified");
  if (!TRADE_USABLE_SCOPES.has(record.verification?.verificationScope)) reasons.push("verification_scope_not_trade_usable");
  for (const field of ["publishedAt", "collectedAt"]) {
    const timestamp = new Date(record[field] ?? NaN).valueOf();
    if (!Number.isFinite(timestamp) || timestamp > time) reasons.push(`invalid_or_future_${field}`);
  }
  if ([EVENT_STATUS.EXPIRED, EVENT_STATUS.INVALIDATED, EVENT_STATUS.PRICED_IN].includes(record.eventStatus)) reasons.push("event_not_actionable");
  if (record.expiresAt !== null && record.expiresAt !== undefined && !(new Date(record.expiresAt).valueOf() > time)) reasons.push("evidence_expired_or_invalid");
  if (record.contradicts?.length > 0) reasons.push("unresolved_contradicting_evidence");
  return { usable: reasons.length === 0, reasons };
}

class EvidenceRegistry {
  #records = new Map();
  #fingerprints = new Map();
  #sourceFingerprints = new Map();
  #clock;

  constructor(clock = () => new Date(), { store = null } = {}) {
    this.#clock = clock;
    this.store = store;
    if (store) {
      const saved = store.read();
      if (!Array.isArray(saved)) throw new EvidenceError("Persisted evidence must be an array");
      for (const record of saved) {
        this.#records.set(record.evidenceId, Object.freeze(record));
        if (!record.duplicateOf) this.#fingerprints.set(record.contentFingerprint, record.evidenceId);
        this.#sourceFingerprints.set(this.#sourceFingerprintKey(record.sourceId, record.canonicalUrl, record.contentFingerprint), record.evidenceId);
      }
    }
  }

  ingest({
    sourceId,
    sourceType,
    canonicalUrl,
    publishedAt,
    collectedAt,
    content,
    symbol = null,
    supports = [],
    contradicts = [],
    parentEvidenceId = null,
    metadata = {}
  }) {
    for (const [field, value] of Object.entries({ sourceId, sourceType, canonicalUrl })) {
      requireText(value, field);
    }
    const published = parseDate(publishedAt, "publishedAt");
    const collected = parseDate(collectedAt, "collectedAt");
    if (collected < published) {
      throw new EvidenceError("collectedAt cannot be earlier than publishedAt");
    }
    const fingerprint = fingerprintContent(content);
    const duplicateOf = this.#fingerprints.get(fingerprint) ?? null;
    const sourceFingerprintKey = this.#sourceFingerprintKey(sourceId, canonicalUrl, fingerprint);
    const existingId = this.#sourceFingerprints.get(sourceFingerprintKey);
    if (existingId) {
      const existing = this.#records.get(existingId);
      if (existing.symbol !== symbol) throw new EvidenceError("Existing source evidence cannot change its symbol");
      const nextMetadata = { ...(existing.metadata ?? {}), ...clone(metadata) };
      const changed = hashSnapshot(nextMetadata) !== hashSnapshot(existing.metadata ?? {}) || existing.publishedAt !== published.toISOString();
      const updated = Object.freeze({ ...existing, publishedAt: published.toISOString(), collectedAt: collected.toISOString(), metadata: nextMetadata,
        ...(changed && existing.status === EVIDENCE_STATUS.VERIFIED ? { status: EVIDENCE_STATUS.PENDING, verification: null, expiresAt: null, verificationInvalidatedReason: "source_payload_changed" } : {}) });
      this.#records.set(existingId, updated);
      try {
        this.store?.write([...this.#records.values()]);
      } catch (error) {
        this.#records.set(existingId, existing);
        throw new EvidenceError(`Existing evidence refresh was not persisted: ${error.message}`);
      }
      return clone(updated);
    }
    const evidenceId = randomUUID();
    const record = Object.freeze({
      evidenceId,
      sourceId,
      sourceType,
      canonicalUrl,
      publishedAt: published.toISOString(),
      collectedAt: collected.toISOString(),
      content,
      contentFingerprint: fingerprint,
      symbol,
      supports: [...supports],
      contradicts: [...contradicts],
      parentEvidenceId,
      metadata: clone(metadata),
      duplicateOf,
      status: EVIDENCE_STATUS.PENDING,
      eventStatus: EVENT_STATUS.NEW,
      expiresAt: null,
      verification: null,
      createdAt: this.#clock().toISOString()
    });
    this.#records.set(evidenceId, record);
    this.#sourceFingerprints.set(sourceFingerprintKey, evidenceId);
    if (!duplicateOf) {
      this.#fingerprints.set(fingerprint, evidenceId);
    }
    try {
      this.store?.write([...this.#records.values()]);
    } catch (error) {
      this.#records.delete(evidenceId);
      this.#sourceFingerprints.delete(sourceFingerprintKey);
      if (!duplicateOf) this.#fingerprints.delete(fingerprint);
      throw new EvidenceError(`Evidence was not persisted: ${error.message}`);
    }
    return clone(record);
  }

  verify(evidenceId, {
    status,
    verifierRole,
    verificationNote,
    verificationScope = VERIFICATION_SCOPE.GENERAL,
    independentEvidenceIds = [],
    expiresAt = null,
    eventStatus = EVENT_STATUS.NEW
  }) {
    const current = this.#records.get(evidenceId);
    if (!current) {
      throw new EvidenceError(`Unknown evidence: ${evidenceId}`);
    }
    if (!Object.values(EVIDENCE_STATUS).includes(status)) {
      throw new EvidenceError(`Unknown evidence status: ${status}`);
    }
    requireText(verifierRole, "verifierRole");
    requireText(verificationNote, "verificationNote");
    if (!Object.values(VERIFICATION_SCOPE).includes(verificationScope)) {
      throw new EvidenceError(`Unknown verification scope: ${verificationScope}`);
    }
    if (status === EVIDENCE_STATUS.VERIFIED && independentEvidenceIds.length === 0 && current.sourceType !== "EXCHANGE_DISCLOSURE") {
      throw new EvidenceError("Verified non-official evidence requires independent evidence IDs");
    }
    if (!Object.values(EVENT_STATUS).includes(eventStatus)) {
      throw new EvidenceError(`Unknown event status: ${eventStatus}`);
    }
    const expiry = expiresAt === null ? null : parseDate(expiresAt, "expiresAt").toISOString();
    const updated = Object.freeze({
      ...current,
      status,
      eventStatus,
      expiresAt: expiry,
      verification: Object.freeze({ verifierRole, verificationNote, verificationScope, independentEvidenceIds: [...independentEvidenceIds], verifiedAt: this.#clock().toISOString() })
    });
    this.#records.set(evidenceId, updated);
    try {
      this.store?.write([...this.#records.values()]);
    } catch (error) {
      this.#records.set(evidenceId, current);
      throw new EvidenceError(`Evidence verification was not persisted: ${error.message}`);
    }
    return clone(updated);
  }

  get(evidenceId) {
    const record = this.#records.get(evidenceId);
    return record ? clone(record) : null;
  }

  isUsable(evidenceId, now = this.#clock()) {
    return evidenceUsability(this.#records.get(evidenceId), now).usable;
  }

  list({ symbol, sourceType, status } = {}) {
    return [...this.#records.values()]
      .filter((record) => (!symbol || record.symbol === symbol)
        && (!sourceType || record.sourceType === sourceType)
        && (!status || record.status === status))
      .map(clone);
  }

  #sourceFingerprintKey(sourceId, canonicalUrl, fingerprint) {
    return `${sourceId}\u0000${canonicalUrl}\u0000${fingerprint}`;
  }
}

export { EVIDENCE_STATUS, EVENT_STATUS, EvidenceError, EvidenceRegistry, TRADE_USABLE_SCOPES, VERIFICATION_SCOPE, evidenceUsability, fingerprintContent };
