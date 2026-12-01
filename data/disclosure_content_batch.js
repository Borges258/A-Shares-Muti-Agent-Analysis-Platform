import { randomUUID } from "node:crypto";
import { VERIFICATION_SCOPE } from "./evidence.js";
import { normalizeDisclosureTitle } from "./disclosure_verifier.js";

const DISCLOSURE_CONTENT_BATCH_VERSION = "1.2.0";
const SOURCE_PRIORITY = Object.freeze({ cninfo: 0, bse: 1, szse: 1, sse: 2 });

class DisclosureContentBatchError extends Error {
  constructor(message) {
    super(message);
    this.name = "DisclosureContentBatchError";
  }
}

function isAlreadyVerified(record) {
  return record.status === "VERIFIED" && record.verification?.verificationScope === VERIFICATION_SCOPE.OFFICIAL_DISCLOSURE_CONTENT;
}

function disclosureRefreshWindow(record, paddingDays = 3) {
  if (!Number.isSafeInteger(paddingDays) || paddingDays <= 0) throw new DisclosureContentBatchError("paddingDays must be a positive integer");
  const center = new Date(record?.publishedAt ?? "");
  if (Number.isNaN(center.valueOf())) throw new DisclosureContentBatchError("Disclosure has no valid publication date");
  const dayMs = 24 * 60 * 60 * 1000;
  return {
    startDate: new Date(center.valueOf() - paddingDays * dayMs).toISOString().slice(0, 10),
    endDate: new Date(center.valueOf() + paddingDays * dayMs).toISOString().slice(0, 10)
  };
}

function selectDisclosureGroups(records, { symbol, limit }) {
  if (!/^\d{6}$/u.test(symbol ?? "")) throw new DisclosureContentBatchError("symbol must be a six-digit A-share code");
  if (!Number.isSafeInteger(limit) || limit <= 0) throw new DisclosureContentBatchError("limit must be a positive integer");
  const groups = new Map();
  for (const record of records
    .filter((entry) => entry.symbol === symbol && entry.sourceType === "EXCHANGE_DISCLOSURE")
    .sort((left, right) => new Date(right.publishedAt) - new Date(left.publishedAt) || left.evidenceId.localeCompare(right.evidenceId))) {
    const key = normalizeDisclosureTitle(record.metadata?.title ?? record.content);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(record);
  }
  return [...groups.values()].slice(0, limit);
}

function orderDisclosureCandidates(records, archivedIds = new Set()) {
  return [...records].sort((left, right) => Number(!isAlreadyVerified(left)) - Number(!isAlreadyVerified(right))
    || Number(!archivedIds.has(left.evidenceId)) - Number(!archivedIds.has(right.evidenceId))
    || (SOURCE_PRIORITY[left.sourceId] ?? 99) - (SOURCE_PRIORITY[right.sourceId] ?? 99)
    || new Date(right.publishedAt) - new Date(left.publishedAt)
    || left.evidenceId.localeCompare(right.evidenceId));
}

function summarizeDisclosureResults(results, { documentLimit, documentsAttempted }) {
  const matched = results.filter((result) => result.status === "MATCHED").length;
  const alreadyMatched = results.filter((result) => result.status === "ALREADY_MATCHED").length;
  const covered = matched + alreadyMatched;
  return {
    selected: results.length,
    covered,
    coverageRate: results.length === 0 ? 0 : covered / results.length,
    matched,
    alreadyMatched,
    failed: results.filter((result) => result.status === "FAILED").length,
    limitReached: results.filter((result) => result.status === "LIMIT_REACHED").length,
    documentsAttempted,
    documentLimit
  };
}

class DisclosureContentVerificationBatch {
  constructor({ evidenceRegistry, officialDocumentArchive, officialDocumentText, disclosureContentVerifier, officialEvidenceRefresher = null, archiveManifestStore, auditLog, clock = () => new Date() } = {}) {
    if (!evidenceRegistry || typeof evidenceRegistry.list !== "function") throw new DisclosureContentBatchError("evidenceRegistry is required");
    if (!officialDocumentArchive || typeof officialDocumentArchive.archive !== "function") throw new DisclosureContentBatchError("officialDocumentArchive is required");
    if (!officialDocumentText || typeof officialDocumentText.extract !== "function") throw new DisclosureContentBatchError("officialDocumentText is required");
    if (!disclosureContentVerifier || typeof disclosureContentVerifier.verify !== "function") throw new DisclosureContentBatchError("disclosureContentVerifier is required");
    if (officialEvidenceRefresher !== null && typeof officialEvidenceRefresher !== "function") throw new DisclosureContentBatchError("officialEvidenceRefresher must be a function");
    if (!archiveManifestStore || typeof archiveManifestStore.read !== "function") throw new DisclosureContentBatchError("archiveManifestStore is required");
    if (!auditLog || typeof auditLog.append !== "function") throw new DisclosureContentBatchError("auditLog is required");
    this.evidenceRegistry = evidenceRegistry;
    this.officialDocumentArchive = officialDocumentArchive;
    this.officialDocumentText = officialDocumentText;
    this.disclosureContentVerifier = disclosureContentVerifier;
    this.officialEvidenceRefresher = officialEvidenceRefresher;
    this.archiveManifestStore = archiveManifestStore;
    this.auditLog = auditLog;
    this.clock = clock;
  }

