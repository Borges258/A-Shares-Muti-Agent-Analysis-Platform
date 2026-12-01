import { createLocalRuntime } from "../operations/local_runtime.js";

const runtime = createLocalRuntime();
const symbol = process.argv[2] ?? null;
if (symbol !== null && !/^\d{6}$/u.test(symbol)) {
  console.error("Usage: npm run collect:news -- [six-digit A-share symbol]");
  process.exit(2);
}
let universe;
const storedSnapshot = runtime.marketSnapshotStore.read();
if (symbol) {
  let instrument = storedSnapshot?.rows?.find((row) => row.symbol === symbol) ?? null;
  if (!instrument) instrument = (await runtime.marketAdapter.fetchUniverse()).find((row) => row.symbol === symbol) ?? null;
  const result = await runtime.ingestion.collectSymbolNews(symbol, { companyName: instrument?.name ?? null });
  console.log(JSON.stringify({ mode: "TARGETED", symbol, companyName: instrument?.name ?? null, status: result.status, keyword: result.keyword, ingestedCount: result.records.length, sources: result.sources, evidenceIds: result.records.map((record) => record.evidence.evidenceId), failures: result.failures }, null, 2));
} else {
  try {
    universe = await runtime.marketAdapter.fetchUniverse();
  } catch (error) {
    if (!storedSnapshot?.rows?.length) throw error;
    universe = storedSnapshot.rows;
    console.error(`Live universe refresh failed; using stored snapshot from ${storedSnapshot.asOf}: ${error.message}`);
  }
  const result = await runtime.ingestion.collectNews({ universe });
  console.log(JSON.stringify({
    mode: "GENERAL",
    status: result.status,
    ingestedCount: result.records.length,
    sources: result.sources,
    evidenceIds: result.records.map((record) => record.evidence.evidenceId),
    failures: result.failures
  }, null, 2));
}
