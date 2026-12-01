import { createLocalRuntime } from "../operations/local_runtime.js";

function usage() {
  return "Usage: npm run reconcile:financials:batch -- [symbol ...] [--from YYYY-MM-DD] [--to YYYY-MM-DD] [--limit N] [--force]";
}

function parseArguments(args) {
  const options = { symbols: [], from: null, to: null, limit: null, force: false };
  for (let index = 0; index < args.length; index += 1) {
    const value = args[index];
    if (value === "--force") options.force = true;
    else if (["--from", "--to", "--limit"].includes(value)) {
      const next = args[index + 1];
      if (!next) throw new Error(`${value} requires a value`);
      options[value.slice(2)] = value === "--limit" ? Number(next) : next;
      index += 1;
    } else if (/^\d{6}$/u.test(value)) options.symbols.push(value);
    else throw new Error(`Unknown argument: ${value}`);
  }
  return options;
}

let options;
try {
  options = parseArguments(process.argv.slice(2));
} catch (error) {
  console.error(`${error.message}\n${usage()}`);
  process.exit(2);
}

const runtime = createLocalRuntime();
const report = await runtime.financialReconciliationBatch.run({
  symbols: options.symbols,
  from: options.from,
  to: options.to,
  limit: options.limit ?? runtime.config.financialReconciliationBatchSize,
  force: options.force
});
console.log(JSON.stringify({
  batchId: report.batchId,
  status: report.status,
  filters: report.filters,
  summary: report.summary,
  failures: report.results.filter((result) => !["MATCHED", "ALREADY_MATCHED"].includes(result.status)),
  persistedTo: { batch: runtime.config.financialReconciliationBatchFile, reconciliation: runtime.config.financialReconciliationFile, evidence: runtime.config.evidenceFile, audit: runtime.config.auditFile }
}, null, 2));
if (!["COMPLETE", "EMPTY"].includes(report.status)) process.exitCode = 1;

export { parseArguments };
