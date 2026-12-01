import { randomUUID } from "node:crypto";
import { EVIDENCE_STATUS, VERIFICATION_SCOPE } from "./evidence.js";
import { deriveStructuredIssuerEventKey } from "./issuer_event_key.js";

const NEWS_EVENT_VERIFICATION_VERSION = "1.0.0";
const NEWS_SOURCE_TYPES = new Set(["PUBLIC_FINANCE_NEWS", "PUBLIC_NEWS_RSS"]);

class NewsEventVerificationError extends Error {
  constructor(message) {
    super(message);
    this.name = "NewsEventVerificationError";
  }
}

function isOfficialEventAnchor(record) {
  return (record.sourceType === "EXCHANGE_DISCLOSURE" && record.status === EVIDENCE_STATUS.VERIFIED && record.verification?.verificationScope === VERIFICATION_SCOPE.OFFICIAL_DISCLOSURE_CONTENT)
    || (record.sourceType === "FINANCIAL_REPORT" && record.status === EVIDENCE_STATUS.VERIFIED && record.verification?.verificationScope === VERIFICATION_SCOPE.FINANCIAL_NUMERIC_FIELDS);
}

function eventTimeDistance(left, right) {
  return Math.abs(new Date(left.publishedAt).valueOf() - new Date(right.publishedAt).valueOf());
}

class NewsOfficialEventVerifier {
  constructor({ evidenceRegistry, store, auditLog, clock = () => new Date(), maxEventDistanceMs = 14 * 24 * 60 * 60 * 1000 } = {}) {
    if (!evidenceRegistry || typeof evidenceRegistry.list !== "function" || typeof evidenceRegistry.verify !== "function") throw new NewsEventVerificationError("evidenceRegistry is required");
    if (!store || typeof store.read !== "function" || typeof store.write !== "function" || !Array.isArray(store.read())) throw new NewsEventVerificationError("store must contain an array");
    if (!auditLog || typeof auditLog.append !== "function") throw new NewsEventVerificationError("auditLog is required");
    if (!Number.isSafeInteger(maxEventDistanceMs) || maxEventDistanceMs <= 0) throw new NewsEventVerificationError("maxEventDistanceMs must be a positive integer");
    this.evidenceRegistry = evidenceRegistry;
    this.store = store;
    this.auditLog = auditLog;
    this.clock = clock;
    this.maxEventDistanceMs = maxEventDistanceMs;
  }

  verifySymbol(symbol, { limit = 100 } = {}) {
    if (!/^\d{6}$/u.test(symbol ?? "")) throw new NewsEventVerificationError("symbol must be a six-digit A-share code");
    if (!Number.isSafeInteger(limit) || limit <= 0) throw new NewsEventVerificationError("limit must be a positive integer");
    const records = this.evidenceRegistry.list({ symbol });
    const anchors = records.filter(isOfficialEventAnchor).map((record) => ({ record, eventKey: deriveStructuredIssuerEventKey(record) })).filter((entry) => entry.eventKey);
    const newsRecords = records.filter((record) => NEWS_SOURCE_TYPES.has(record.sourceType) && record.status !== EVIDENCE_STATUS.REJECTED)
      .map((record) => ({ record, eventKey: deriveStructuredIssuerEventKey(record) }))
      .filter((entry) => entry.eventKey)
      .sort((left, right) => new Date(right.record.publishedAt) - new Date(left.record.publishedAt))
      .slice(0, limit);
    const results = [];
    for (const { record, eventKey } of newsRecords) {
      const matchedAnchors = anchors.filter((anchor) => anchor.eventKey === eventKey && eventTimeDistance(record, anchor.record) <= this.maxEventDistanceMs);
      const alreadyMatched = record.status === EVIDENCE_STATUS.VERIFIED && record.verification?.verificationScope === VERIFICATION_SCOPE.NEWS_OFFICIAL_EVENT_MATCH;
      if (alreadyMatched) {
        results.push({ newsEvidenceId: record.evidenceId, eventKey, status: "ALREADY_MATCHED", officialEvidenceIds: record.verification.independentEvidenceIds ?? [] });
        continue;
      }
      if (matchedAnchors.length === 0) {
        results.push({ newsEvidenceId: record.evidenceId, eventKey, status: "UNMATCHED", officialEvidenceIds: [] });
        continue;
      }
      const officialEvidenceIds = [...new Set(matchedAnchors.map((anchor) => anchor.record.evidenceId))];
      this.evidenceRegistry.verify(record.evidenceId, {
        status: EVIDENCE_STATUS.VERIFIED,
        verifierRole: "NEWS_OFFICIAL_EVENT_VERIFIER",
        verificationScope: VERIFICATION_SCOPE.NEWS_OFFICIAL_EVENT_MATCH,
        verificationNote: `The issuer, structured event type, reporting year, and publication window matched strongly verified official evidence under verifier ${NEWS_EVENT_VERIFICATION_VERSION}. This verifies event existence only, not every media claim, number, opinion, or causal interpretation.`,
        independentEvidenceIds: officialEvidenceIds
      });
      results.push({ newsEvidenceId: record.evidenceId, eventKey, status: "MATCHED", officialEvidenceIds });
    }
    const matched = results.filter((result) => ["MATCHED", "ALREADY_MATCHED"].includes(result.status)).length;
    const report = {
      verificationId: randomUUID(),
      verificationVersion: NEWS_EVENT_VERIFICATION_VERSION,
      symbol,
      status: "COMPLETE",
      summary: { selected: results.length, matched, unmatched: results.length - matched, coverageRate: results.length === 0 ? 0 : matched / results.length, anchorCount: anchors.length },
      results,
      completedAt: this.clock().toISOString()
    };
    this.store.write([...this.store.read(), report]);
    this.auditLog.append({ eventType: "NEWS_OFFICIAL_EVENT_VERIFICATION_COMPLETED", actorRole: "DATA_VERIFICATION_SYSTEM", entityType: "NEWS_EVENT_VERIFICATION", entityId: report.verificationId, payload: { verificationVersion: report.verificationVersion, symbol, status: report.status, summary: report.summary, tradeAuthorization: false } });
    return structuredClone(report);
  }
}

export { NEWS_EVENT_VERIFICATION_VERSION, NEWS_SOURCE_TYPES, NewsEventVerificationError, NewsOfficialEventVerifier, eventTimeDistance, isOfficialEventAnchor };
