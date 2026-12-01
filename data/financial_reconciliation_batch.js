import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { VERIFICATION_SCOPE } from "./evidence.js";
import { normalizeDisclosureTitle } from "./disclosure_verifier.js";
import { officialReportMatchesFinancial, RECONCILIATION_VERSION } from "./financial_reconciler.js";

const BATCH_VERSION = "1.1.0";
const REPORT_RESULT_STATUS = Object.freeze({
  MATCHED: "MATCHED",
  ALREADY_MATCHED: "ALREADY_MATCHED",
  MISMATCH: "MISMATCH",
  INCOMPLETE: "INCOMPLETE",
  MISSING_OFFICIAL: "MISSING_OFFICIAL",
  FAILED: "FAILED"
});
const OFFICIAL_SOURCE_PRIORITY = Object.freeze({ cninfo: 0, bse: 1, szse: 1, sse: 2, "official-exchange-disclosure": 3 });

class FinancialReconciliationBatchError extends Error {
  constructor(message) {
    super(message);
    this.name = "FinancialReconciliationBatchError";
  }
}

function parseOptionalDate(value, field) {
  if (value === null || value === undefined || value === "") return null;
  const date = new Date(value);
  if (Number.isNaN(date.valueOf())) throw new FinancialReconciliationBatchError(`${field} must be a valid date`);
  return date;
}

function reportDate(record) {
  return record?.metadata?.reportDate ?? record?.publishedAt ?? null;
}

function financialReportDisclosureWindow(record, paddingDays = 7) {
  if (!Number.isSafeInteger(paddingDays) || paddingDays <= 0) throw new FinancialReconciliationBatchError("paddingDays must be a positive integer");
  const sourceValue = record?.metadata?.noticeDate ?? record?.publishedAt ?? "";
  const calendarDate = typeof sourceValue === "string" ? sourceValue.match(/^\d{4}-\d{2}-\d{2}/u)?.[0] : null;
  const center = new Date(calendarDate ? `${calendarDate}T12:00:00.000Z` : sourceValue);
  if (Number.isNaN(center.valueOf())) throw new FinancialReconciliationBatchError("Financial report has no valid disclosure date");
  const dayMs = 24 * 60 * 60 * 1000;
  return {
    startDate: new Date(center.valueOf() - paddingDays * dayMs).toISOString().slice(0, 10),
    endDate: new Date(center.valueOf() + paddingDays * dayMs).toISOString().slice(0, 10)
  };
}

function officialCandidatePriority(record) {
  const title = String(record?.metadata?.title ?? record?.content ?? "");
  const normalizedTitle = normalizeDisclosureTitle(title);
  let priority = 0;
  if (/披露提示|提示性公告/u.test(title)) priority += 200;
  if (/摘要/u.test(title)) priority += 100;
  if (/英文|english/iu.test(title)) priority += 50;
  if (/修订|更正/u.test(title)) priority -= 10;
  if (/(?:年度报告|半年度报告|第一季度报告|一季度报告|第三季度报告|三季度报告)(?:全文)?(?:修订版|修订稿|更正后)?$/u.test(normalizedTitle) && !/摘要|披露提示|提示性公告/u.test(title)) priority -= 100;
  return priority;
}

function sortOfficialCandidates(records) {
  return [...records].sort((left, right) => officialCandidatePriority(left) - officialCandidatePriority(right)
    || (OFFICIAL_SOURCE_PRIORITY[left.sourceId] ?? 99) - (OFFICIAL_SOURCE_PRIORITY[right.sourceId] ?? 99)
    || new Date(right.publishedAt ?? 0) - new Date(left.publishedAt ?? 0)
    || left.evidenceId.localeCompare(right.evidenceId));
}