  async run({ symbol, limit = 10, maxDocuments = limit } = {}) {
    if (!Number.isSafeInteger(maxDocuments) || maxDocuments <= 0) throw new DisclosureContentBatchError("maxDocuments must be a positive integer");
    const selectedGroups = selectDisclosureGroups(this.evidenceRegistry.list(), { symbol, limit });
    const manifest = this.archiveManifestStore.read();
    if (!Array.isArray(manifest)) throw new DisclosureContentBatchError("Official document manifest must contain an array");
    const archivedIds = new Set(manifest.map((entry) => entry.sourceEvidenceId));
    const archivedHashes = new Map(manifest.map((entry) => [entry.sourceEvidenceId, entry.sha256]));
    const attemptedDocumentHashes = new Set();
    const results = [];
    let documentsAttempted = 0;
    for (const candidates of selectedGroups) {
      let ordered = orderDisclosureCandidates(candidates, archivedIds);
      const title = candidates[0].metadata?.title ?? candidates[0].content;
      const normalizedTitle = normalizeDisclosureTitle(title);
      const existing = ordered.find(isAlreadyVerified);
      if (existing) {
        results.push({ title, status: "ALREADY_MATCHED", officialEvidenceId: existing.evidenceId, verificationId: null, attempts: [] });
        continue;
      }
      const attempts = [];
      if (this.officialEvidenceRefresher && !ordered.some((candidate) => candidate.sourceId === "cninfo") && !ordered.some((candidate) => archivedIds.has(candidate.evidenceId))) {
        const window = disclosureRefreshWindow(candidates[0]);
        try {
          const refresh = await this.officialEvidenceRefresher(candidates[0], window);
          attempts.push({ officialEvidenceId: null, sourceId: "cninfo", stage: "official_refresh", status: refresh?.status ?? "COMPLETE", recordCount: refresh?.records?.length ?? refresh?.recordCount ?? 0, window });
          const refreshed = this.evidenceRegistry.list({ symbol, sourceType: "EXCHANGE_DISCLOSURE" })
            .filter((record) => normalizeDisclosureTitle(record.metadata?.title ?? record.content) === normalizedTitle);
          ordered = orderDisclosureCandidates([...new Map([...ordered, ...refreshed].map((record) => [record.evidenceId, record])).values()], archivedIds);
        } catch (error) {
          attempts.push({ officialEvidenceId: null, sourceId: "cninfo", stage: "official_refresh", status: "FAILED", message: error.message, window });
        }
      }
      let matched = null;
      let budgetBlocked = false;
      for (const candidate of ordered) {
        const knownHash = archivedHashes.get(candidate.evidenceId);
        if (knownHash && attemptedDocumentHashes.has(knownHash)) {
          attempts.push({ officialEvidenceId: candidate.evidenceId, sourceId: candidate.sourceId, stage: "document_deduplication", status: "SKIPPED_DUPLICATE_DOCUMENT", documentSha256: knownHash });
          continue;
        }
        if (documentsAttempted >= maxDocuments) {
          budgetBlocked = true;
          break;
        }
        documentsAttempted += 1;
        try {
          const archiveEntry = await this.officialDocumentArchive.archive(candidate);
          if (archiveEntry.sha256 && attemptedDocumentHashes.has(archiveEntry.sha256)) {
            attempts.push({ officialEvidenceId: candidate.evidenceId, sourceId: candidate.sourceId, stage: "document_deduplication", status: "SKIPPED_DUPLICATE_DOCUMENT", documentSha256: archiveEntry.sha256 });
            continue;
          }
          if (archiveEntry.sha256) attemptedDocumentHashes.add(archiveEntry.sha256);
          const extractionEntry = await this.officialDocumentText.extract(archiveEntry);
          const verification = this.disclosureContentVerifier.verify({ officialEvidenceId: candidate.evidenceId, extractionEntry });
          attempts.push({ officialEvidenceId: candidate.evidenceId, sourceId: candidate.sourceId, status: verification.status, verificationId: verification.verificationId });
          if (verification.status === "MATCHED") {
            matched = verification;
            break;
          }
        } catch (error) {
          attempts.push({ officialEvidenceId: candidate.evidenceId, sourceId: candidate.sourceId, status: "FAILED", message: error.message });
        }
      }
      const status = matched ? "MATCHED" : budgetBlocked ? "LIMIT_REACHED" : "FAILED";
      results.push({ title, status, reason: matched ? null : status === "LIMIT_REACHED" ? "document_limit_reached" : "all_official_disclosure_candidates_failed", verificationId: matched?.verificationId ?? null, officialEvidenceId: matched?.officialEvidenceId ?? null, attempts });
    }
    const summary = summarizeDisclosureResults(results, { documentLimit: maxDocuments, documentsAttempted });
    const status = summary.selected === 0 ? "EMPTY" : summary.covered === summary.selected ? "COMPLETE" : summary.covered > 0 ? "PARTIAL" : "FAILED";
    const report = {
      batchId: randomUUID(),
      batchVersion: DISCLOSURE_CONTENT_BATCH_VERSION,
      status,
      symbol,
      filters: { limit, maxDocuments },
      summary,
      results,
      completedAt: this.clock().toISOString()
    };
    this.auditLog.append({
      eventType: "DISCLOSURE_CONTENT_VERIFICATION_BATCH_COMPLETED",
      actorRole: "DATA_VERIFICATION_SYSTEM",
      entityType: "DISCLOSURE_CONTENT_VERIFICATION_BATCH",
      entityId: report.batchId,
      payload: { batchVersion: report.batchVersion, symbol, status, filters: report.filters, summary }
    });
    return structuredClone(report);
  }
}

export { DISCLOSURE_CONTENT_BATCH_VERSION, DisclosureContentBatchError, DisclosureContentVerificationBatch, disclosureRefreshWindow, orderDisclosureCandidates, selectDisclosureGroups, summarizeDisclosureResults };
