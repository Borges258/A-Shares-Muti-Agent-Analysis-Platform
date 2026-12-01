import test from "node:test";
import assert from "node:assert/strict";
import { FinancialReconciliationBatch, financialReportDisclosureWindow, selectFinancialEvidence, sortOfficialCandidates } from "../data/financial_reconciliation_batch.js";
import { VERIFICATION_SCOPE } from "../data/evidence.js";
import { RECONCILIATION_VERSION } from "../data/financial_reconciler.js";

class MemoryStore {
  constructor(value = []) { this.value = structuredClone(value); }
  read() { return structuredClone(this.value); }
  write(value) { this.value = structuredClone(value); }
}

function financial(evidenceId, symbol, reportDate, reportType = "三季报", verificationScope = null) {
  return { evidenceId, symbol, sourceType: "FINANCIAL_REPORT", publishedAt: `${reportDate}T00:00:00Z`, status: verificationScope ? "VERIFIED" : "PENDING", verification: verificationScope ? { verificationScope } : null, metadata: { reportDate, reportType } };
}

function official(evidenceId, symbol, title) {
  return { evidenceId, symbol, sourceType: "EXCHANGE_DISCLOSURE", canonicalUrl: `https://static.cninfo.com.cn/${evidenceId}.pdf`, publishedAt: "2026-10-30T00:00:00Z", content: title, metadata: { title } };
}

test("financial evidence selection applies dates, symbols, ordering, and limits", () => {
  const records = [financial("old", "600000", "2025-12-31", "年报"), financial("new", "600000", "2026-09-30"), financial("other", "000001", "2026-06-30", "中报"), { evidenceId: "missing-date", symbol: "600000", sourceType: "FINANCIAL_REPORT", metadata: {} }];
  const selected = selectFinancialEvidence(records, { symbols: ["600000"], from: "2026-01-01", to: "2026-12-31", limit: 1 });
  assert.deepEqual(selected.map((record) => record.evidenceId), ["new"]);
  assert.throws(() => selectFinancialEvidence(records, { from: "2026-12-31", to: "2026-01-01" }), /from cannot be later/u);
});

test("complete official reports are preferred over summaries", () => {
  const sorted = sortOfficialCandidates([official("hint", "600000", "浦发银行2026年第三季度报告披露提示性公告"), official("summary", "600000", "浦发银行2026年第三季度报告摘要"), official("full", "600000", "浦发银行2026年第三季度报告")]);
  assert.deepEqual(sorted.map((record) => record.evidenceId), ["full", "summary", "hint"]);
});

test("official financial candidates prefer CNINFO within the same report class", () => {
  const exchange = official("exchange", "600000", "浦发银行2026年第三季度报告");
  exchange.sourceId = "sse";
  const cninfo = official("cninfo", "600000", "浦发银行2026年第三季度报告");
  cninfo.sourceId = "cninfo";
  assert.deepEqual(sortOfficialCandidates([exchange, cninfo]).map((record) => record.evidenceId), ["cninfo", "exchange"]);
});

test("targeted official refresh window follows the report disclosure date", () => {
  assert.deepEqual(financialReportDisclosureWindow({ publishedAt: "2026-04-29T12:00:00Z", metadata: { noticeDate: "2026-04-30 00:00:00" } }), { startDate: "2026-04-23", endDate: "2026-05-07" });
});

test("batch continues after per-report failures and persists coverage with audit", async () => {
  const matchedFinancial = financial("f1", "600000", "2026-09-30");
  const missingFinancial = financial("f2", "000001", "2026-09-30");
  const records = [matchedFinancial, missingFinancial, official("o1", "600000", "浦发银行2026年第三季度报告")];
  const batchStore = new MemoryStore();
  const reconciliationStore = new MemoryStore();
  const events = [];
  const subject = new FinancialReconciliationBatch({
    evidenceRegistry: { list: ({ symbol, sourceType } = {}) => records.filter((record) => (!symbol || record.symbol === symbol) && (!sourceType || record.sourceType === sourceType)) },
    officialDocumentArchive: { projectRoot: null, archive: async (record) => ({ sourceEvidenceId: record.evidenceId, sourceUrl: record.canonicalUrl, sha256: "a".repeat(64), relativePath: "report.pdf" }) },
    officialDocumentText: { extract: async (entry) => ({ sourceEvidenceId: entry.sourceEvidenceId, documentSha256: entry.sha256, status: "COMPLETE", extractionScope: "TEXT_LAYER_ONLY" }) },
    financialReconciler: { reconcile: ({ financialEvidenceId, officialEvidenceId }) => ({ reconciliationId: `r-${financialEvidenceId}`, financialEvidenceId, officialEvidenceId, documentSha256: "a".repeat(64), status: "MATCHED" }) },
    archiveManifestStore: new MemoryStore(),
    reconciliationStore,
    batchStore,
    auditLog: { append: (event) => events.push(event) },
    clock: () => new Date("2026-11-16T00:00:00Z")
  });
  const report = await subject.run({ limit: 10 });
  assert.equal(report.status, "PARTIAL");
  assert.equal(report.summary.selected, 2);
  assert.equal(report.summary.covered, 1);
  assert.equal(report.summary.coverageRate, 0.5);
  assert.equal(report.summary.missingOfficial, 1);
  assert.equal(report.summary.bySymbol["600000"].coverageRate, 1);
  assert.equal(batchStore.read().length, 1);
  assert.equal(events[0].eventType, "FINANCIAL_RECONCILIATION_BATCH_COMPLETED");
});

