import { createLocalRuntime } from "../operations/local_runtime.js";
import { officialReportMatchesFinancial } from "../data/financial_reconciler.js";

const symbol = process.argv[2];
const requestedEvidenceId = process.argv[3] ?? null;
if (!/^\d{6}$/u.test(symbol ?? "")) {
  console.error("Usage: npm run reconcile:financials -- <six-digit A-share symbol> [financial-evidence-id]");
  process.exit(2);
}

const runtime = createLocalRuntime();
const financialEvidence = runtime.evidence.list({ symbol, sourceType: "FINANCIAL_REPORT" })
  .filter((record) => !requestedEvidenceId || record.evidenceId === requestedEvidenceId)
  .sort((left, right) => new Date(right.metadata?.reportDate ?? right.publishedAt) - new Date(left.metadata?.reportDate ?? left.publishedAt))[0];
if (!financialEvidence) throw new Error(`No financial evidence found for ${symbol}`);
const officialCandidates = runtime.evidence.list({ symbol, sourceType: "EXCHANGE_DISCLOSURE" })
  .filter((record) => officialReportMatchesFinancial(financialEvidence, record));
if (officialCandidates.length === 0) throw new Error(`No matching official report evidence found for ${financialEvidence.evidenceId}`);
const archiveManifest = runtime.officialDocumentManifestStore.read();
let archiveEntry = archiveManifest.find((entry) => officialCandidates.some((candidate) => candidate.evidenceId === entry.sourceEvidenceId)) ?? null;
const archiveFailures = [];
if (!archiveEntry) {
  for (const candidate of officialCandidates) {
    try {
      archiveEntry = await runtime.officialDocumentArchive.archive(candidate);
      break;
    } catch (error) {
      archiveFailures.push({ evidenceId: candidate.evidenceId, sourceId: candidate.sourceId, message: error.message });
    }
  }
}
if (!archiveEntry) throw new Error(`No matching official PDF could be archived: ${JSON.stringify(archiveFailures)}`);
const extraction = await runtime.officialDocumentText.extract(archiveEntry);
const reconciliation = runtime.financialReconciler.reconcile({ financialEvidenceId: financialEvidence.evidenceId, officialEvidenceId: archiveEntry.sourceEvidenceId, extractionEntry: extraction });
console.log(JSON.stringify({
  symbol,
  financialEvidenceId: financialEvidence.evidenceId,
  officialEvidenceId: archiveEntry.sourceEvidenceId,
  archive: { documentSha256: archiveEntry.sha256, byteLength: archiveEntry.byteLength, relativePath: archiveEntry.relativePath },
  extraction: { status: extraction.status, extractionScope: extraction.extractionScope, pageCount: extraction.pageCount, pagesWithText: extraction.pagesWithText, characterCount: extraction.characterCount, textSha256: extraction.textSha256, relativePath: extraction.relativePath, ocrPerformed: extraction.ocrPerformed },
  reconciliation: { reconciliationId: reconciliation.reconciliationId, version: reconciliation.reconciliationVersion, status: reconciliation.status, matchedCount: reconciliation.matchedCount, mismatchCount: reconciliation.mismatchCount, unresolvedCount: reconciliation.unresolvedCount, evidenceUpdated: reconciliation.evidenceUpdated, fields: reconciliation.fields.map(({ field, status, expected, matchedValue, difference, tolerance, reason, nearestCandidate }) => ({ field, status, expected, matchedValue, difference, tolerance, reason, nearestCandidate })) },
  archiveFailures,
  persistedTo: { extraction: runtime.config.officialDocumentExtractionFile, reconciliation: runtime.config.financialReconciliationFile, evidence: runtime.config.evidenceFile }
}, null, 2));
if (reconciliation.status !== "MATCHED") process.exitCode = 1;
