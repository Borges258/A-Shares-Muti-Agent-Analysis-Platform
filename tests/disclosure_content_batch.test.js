import test from "node:test";
import assert from "node:assert/strict";
import { DisclosureContentVerificationBatch, disclosureRefreshWindow } from "../data/disclosure_content_batch.js";
import { VERIFICATION_SCOPE } from "../data/evidence.js";

class MemoryStore {
  constructor(value = []) { this.value = structuredClone(value); }
  read() { return structuredClone(this.value); }
  write(value) { this.value = structuredClone(value); }
}

function disclosure(evidenceId, { sourceId = "cninfo", status = "PENDING", verification = null, title = "浦发银行关于重大事项的公告" } = {}) {
  return { evidenceId, sourceId, sourceType: "EXCHANGE_DISCLOSURE", symbol: "600000", canonicalUrl: `https://static.cninfo.com.cn/${evidenceId}.pdf`, publishedAt: "2026-11-01T00:00:00Z", content: title, metadata: { title }, status, verification };
}

test("disclosure batch reuses strong verification without reopening a PDF", async () => {
  const record = disclosure("verified", { status: "VERIFIED", verification: { verificationScope: VERIFICATION_SCOPE.OFFICIAL_DISCLOSURE_CONTENT } });
  let archiveCalls = 0;
  const events = [];
  const subject = new DisclosureContentVerificationBatch({
    evidenceRegistry: { list: () => [record] },
    officialDocumentArchive: { archive: async () => { archiveCalls += 1; } },
    officialDocumentText: { extract: async () => null },
    disclosureContentVerifier: { verify: () => null },
    archiveManifestStore: new MemoryStore(),
    auditLog: { append: (event) => events.push(event) }
  });
  const report = await subject.run({ symbol: "600000", limit: 1, maxDocuments: 1 });
  assert.equal(report.status, "COMPLETE");
  assert.equal(report.results[0].status, "ALREADY_MATCHED");
  assert.equal(report.summary.documentsAttempted, 0);
  assert.equal(archiveCalls, 0);
  assert.equal(events[0].eventType, "DISCLOSURE_CONTENT_VERIFICATION_BATCH_COMPLETED");
});

test("disclosure batch stops at its PDF budget and records the failure", async () => {
  const records = [disclosure("first", { sourceId: "sse" }), disclosure("second", { sourceId: "cninfo" })];
  let archiveCalls = 0;
  const subject = new DisclosureContentVerificationBatch({
    evidenceRegistry: { list: () => records },
    officialDocumentArchive: { archive: async (record) => { archiveCalls += 1; return { sourceEvidenceId: record.evidenceId }; } },
    officialDocumentText: { extract: async (entry) => ({ sourceEvidenceId: entry.sourceEvidenceId }) },
    disclosureContentVerifier: { verify: () => ({ status: "INCOMPLETE", verificationId: "v1" }) },
    archiveManifestStore: new MemoryStore(),
    auditLog: { append: () => {} }
  });
  const report = await subject.run({ symbol: "600000", limit: 1, maxDocuments: 1 });
  assert.equal(report.status, "FAILED");
  assert.equal(report.results[0].status, "LIMIT_REACHED");
  assert.equal(report.summary.documentsAttempted, 1);
  assert.equal(report.summary.documentLimit, 1);
  assert.equal(archiveCalls, 1);
});

test("disclosure refresh window is narrowly bounded around publication", () => {
  assert.deepEqual(disclosureRefreshWindow({ publishedAt: "2026-11-10T00:00:00Z" }), { startDate: "2026-11-07", endDate: "2026-11-13" });
});

test("disclosure batch refreshes CNINFO metadata before spending PDF budget", async () => {
  const records = [disclosure("sse", { sourceId: "sse" })];
  let archiveCalls = 0;
  let refreshCalls = 0;
  const subject = new DisclosureContentVerificationBatch({
    evidenceRegistry: { list: ({ symbol, sourceType } = {}) => records.filter((record) => (!symbol || record.symbol === symbol) && (!sourceType || record.sourceType === sourceType)) },
    officialDocumentArchive: { archive: async (record) => { archiveCalls += 1; assert.equal(record.sourceId, "cninfo"); return { sourceEvidenceId: record.evidenceId }; } },
    officialDocumentText: { extract: async (entry) => ({ sourceEvidenceId: entry.sourceEvidenceId }) },
    disclosureContentVerifier: { verify: ({ officialEvidenceId }) => ({ status: "MATCHED", verificationId: "v-cninfo", officialEvidenceId }) },
    officialEvidenceRefresher: async (_record, window) => {
      refreshCalls += 1;
      assert.deepEqual(window, { startDate: "2026-10-29", endDate: "2026-11-04" });
      records.push(disclosure("cninfo", { sourceId: "cninfo" }));
      return { status: "COMPLETE", records: [records.at(-1)] };
    },
    archiveManifestStore: new MemoryStore(),
    auditLog: { append: () => {} }
  });
  const report = await subject.run({ symbol: "600000", limit: 1, maxDocuments: 1 });
  assert.equal(report.status, "COMPLETE");
  assert.equal(refreshCalls, 1);
  assert.equal(archiveCalls, 1);
  assert.equal(report.summary.documentsAttempted, 1);
  assert.deepEqual(report.results[0].attempts.map((attempt) => attempt.stage ?? "verification"), ["official_refresh", "verification"]);
});

test("duplicate exchange copies do not consume the next disclosure document slot", async () => {
  const records = [
    disclosure("a-cninfo", { sourceId: "cninfo", title: "浦发银行关于事项一的公告" }),
    disclosure("a-sse", { sourceId: "sse", title: "浦发银行关于事项一的公告" }),
    disclosure("b-cninfo", { sourceId: "cninfo", title: "浦发银行关于事项二的公告" })
  ];
  const firstHash = "a".repeat(64);
  const secondHash = "b".repeat(64);
  let archiveCalls = 0;
  const subject = new DisclosureContentVerificationBatch({
    evidenceRegistry: { list: () => records },
    officialDocumentArchive: { archive: async (record) => { archiveCalls += 1; return { sourceEvidenceId: record.evidenceId, sha256: record.evidenceId.startsWith("a-") ? firstHash : secondHash }; } },
    officialDocumentText: { extract: async (entry) => ({ sourceEvidenceId: entry.sourceEvidenceId }) },
    disclosureContentVerifier: { verify: ({ officialEvidenceId }) => ({ status: officialEvidenceId === "b-cninfo" ? "MATCHED" : "INCOMPLETE", verificationId: `v-${officialEvidenceId}`, officialEvidenceId }) },
    archiveManifestStore: new MemoryStore([
      { sourceEvidenceId: "a-cninfo", sha256: firstHash },
      { sourceEvidenceId: "a-sse", sha256: firstHash },
      { sourceEvidenceId: "b-cninfo", sha256: secondHash }
    ]),
    auditLog: { append: () => {} }
  });
  const report = await subject.run({ symbol: "600000", limit: 2, maxDocuments: 2 });
  assert.equal(report.status, "PARTIAL");
  assert.equal(report.summary.documentsAttempted, 2);
  assert.equal(archiveCalls, 2);
  assert.deepEqual(report.results[0].attempts.map((attempt) => attempt.status), ["INCOMPLETE", "SKIPPED_DUPLICATE_DOCUMENT"]);
  assert.equal(report.results[1].status, "MATCHED");
});
