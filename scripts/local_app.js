import { createLocalRuntime } from "../operations/local_runtime.js";
import { runLocalWorkflow } from "../operations/local_workflow.js";
import { runDemoWorkflow } from "../operations/demo_workflow.js";
import { inspectLocalRuntime } from "../monitoring/local_status.js";
import { replayAnalysis } from "../agents/replay.js";

const [command = "run", ...args] = process.argv.slice(2);
try {
  if (["run", "demo"].includes(command)) {
    if (args.some((arg) => arg !== "--llm") || (command === "demo" && args.length > 0)) throw new Error("Usage: npm start -- [run [--llm]|demo|status|replay <analysis-id>]");
    const result = command === "demo" ? await runDemoWorkflow() : await runLocalWorkflow({ useLlm: args.includes("--llm") });
    console.log(JSON.stringify({ status: result.cycle.status, mode: result.mode, offline: result.offline, synthetic: result.synthetic ?? false,
      candidateCount: result.cycle.candidates.length, opportunityCount: result.cycle.opportunities.length, analysisCount: result.analyses.length,
      replayResults: result.replays.map(({ analysisId, status }) => ({ analysisId, status })), files: result.files,
      failureSample: result.cycle.failures.slice(0, 10), tradeAuthorization: false, orderSubmissionCount: 0 }, null, 2));
    if (["BLOCKED", "FAILED"].includes(result.cycle.status) || result.replays.some((replay) => replay.status !== "MATCHED")) process.exitCode = 1;
  } else if (command === "status" && args.length === 0) {
    const status = inspectLocalRuntime(createLocalRuntime());
    console.log(JSON.stringify(status, null, 2));
    if (!status.researchReady) process.exitCode = 1;
  } else if (command === "replay" && args.length === 1) {
    const runtime = createLocalRuntime();
    const saved = runtime.analysisStore.read().find((analysis) => analysis.analysisId === args[0]);
    if (!saved) throw new Error("Analysis ID was not found in local storage");
    const result = replayAnalysis(saved);
    console.log(JSON.stringify(result, null, 2));
    if (result.status !== "MATCHED") process.exitCode = 1;
  } else throw new Error("Usage: npm start -- [run [--llm]|demo|status|replay <analysis-id>]");
} catch (error) { console.error(`${error.name}: ${error.message}`); process.exitCode = 1; }
