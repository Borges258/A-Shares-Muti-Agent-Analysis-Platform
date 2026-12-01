import { createLocalRuntime } from "../operations/local_runtime.js";

const symbol = process.argv[2];
if (!/^\d{6}$/.test(symbol || "")) {
  console.error("Usage: npm run archive:documents -- <six-digit A-share symbol>");
  process.exit(2);
}

const runtime = createLocalRuntime();
const candidates = runtime.evidence.list({ symbol, sourceType: "EXCHANGE_DISCLOSURE" })
  .sort((left, right) => new Date(right.publishedAt) - new Date(left.publishedAt))
  .slice(0, runtime.config.officialDocumentBatchSize);
const result = await runtime.officialDocumentArchive.archiveMany(candidates);
console.log(JSON.stringify({
  status: result.status,
  symbol,
  requestedCount: candidates.length,
  archivedCount: result.records.length,
  documents: result.records.map(({ sourceEvidenceId, sha256, byteLength, relativePath, verificationScope }) => ({ sourceEvidenceId, sha256, byteLength, relativePath, verificationScope })),
  failures: result.failures
}, null, 2));