function selectFinancialEvidence(records, { symbols = [], financialEvidenceIds = [], from = null, to = null, limit = 20 } = {}) {
  if (!Number.isSafeInteger(limit) || limit <= 0) throw new FinancialReconciliationBatchError("limit must be a positive integer");
  const symbolSet = new Set(symbols);
  const idSet = new Set(financialEvidenceIds);
  const fromDate = parseOptionalDate(from, "from");
  const toDate = parseOptionalDate(to, "to");
  if (fromDate && toDate && fromDate > toDate) throw new FinancialReconciliationBatchError("from cannot be later than to");
  return records
    .filter((record) => record?.sourceType === "FINANCIAL_REPORT")
    .filter((record) => symbolSet.size === 0 || symbolSet.has(record.symbol))
    .filter((record) => idSet.size === 0 || idSet.has(record.evidenceId))
    .filter((record) => {
      const dateValue = reportDate(record);
      if (!dateValue) return false;
      const value = new Date(dateValue);
      return !Number.isNaN(value.valueOf()) && (!fromDate || value >= fromDate) && (!toDate || value <= toDate);
    })
    .sort((left, right) => new Date(reportDate(right)) - new Date(reportDate(left)) || left.evidenceId.localeCompare(right.evidenceId))
    .slice(0, limit);
}

function createDimensionSummary(results, keyOf) {
  const groups = new Map();
  for (const result of results) {
    const key = keyOf(result) ?? "UNKNOWN";
    const current = groups.get(key) ?? { selected: 0, covered: 0, matched: 0, alreadyMatched: 0, mismatch: 0, incomplete: 0, missingOfficial: 0, failed: 0 };
    current.selected += 1;
    if ([REPORT_RESULT_STATUS.MATCHED, REPORT_RESULT_STATUS.ALREADY_MATCHED].includes(result.status)) current.covered += 1;
    if (result.status === REPORT_RESULT_STATUS.MATCHED) current.matched += 1;
    if (result.status === REPORT_RESULT_STATUS.ALREADY_MATCHED) current.alreadyMatched += 1;
    if (result.status === REPORT_RESULT_STATUS.MISMATCH) current.mismatch += 1;
    if (result.status === REPORT_RESULT_STATUS.INCOMPLETE) current.incomplete += 1;
    if (result.status === REPORT_RESULT_STATUS.MISSING_OFFICIAL) current.missingOfficial += 1;
    if (result.status === REPORT_RESULT_STATUS.FAILED) current.failed += 1;
    groups.set(key, current);
  }
  return Object.fromEntries([...groups.entries()].sort(([left], [right]) => left.localeCompare(right)).map(([key, value]) => [key, { ...value, coverageRate: value.selected === 0 ? 0 : value.covered / value.selected }]));
}

function summarizeResults(results) {
  const count = (status) => results.filter((result) => result.status === status).length;
  const covered = count(REPORT_RESULT_STATUS.MATCHED) + count(REPORT_RESULT_STATUS.ALREADY_MATCHED);
  return {
    selected: results.length,
    covered,
    coverageRate: results.length === 0 ? 0 : covered / results.length,
    matched: count(REPORT_RESULT_STATUS.MATCHED),
    alreadyMatched: count(REPORT_RESULT_STATUS.ALREADY_MATCHED),
    mismatch: count(REPORT_RESULT_STATUS.MISMATCH),
    incomplete: count(REPORT_RESULT_STATUS.INCOMPLETE),
    missingOfficial: count(REPORT_RESULT_STATUS.MISSING_OFFICIAL),
    failed: count(REPORT_RESULT_STATUS.FAILED),
    bySymbol: createDimensionSummary(results, (result) => result.symbol),
    byReportType: createDimensionSummary(results, (result) => result.reportType),
    byReportYear: createDimensionSummary(results, (result) => result.reportDate ? String(result.reportDate).slice(0, 4) : null)
  };
}

