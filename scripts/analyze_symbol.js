import { createLocalRuntime } from "../operations/local_runtime.js";
import { JsonFileStore } from "../storage/json_file_store.js";

const [symbol, ...flags] = process.argv.slice(2);
if (!/^\d{6}$/.test(symbol || "") || flags.some((flag) => flag !== "--llm")) {
  console.error("Usage: npm run analyze:symbol -- <six-digit A-share symbol> [--llm]");
  process.exit(2);
}

const runtime = createLocalRuntime();
const snapshot = runtime.marketSnapshotStore.read();
if (!snapshot?.rows?.length) {
  console.error("No market snapshot is stored. Use npm run demo for an isolated example, or provide a local market snapshot.");
  process.exit(1);
}
const input = { symbol, snapshot, evidence: runtime.evidence.list(), strategies: runtime.strategies.list(), barsBySymbol: new JsonFileStore(runtime.config.barsFile, { defaultValue: {} }).read() };
const result = flags.includes("--llm") ? await runtime.multiAgent.analyzeSymbolWithLlm(input) : runtime.multiAgent.analyzeSymbol(input);
console.log(JSON.stringify(result, null, 2));
