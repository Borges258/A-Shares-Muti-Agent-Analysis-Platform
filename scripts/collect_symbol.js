import { createLocalRuntime } from "../operations/local_runtime.js";
import { summarizeVerification } from "./collect_symbol_summary.js";

const symbol = process.argv[2];
if (!/^\d{6}$/.test(symbol || "")) {
  console.error("Usage: npm run collect -- <six-digit A-share symbol>");
  process.exit(2);
}

const runtime = createLocalRuntime();
const result = await runtime.ingestion.collectSymbol(symbol);
console.log(JSON.stringify({
  status: result.status,
  symbol: result.symbol,
  ingestedCount: result.records.length,
  ingestedByKind: Object.fromEntries([...new Set(result.records.map((record) => record.kind))].map((kind) => [kind, result.records.filter((record) => record.kind === kind).length])),
  evidenceIdSample: result.records.slice(0, 10).map((record) => record.evidence.evidenceId),
  failures: result.failures,
  verification: summarizeVerification(result.verification)
}, null, 2));