class FinancialReconciliationBatch {
  constructor({ evidenceRegistry, officialDocumentArchive, officialDocumentText, financialReconciler, officialEvidenceRefresher = null, archiveManifestStore, reconciliationStore, batchStore, auditLog, clock = () => new Date() } = {}) {
    if (!evidenceRegistry || typeof evidenceRegistry.list !== "function") throw new FinancialReconciliationBatchError("evidenceRegistry is required");
    if (!officialDocumentArchive || typeof officialDocumentArchive.archive !== "function") throw new FinancialReconciliationBatchError("officialDocumentArchive is required");
    if (!officialDocumentText || typeof officialDocumentText.extract !== "function") throw new FinancialReconciliationBatchError("officialDocumentText is required");
    if (!financialReconciler || typeof financialReconciler.reconcile !== "function") throw new FinancialReconciliationBatchError("financialReconciler is required");
    if (officialEvidenceRefresher !== null && typeof officialEvidenceRefresher !== "function") throw new FinancialReconciliationBatchError("officialEvidenceRefresher must be a function");
    for (const [name, store] of Object.entries({ archiveManifestStore, reconciliationStore, batchStore })) {
      if (!store || typeof store.read !== "function" || typeof store.write !== "function") throw new FinancialReconciliationBatchError(`${name} is required`);
    }
    if (!auditLog || typeof auditLog.append !== "function") throw new FinancialReconciliationBatchError("auditLog is required");
    if (![archiveManifestStore, reconciliationStore, batchStore].every((store) => Array.isArray(store.read()))) throw new FinancialReconciliationBatchError("Financial reconciliation stores must contain arrays");
    this.evidenceRegistry = evidenceRegistry;
    this.officialDocumentArchive = officialDocumentArchive;
    this.officialDocumentText = officialDocumentText;
    this.financialReconciler = financialReconciler;
    this.officialEvidenceRefresher = officialEvidenceRefresher;
    this.archiveManifestStore = archiveManifestStore;
    this.reconciliationStore = reconciliationStore;
    this.batchStore = batchStore;
    this.auditLog = auditLog;
    this.clock = clock;
  }

