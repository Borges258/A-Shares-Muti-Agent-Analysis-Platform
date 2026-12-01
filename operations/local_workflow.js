import { JsonFileStore } from "../storage/json_file_store.js";
import { withWorkspaceLock } from "./workspace_lock.js";
import { inspectLocalRuntime } from "../monitoring/local_status.js";
import { replayAnalysis } from "../agents/replay.js";
import { createLocalRuntime } from "./local_runtime.js";
import { renderResearchReport } from "./report_renderer.js";
import { hashSnapshot } from "../storage/snapshot_integrity.js";

async function runLocalWorkflow({ projectRoot = process.cwd(), env = process.env, clock = () => new Date(), useLlm = false, runtimeFactory = createLocalRuntime } = {}) {
  // Construct and load mutable registries only after obtaining the workspace lock.
  const { loadRuntimeConfig } = await import("../config/runtime_config.js");
  const config = loadRuntimeConfig({ projectRoot, env });
  return withWorkspaceLock(config.storageDirectory, async () => {
    const runtime = runtimeFactory({ projectRoot, env, clock });
    const barsBySymbol = new JsonFileStore(config.barsFile, { defaultValue: {} }).read();
    if (!barsBySymbol || typeof barsBySymbol !== "object" || Array.isArray(barsBySymbol)) throw new Error("Bars store must map symbol to OHLCV arrays");
    const cycle = await runtime.researchCycle.run({ offline: true, useLlm, barsBySymbol, strategies: runtime.strategies.list() });
    const analysisIds = new Set(cycle.analyses.map((analysis) => analysis.analysisId));
    const analyses = runtime.analysisStore.read().filter((analysis) => analysisIds.has(analysis.analysisId));
    const replays = analyses.map((analysis) => replayAnalysis(analysis));
    const status = inspectLocalRuntime(runtime, { clock });
    const report = { version: "1.0.0", mode: "paper", offline: !useLlm, dataOffline: true, llmRequested: useLlm, generatedAt: clock().toISOString(), cycle,
      status, analyses, replays, researchOnly: true, tradeAuthorization: false, orderSubmissionCount: 0,
      limitations: ["unverified evidence remains blocked", "no calibrated forecasts or validated strategy applicability", "no account-level funding or live execution approval"] };
    const result = { ...report, reportHash: hashSnapshot(report) };
    new JsonFileStore(config.workflowReportFile).write(result);
    renderResearchReport(result, config.workflowHtmlFile);
    runtime.audit.append({ eventType: "LOCAL_WORKFLOW_COMPLETED", actorRole: "SYSTEM_OPERATOR", entityType: "RESEARCH_CYCLE", entityId: cycle.cycleId,
      payload: { status: cycle.status, reportHash: result.reportHash, analysisCount: analyses.length, replayMatchedCount: replays.filter((replay) => replay.status === "MATCHED").length,
        offline: true, useLlm, tradeAuthorization: false, orderSubmissionCount: 0 } });
    return { ...result, files: { json: config.workflowReportFile, html: config.workflowHtmlFile } };
  });
}

export { runLocalWorkflow };