test("batch skips a current strong reconciliation unless force is requested", async () => {
  const record = financial("f1", "600000", "2026-09-30", "三季报", VERIFICATION_SCOPE.FINANCIAL_NUMERIC_FIELDS);
  const existing = { reconciliationId: "r1", financialEvidenceId: "f1", officialEvidenceId: "o1", reconciliationVersion: RECONCILIATION_VERSION, documentSha256: "a".repeat(64), status: "MATCHED" };
  let archiveCalls = 0;
  const subject = new FinancialReconciliationBatch({
    evidenceRegistry: { list: ({ sourceType } = {}) => sourceType === "FINANCIAL_REPORT" ? [record] : [] },
    officialDocumentArchive: { archive: async () => { archiveCalls += 1; } },
    officialDocumentText: { extract: async () => null },
    financialReconciler: { reconcile: () => null },
    archiveManifestStore: new MemoryStore(),
    reconciliationStore: new MemoryStore([existing]),
    batchStore: new MemoryStore(),
    auditLog: { append: () => {} }
  });
  const report = await subject.run({ limit: 1 });
  assert.equal(report.status, "COMPLETE");
  assert.equal(report.results[0].status, "ALREADY_MATCHED");
  assert.equal(archiveCalls, 0);
});

test("batch retries newly ingested official evidence after a targeted refresh", async () => {
  const financialRecord = financial("f1", "601166", "2026-03-31", "一季报");
  financialRecord.metadata.noticeDate = "2026-04-30 00:00:00";
  const records = [financialRecord, official("sse", "601166", "兴业银行2026年第一季度报告")];
  records[1].sourceId = "sse";
  let refreshed = false;
  const subject = new FinancialReconciliationBatch({
    evidenceRegistry: { list: ({ symbol, sourceType } = {}) => records.filter((record) => (!symbol || record.symbol === symbol) && (!sourceType || record.sourceType === sourceType)) },
    officialDocumentArchive: { projectRoot: null, archive: async (record) => {
      if (record.sourceId === "sse") throw new Error("denied by bot");
      return { sourceEvidenceId: record.evidenceId, sourceUrl: record.canonicalUrl, sha256: "a".repeat(64), relativePath: "report.pdf" };
    } },
    officialDocumentText: { extract: async (entry) => ({ sourceEvidenceId: entry.sourceEvidenceId, documentSha256: entry.sha256, status: "COMPLETE", extractionScope: "TEXT_LAYER_ONLY" }) },
    financialReconciler: { reconcile: ({ officialEvidenceId }) => ({ reconciliationId: "r1", officialEvidenceId, documentSha256: "a".repeat(64), status: "MATCHED" }) },
    officialEvidenceRefresher: async (_record, window) => {
      refreshed = true;
      assert.deepEqual(window, { startDate: "2026-04-23", endDate: "2026-05-07" });
      const cninfo = official("cninfo", "601166", "兴业银行2026年第一季度报告");
      cninfo.sourceId = "cninfo";
      records.push(cninfo);
      return { status: "COMPLETE", records: [cninfo], sourceIds: ["cninfo"] };
    },
    archiveManifestStore: new MemoryStore(),
    reconciliationStore: new MemoryStore(),
    batchStore: new MemoryStore(),
    auditLog: { append: () => {} }
  });
  const report = await subject.run({ symbols: ["601166"], limit: 1 });
  assert.equal(refreshed, true);
  assert.equal(report.status, "COMPLETE");
  assert.equal(report.results[0].officialEvidenceId, "cninfo");
  assert.deepEqual(report.results[0].attempts.map((attempt) => attempt.stage), ["processing", "official_refresh", "reconciliation"]);
});