  async run({ symbols = [], financialEvidenceIds = [], from = null, to = null, limit = 20, maxDocuments = null, force = false } = {}) {
    if (!Array.isArray(symbols) || symbols.some((symbol) => !/^\d{6}$/u.test(symbol))) throw new FinancialReconciliationBatchError("symbols must contain six-digit A-share codes");
    if (!Array.isArray(financialEvidenceIds) || financialEvidenceIds.some((id) => typeof id !== "string" || id.length === 0)) throw new FinancialReconciliationBatchError("financialEvidenceIds must contain non-empty IDs");
    if (maxDocuments !== null && (!Number.isSafeInteger(maxDocuments) || maxDocuments <= 0)) throw new FinancialReconciliationBatchError("maxDocuments must be a positive integer or null");
    const selected = selectFinancialEvidence(this.evidenceRegistry.list({ sourceType: "FINANCIAL_REPORT" }), { symbols, financialEvidenceIds, from, to, limit });
    const documentBudget = { limit: maxDocuments, attempted: 0, hashes: new Set() };
    const results = [];
    for (const financialEvidence of selected) results.push(await this.#process(financialEvidence, { force, documentBudget }));
    const summary = { ...summarizeResults(results), documentsAttempted: documentBudget.attempted, documentLimit: maxDocuments };
    const status = summary.selected === 0 ? "EMPTY" : summary.covered === summary.selected ? "COMPLETE" : summary.covered > 0 ? "PARTIAL" : "FAILED";
    const report = {
      batchId: randomUUID(),
      batchVersion: BATCH_VERSION,
      reconciliationVersion: RECONCILIATION_VERSION,
      status,
      filters: { symbols: [...symbols], financialEvidenceIds: [...financialEvidenceIds], from, to, limit, maxDocuments, force },
      summary,
      results,
      completedAt: this.clock().toISOString()
    };
    this.batchStore.write([...this.batchStore.read(), report]);
    this.auditLog.append({
      eventType: "FINANCIAL_RECONCILIATION_BATCH_COMPLETED",
      actorRole: "DATA_VERIFICATION_SYSTEM",
      entityType: "FINANCIAL_RECONCILIATION_BATCH",
      entityId: report.batchId,
      payload: { batchVersion: report.batchVersion, reconciliationVersion: report.reconciliationVersion, status: report.status, filters: report.filters, summary: { selected: summary.selected, covered: summary.covered, coverageRate: summary.coverageRate, matched: summary.matched, alreadyMatched: summary.alreadyMatched, mismatch: summary.mismatch, incomplete: summary.incomplete, missingOfficial: summary.missingOfficial, failed: summary.failed } }
    });
    return structuredClone(report);
  }

  async #process(financialEvidence, { force, documentBudget }) {
    const base = { financialEvidenceId: financialEvidence.evidenceId, symbol: financialEvidence.symbol, reportDate: reportDate(financialEvidence), reportType: financialEvidence.metadata?.reportType ?? null };
    const existing = this.reconciliationStore.read().find((entry) => entry.financialEvidenceId === financialEvidence.evidenceId && entry.reconciliationVersion === RECONCILIATION_VERSION && entry.status === "MATCHED");
    const stronglyVerified = financialEvidence.status === "VERIFIED" && financialEvidence.verification?.verificationScope === VERIFICATION_SCOPE.FINANCIAL_NUMERIC_FIELDS;
    if (!force && existing && stronglyVerified) return { ...base, status: REPORT_RESULT_STATUS.ALREADY_MATCHED, reconciliationId: existing.reconciliationId, officialEvidenceId: existing.officialEvidenceId, documentSha256: existing.documentSha256, attempts: [] };

    const attempts = [];
    const attemptedEvidenceIds = new Set();
    let candidates = this.#officialCandidates(financialEvidence);
    let matched = await this.#tryCandidates(financialEvidence, base, candidates, attempts, attemptedEvidenceIds, documentBudget);
    if (matched) return matched;
    if (this.officialEvidenceRefresher && this.#hasDocumentBudget(documentBudget)) {
      try {
        const window = financialReportDisclosureWindow(financialEvidence);
        const refresh = await this.officialEvidenceRefresher(financialEvidence, window);
        attempts.push({ officialEvidenceId: null, stage: "official_refresh", status: refresh?.status ?? "COMPLETE", sourceIds: refresh?.sourceIds ?? [], recordCount: refresh?.records?.length ?? refresh?.recordCount ?? 0, window });
      } catch (error) {
        attempts.push({ officialEvidenceId: null, stage: "official_refresh", status: "FAILED", message: error.message });
      }
      candidates = this.#officialCandidates(financialEvidence).filter((candidate) => !attemptedEvidenceIds.has(candidate.evidenceId));
      matched = await this.#tryCandidates(financialEvidence, base, candidates, attempts, attemptedEvidenceIds, documentBudget);
      if (matched) return matched;
    }
    if (attemptedEvidenceIds.size === 0) return { ...base, status: this.#hasDocumentBudget(documentBudget) ? REPORT_RESULT_STATUS.MISSING_OFFICIAL : REPORT_RESULT_STATUS.FAILED, reason: this.#hasDocumentBudget(documentBudget) ? "no_matching_official_report" : "document_limit_reached", attempts };
    const reconciledAttempt = [...attempts].reverse().find((attempt) => ["MISMATCH", "INCOMPLETE"].includes(attempt.status));
    if (reconciledAttempt) return { ...base, status: reconciledAttempt.status, reconciliationId: reconciledAttempt.reconciliationId, officialEvidenceId: reconciledAttempt.officialEvidenceId, documentSha256: reconciledAttempt.documentSha256, attempts };
    return { ...base, status: REPORT_RESULT_STATUS.FAILED, reason: this.#hasDocumentBudget(documentBudget) ? "all_official_report_candidates_failed" : "document_limit_reached", attempts };
  }

  #officialCandidates(financialEvidence) {
    return sortOfficialCandidates(this.evidenceRegistry.list({ symbol: financialEvidence.symbol, sourceType: "EXCHANGE_DISCLOSURE" }).filter((record) => officialReportMatchesFinancial(financialEvidence, record)));
  }

  async #tryCandidates(financialEvidence, base, candidates, attempts, attemptedEvidenceIds, documentBudget) {
    for (const officialEvidence of candidates) {
      attemptedEvidenceIds.add(officialEvidence.evidenceId);
      const knownHash = this.#knownDocumentHash(officialEvidence);
      if (knownHash && documentBudget.hashes.has(knownHash)) {
        attempts.push({ officialEvidenceId: officialEvidence.evidenceId, stage: "document_deduplication", status: "SKIPPED_DUPLICATE_DOCUMENT", documentSha256: knownHash });
        continue;
      }
      if (!this.#hasDocumentBudget(documentBudget)) break;
      try {
        const archiveEntry = await this.#archive(officialEvidence);
        const documentHash = archiveEntry.sha256 ?? officialEvidence.evidenceId;
        if (documentBudget.hashes.has(documentHash)) {
          attempts.push({ officialEvidenceId: officialEvidence.evidenceId, stage: "document_deduplication", status: "SKIPPED_DUPLICATE_DOCUMENT", documentSha256: archiveEntry.sha256 ?? null });
          continue;
        }
        documentBudget.hashes.add(documentHash);
        documentBudget.attempted += 1;
        const extractionEntry = await this.officialDocumentText.extract(archiveEntry);
        if (extractionEntry.status !== "COMPLETE" || extractionEntry.extractionScope !== "TEXT_LAYER_ONLY") {
          attempts.push({ officialEvidenceId: officialEvidence.evidenceId, stage: "extraction", status: extractionEntry.status, message: "Official PDF has no complete text layer" });
          continue;
        }
        const reconciliation = this.financialReconciler.reconcile({ financialEvidenceId: financialEvidence.evidenceId, officialEvidenceId: officialEvidence.evidenceId, extractionEntry });
        attempts.push({ officialEvidenceId: officialEvidence.evidenceId, stage: "reconciliation", status: reconciliation.status, reconciliationId: reconciliation.reconciliationId, documentSha256: reconciliation.documentSha256 });
        const status = reconciliation.status === "MATCHED" ? REPORT_RESULT_STATUS.MATCHED : reconciliation.status === "MISMATCH" ? REPORT_RESULT_STATUS.MISMATCH : REPORT_RESULT_STATUS.INCOMPLETE;
        if (status === REPORT_RESULT_STATUS.MATCHED) return { ...base, status, reconciliationId: reconciliation.reconciliationId, officialEvidenceId: officialEvidence.evidenceId, documentSha256: reconciliation.documentSha256, attempts };
      } catch (error) {
        attempts.push({ officialEvidenceId: officialEvidence.evidenceId, stage: "processing", status: "FAILED", message: error.message });
      }
    }
    return null;
  }

  #hasDocumentBudget(documentBudget) {
    return documentBudget.limit === null || documentBudget.attempted < documentBudget.limit;
  }

  #knownDocumentHash(officialEvidence) {
    return this.archiveManifestStore.read().find((entry) => entry.sourceEvidenceId === officialEvidence.evidenceId && entry.sourceUrl === officialEvidence.canonicalUrl)?.sha256 ?? null;
  }

  async #archive(officialEvidence) {
    const existing = this.archiveManifestStore.read().find((entry) => entry.sourceEvidenceId === officialEvidence.evidenceId && entry.sourceUrl === officialEvidence.canonicalUrl);
    if (existing && typeof existing.relativePath === "string") {
      const projectRoot = this.officialDocumentArchive.projectRoot;
      const filePath = projectRoot ? path.resolve(projectRoot, existing.relativePath) : null;
      if (filePath && fs.existsSync(filePath)) return structuredClone(existing);
    }
    return this.officialDocumentArchive.archive(officialEvidence);
  }
}

export { BATCH_VERSION, FinancialReconciliationBatch, FinancialReconciliationBatchError, OFFICIAL_SOURCE_PRIORITY, REPORT_RESULT_STATUS, financialReportDisclosureWindow, officialCandidatePriority, selectFinancialEvidence, sortOfficialCandidates, summarizeResults };
