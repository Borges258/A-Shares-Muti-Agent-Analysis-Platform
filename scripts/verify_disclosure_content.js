import { createLocalRuntime } from "../operations/local_runtime.js";

const symbol = process.argv[2];
const limit = process.argv[3] === undefined ? null : Number(process.argv[3]);
if (!/^\d{6}$/u.test(symbol ?? "") || (limit !== null && (!Number.isSafeInteger(limit) || limit <= 0))) {
  console.error("Usage: npm run verify:disclosures -- <six-digit A-share symbol> [positive-limit]");
  process.exit(2);
}

const runtime = createLocalRuntime();
const documentLimit = limit ?? runtime.config.officialDocumentBatchSize;
const report = await runtime.disclosureContentVerificationBatch.run({ symbol, limit: documentLimit, maxDocuments: documentLimit });
console.log(JSON.stringify({ batchId: report.batchId, status: report.status, symbol, summary: report.summary, results: report.results, persistedTo: { verification: runtime.config.disclosureContentVerificationFile, extraction: runtime.config.officialDocumentExtractionFile, evidence: runtime.config.evidenceFile, audit: runtime.config.auditFile } }, null, 2));
if (!["COMPLETE", "EMPTY"].includes(report.status)) process.exitCode = 1;