test("batch enforces a shared PDF document budget", async () => {
  const records = [
    financial("f1", "600000", "2026-09-30"),
    financial("f2", "000001", "2026-09-30"),
    official("o1", "600000", "浦发银行2026年第三季度报告"),
    official("o2", "000001", "平安银行2026年第三季度报告")
  ];
  let archiveCalls = 0;
  const subject = new FinancialReconciliationBatch({
    evidenceRegistry: { list: ({ symbol, sourceType } = {}) => records.filter((record) => (!symbol || record.symbol === symbol) && (!sourceType || record.sourceType === sourceType)) },
    officialDocumentArchive: { projectRoot: null, archive: async (record) => { archiveCalls += 1; return { sourceEvidenceId: record.evidenceId, sourceUrl: record.canonicalUrl, sha256: "a".repeat(64), relativePath: "report.pdf" }; } },
    officialDocumentText: { extract: async (entry) => ({ sourceEvidenceId: entry.sourceEvidenceId, documentSha256: entry.sha256, status: "COMPLETE", extractionScope: "TEXT_LAYER_ONLY" }) },
    financialReconciler: { reconcile: ({ officialEvidenceId }) => ({ reconciliationId: `r-${officialEvidenceId}`, officialEvidenceId, documentSha256: "a".repeat(64), status: "MATCHED" }) },
    archiveManifestStore: new MemoryStore(),
    reconciliationStore: new MemoryStore(),
    batchStore: new MemoryStore(),
    auditLog: { append: () => {} }
  });
  const report = await subject.run({ limit: 2, maxDocuments: 1 });
  assert.equal(report.status, "PARTIAL");
  assert.equal(report.summary.documentsAttempted, 1);
  assert.equal(report.summary.documentLimit, 1);
  assert.equal(archiveCalls, 1);
  assert.equal(report.results.filter((result) => result.status === "MATCHED").length, 1);
  assert.ok(report.results.some((result) => result.reason === "document_limit_reached"));
});

test("duplicate exchange copies share one document budget slot", async () => {
  const q3 = financial("f-q3", "600000", "2026-09-30");
  const midyear = financial("f-mid", "600000", "2026-06-30", "中报");
  const q3Cninfo = official("q3-cninfo", "600000", "浦发银行2026年第三季度报告");
  q3Cninfo.sourceId = "cninfo";
  const q3Sse = official("q3-sse", "600000", "浦发银行2026年第三季度报告");
  q3Sse.sourceId = "sse";
  const midyearCninfo = official("mid-cninfo", "600000", "浦发银行2026年半年度报告");
  midyearCninfo.sourceId = "cninfo";
  const records = [q3, midyear, q3Cninfo, q3Sse, midyearCninfo];
  const q3Hash = "a".repeat(64);
  const midyearHash = "b".repeat(64);
  let archiveCalls = 0;
  const subject = new FinancialReconciliationBatch({
    evidenceRegistry: { list: ({ symbol, sourceType } = {}) => records.filter((record) => (!symbol || record.symbol === symbol) && (!sourceType || record.sourceType === sourceType)) },
    officialDocumentArchive: { projectRoot: null, archive: async (record) => { archiveCalls += 1; return { sourceEvidenceId: record.evidenceId, sourceUrl: record.canonicalUrl, sha256: record.evidenceId.startsWith("q3") ? q3Hash : midyearHash, relativePath: `${record.evidenceId}.pdf` }; } },
    officialDocumentText: { extract: async (entry) => ({ sourceEvidenceId: entry.sourceEvidenceId, documentSha256: entry.sha256, status: "COMPLETE", extractionScope: "TEXT_LAYER_ONLY" }) },
    financialReconciler: { reconcile: ({ financialEvidenceId, officialEvidenceId, extractionEntry }) => ({ reconciliationId: `r-${financialEvidenceId}`, officialEvidenceId, documentSha256: extractionEntry.documentSha256, status: financialEvidenceId === "f-q3" ? "MISMATCH" : "MATCHED" }) },
    archiveManifestStore: new MemoryStore([
      { sourceEvidenceId: "q3-cninfo", sourceUrl: q3Cninfo.canonicalUrl, sha256: q3Hash },
      { sourceEvidenceId: "q3-sse", sourceUrl: q3Sse.canonicalUrl, sha256: q3Hash },
      { sourceEvidenceId: "mid-cninfo", sourceUrl: midyearCninfo.canonicalUrl, sha256: midyearHash }
    ]),
    reconciliationStore: new MemoryStore(),
    batchStore: new MemoryStore(),
    auditLog: { append: () => {} }
  });
  const report = await subject.run({ symbols: ["600000"], limit: 2, maxDocuments: 2 });
  assert.equal(report.status, "PARTIAL");
  assert.equal(report.summary.documentsAttempted, 2);
  assert.equal(archiveCalls, 2);
  assert.ok(report.results[0].attempts.some((attempt) => attempt.status === "SKIPPED_DUPLICATE_DOCUMENT"));
  assert.equal(report.results[1].status, "MATCHED");
});
