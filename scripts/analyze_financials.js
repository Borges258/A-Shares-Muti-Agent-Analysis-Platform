import { createLocalRuntime } from "../operations/local_runtime.js";
import { analyzeFinancialSeries } from "../decision/financial_analysis.js";

const symbol = process.argv[2];
if (!/^\d{6}$/.test(symbol || "")) {
  console.error("Usage: npm run analyze:financials -- <six-digit A-share symbol>");
  process.exit(2);
}

const runtime = createLocalRuntime();
const reports = runtime.evidence.list({ symbol, sourceType: "FINANCIAL_REPORT" }).map((record) => ({
  ...record.metadata,
  symbol: record.symbol,
  evidenceId: record.evidenceId,
  publishedAt: record.publishedAt
}));
if (reports.length === 0) {
  console.error(`No financial evidence is stored for ${symbol}. Run npm run collect -- ${symbol} first.`);
  process.exit(1);
}
console.log(JSON.stringify(analyzeFinancialSeries(reports), null, 2));
