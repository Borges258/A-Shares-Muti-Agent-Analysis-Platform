import { createLocalRuntime } from "../operations/local_runtime.js";

const runtime = createLocalRuntime();
const result = await runtime.researchCycle.run();
console.log(JSON.stringify({
  cycleId: result.cycleId,
  status: result.status,
  startedAt: result.startedAt,
  completedAt: result.completedAt,
  snapshotAsOf: result.snapshotAsOf,
  dataQuality: result.dataQuality,
  candidateCount: result.candidates.length,
  opportunityCount: result.opportunities.length,
  opportunities: result.opportunities,
  analyses: result.analyses,
  verification: result.verification,
  news: result.news,
  sourceHealth: result.sourceHealth,
  failureCount: result.failures.length,
  failureSample: result.failures.slice(0, 20),
  tradeAuthorization: result.tradeAuthorization,
  orderSubmissionCount: result.orderSubmissionCount,
  persistedTo: runtime.config.researchCycleFile
}, null, 2));
if (["BLOCKED", "FAILED"].includes(result.status)) process.exitCode = 1;
