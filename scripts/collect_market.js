import { createLocalRuntime } from "../operations/local_runtime.js";

const runtime = createLocalRuntime();
const result = await runtime.ingestion.collectUniverseSnapshot();
console.log(JSON.stringify({
  status: result.status,
  sourceId: result.sourceId,
  selectedSourceId: result.selectedSourceId ?? null,
  fallbackUsed: result.fallbackUsed ?? false,
  attemptedSources: result.attemptedSources ?? [],
  asOf: result.asOf ?? null,
  collectedAt: result.collectedAt,
  rowCount: result.rowCount,
  dataHealthy: result.dataHealthy ?? false,
  persistedTo: runtime.config.marketSnapshotFile,
  failures: result.failures ?? []
}, null, 2));
if (result.status !== "COMPLETE") process.exitCode = 1;
