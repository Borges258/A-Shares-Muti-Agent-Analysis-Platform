import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { MultiAgentCoordinator } from "../agents/coordinator.js";
import { createAgentReport } from "../agents/contracts.js";
import { FactVerificationAgent } from "../agents/fact_agent.js";
import { replayAnalysis } from "../agents/replay.js";
import { JsonFileStore } from "../storage/json_file_store.js";
import { PaperBroker } from "../execution/paper_broker.js";
import { PaperTradingEngine } from "../operations/paper_trading_engine.js";
import { assertTradeAuthorization } from "../governance/authorization.js";
import { buildDefaultAdmissionEvaluators } from "../decision/admission.js";
import { runDemoWorkflow } from "../operations/demo_workflow.js";
import { runLocalWorkflow } from "../operations/local_workflow.js";
import { createLocalRuntime } from "../operations/local_runtime.js";
import { withWorkspaceLock } from "../operations/workspace_lock.js";
import { dataFetchPolicy } from "../data/network_policy.js";
import { LlmBudget } from "../agents/llm_budget.js";
import { ModelRouter } from "../agents/model_router.js";
import { loadLlmConfig } from "../config/llm_config.js";
import { escapeHtml } from "../operations/report_renderer.js";
import { createDecisionSnapshot, reviewTrade } from "../monitoring/trade_review.js";
import { runPaperDrill } from "../operations/paper_drill.js";
import { EvidenceRegistry } from "../data/evidence.js";

const clock = () => new Date("2026-11-27T07:05:00Z");
const root = () => fs.mkdtempSync(path.join(os.tmpdir(), "quant-system-"));
const input = () => ({ symbol: "600000", snapshot: { asOf: "2026-11-27T07:04:00Z", rows: [{ symbol: "600000", lastPrice: 10, turnover: 500000000, marketTimestamp: "2026-11-27T07:04:00Z" }] }, evidence: [] });
const intent = { idempotencyKey: "intent-1", accountId: "paper", strategyId: "s1", symbol: "600000", side: "BUY", quantity: 100 };
const allPassed = () => buildDefaultAdmissionEvaluators({ evidenceUsable: true, quantificationPassed: true, strategyApproved: true, portfolioRiskPassed: true, realTimeConditionsPassed: true, authorizationValid: true, executionReady: true });

function authorizedEngine() {
  const engine = new PaperTradingEngine({ clock });
  const opportunity = engine.discoverOpportunity({ symbol: "600000", opportunityType: "FIXTURE", discoveryReason: "synthetic acceptance only", evidenceIds: ["e1"] });
  for (const state of ["VERIFYING", "QUANTIFIED", "STRATEGY_MATCHED", "RISK_REVIEW"]) engine.opportunities.transition(opportunity.opportunityId, state, { reason: "test fixture", actorRole: "TEST_FIXTURE" });
  const admission = engine.evaluateAdmission({ opportunityId: opportunity.opportunityId, context: { synthetic: true }, gateEvaluators: allPassed() });
  const instruction = { ...intent, authorizationId: "auth-1", authorizationStatus: "AUTHORIZED", riskState: "S0", strategyStatus: "LIMITED_LIVE",
    riskDecision: { status: "PASS", approvedQuantity: 100 }, expiresAt: "2026-11-27T07:10:00Z", evidenceIds: ["e1"] };
  return { engine, opportunity, admission, instruction };
}

test("agent errors and invalid authority are isolated; input is immutable and independently copied", () => {
  const original = input();
  const marketAgent = { agentId: "MARKET_ANALYSIS_AGENT", analyze(value) { value.evidence.push({ evidenceId: "injected" }); throw new Error("private error details"); } };
  const fundamentalAgent = { agentId: "FUNDAMENTAL_ANALYSIS_AGENT", analyze(value) { assert.deepEqual(value.evidence, []); return { ...createAgentReport({ agentId: this.agentId, symbol: value.symbol, status: "READY", asOf: clock(), clock }), tradeAuthorization: true }; } };
  const result = new MultiAgentCoordinator({ clock, marketAgent, fundamentalAgent }).analyzeSymbol(original);
  assert.equal(result.reports.length, 7);
  assert.equal(result.reports[0].status, "ERROR");
  assert.equal(result.reports[1].status, "ERROR");
  assert.ok(result.reports.some((report) => report.agentId === "FACT_VERIFICATION_AGENT"));
  assert.equal(result.tradeAuthorization, false);
  assert.deepEqual(original.evidence, []);
  assert.ok(!JSON.stringify(result).includes("private error details"));
  assert.throws(() => result.inputSnapshot.evidence.push({}), TypeError);
});

test("saved analysis replays deterministically and rejects input or output tampering", () => {
  const saved = new MultiAgentCoordinator({ clock }).analyzeSymbol(input());
  assert.equal(replayAnalysis(saved).status, "MATCHED");
  const changedInput = structuredClone(saved);
  changedInput.inputSnapshot.snapshot.rows[0].lastPrice = 999;
  assert.equal(replayAnalysis(changedInput).status, "MISMATCH");
  const changedOutput = structuredClone(saved);
  changedOutput.reports[0].status = "PENDING";
  assert.equal(replayAnalysis(changedOutput).status, "MISMATCH");
  assert.equal(replayAnalysis({ analysisId: "legacy" }).status, "UNSUPPORTED");
});

test("a moving wall clock is pinned once per analysis so live local runs also replay", () => {
  let tick = 0;
  const saved = new MultiAgentCoordinator({ clock: () => new Date(clock().valueOf() + tick++ * 7) }).analyzeSymbol(input());
  assert.ok(saved.reports.every((report) => report.generatedAt === saved.generatedAt));
  assert.equal(replayAnalysis(saved).status, "MATCHED");
});

test("fact agent blocks future, expired, conflicting and missing independent evidence", () => {
  const valid = { evidenceId: "official", symbol: "600000", sourceId: "official", sourceType: "EXCHANGE_DISCLOSURE", status: "VERIFIED", verification: { verificationScope: "FULL_CONTENT" }, publishedAt: "2026-11-26T07:00:00Z", collectedAt: "2026-11-26T07:01:00Z" };
  const agent = new FactVerificationAgent({ clock });
  assert.equal(agent.analyze({ symbol: "600000", evidence: [valid] }).status, "READY");
  for (const override of [{ publishedAt: "2027-01-01T00:00:00Z" }, { expiresAt: "2026-11-26T00:00:00Z" }, { contradicts: ["other"] }, { duplicateOf: "other" }, { verification: { verificationScope: "FULL_CONTENT", independentEvidenceIds: ["missing"] } }]) {
    const report = agent.analyze({ symbol: "600000", evidence: [{ ...valid, ...override }] });
    assert.equal(report.status, "PENDING_VERIFICATION");
    assert.equal(report.facts.usableCount, 0);
  }
});

test("JSON stores reject stale writers and existing write locks without clobbering committed data", () => {
  const file = path.join(root(), "state.json");
  const first = new JsonFileStore(file, { defaultValue: [] });
  const stale = new JsonFileStore(file, { defaultValue: [] });
  first.write(["committed"]);
  assert.throws(() => stale.write(["lost-update"]), /Concurrent store update/u);
  assert.deepEqual(first.read(), ["committed"]);
  const lock = fs.openSync(`${file}.lock`, "wx");
  try { assert.throws(() => first.write(["clobber"]), /Cannot write JSON store/u); }
  finally { fs.closeSync(lock); fs.unlinkSync(`${file}.lock`); }
  assert.deepEqual(first.read(), ["committed"]);
});

test("broker rolls back orders, positions and idempotency reservations on persistence failure", () => {
  let saved = { orders: [], positions: [] };
  let fail = true;
  const broker = new PaperBroker({ clock, store: { read: () => saved, write(value) { if (fail) throw new Error("disk fault"); saved = structuredClone(value); } } });
  assert.throws(() => broker.submit(intent), /not persisted/u);
  assert.deepEqual(broker.listOrders(), []);
  fail = false;
  broker.submit(intent);
  fail = true;
  assert.throws(() => broker.fill(intent.idempotencyKey, { quantity: 100, price: 10 }), /not persisted/u);
  assert.equal(broker.getOrder(intent.idempotencyKey).filledQuantity, 0);
  assert.equal(broker.getPosition("600000").quantity, 0);
  fail = false;
  broker.fill(intent.idempotencyKey, { quantity: 100, price: 10 });
  assert.equal(broker.getPosition("600000").quantity, 100);
});

test("UNKNOWN blocks new keys; reconciled fills must match positions and terminal orders stay terminal", () => {
  const broker = new PaperBroker({ clock });
  broker.submit(intent);
  broker.markUnknown(intent.idempotencyKey);
  assert.throws(() => broker.submit({ ...intent, idempotencyKey: "another-key" }), /UNKNOWN/u);
  const reconciliation = { state: "ACKNOWLEDGED", filledQuantity: 0, averagePrice: null, positionQuantity: 0, actorRole: "SYSTEM_OPERATOR", reason: "confirmed paper ledger" };
  assert.throws(() => broker.reconcileOrder(intent.idempotencyKey, { ...reconciliation, positionQuantity: 100 }), /discrepancy/u);
  assert.throws(() => broker.reconcileOrder(intent.idempotencyKey, { ...reconciliation, actorRole: "RESEARCH" }), /review/u);
  broker.reconcileOrder(intent.idempotencyKey, reconciliation);
  broker.requestCancel(intent.idempotencyKey);
  broker.fill(intent.idempotencyKey, { quantity: 40, price: 10 });
  assert.equal(broker.getOrder(intent.idempotencyKey).state, "CANCEL_PENDING");
  broker.confirmCancel(intent.idempotencyKey);
  assert.throws(() => broker.acknowledge(intent.idempotencyKey), /SUBMITTED/u);
  assert.equal(broker.getOrder(intent.idempotencyKey).state, "CANCELLED");
});

test("authorization rejects invalid approved quantities and forged/cross-opportunity admission", () => {
  const { engine, opportunity, admission, instruction } = authorizedEngine();
  for (const approvedQuantity of [undefined, NaN, Infinity, 0, -1, 1.5]) assert.throws(() => assertTradeAuthorization({ ...instruction, riskDecision: { status: "PASS", approvedQuantity } }, clock()));
  assert.throws(() => engine.authorizeOpportunity({ opportunityId: opportunity.opportunityId, admissionResult: { ...admission, contextHash: "forged" }, evidenceIds: ["e1"] }), /recorded/u);
  assert.throws(() => engine.authorizeOpportunity({ opportunityId: opportunity.opportunityId, admissionResult: admission, evidenceIds: ["e1"], actorRole: "RESEARCH" }), /RISK_APPROVER/u);
  engine.authorizeOpportunity({ opportunityId: opportunity.opportunityId, admissionResult: admission, evidenceIds: ["e1"] });
  assert.throws(() => engine.submitAuthorizedTrade({ opportunityId: opportunity.opportunityId, instruction: { ...instruction, symbol: "000001" } }), /symbol/u);
  const first = engine.submitAuthorizedTrade({ opportunityId: opportunity.opportunityId, instruction });
  const second = engine.submitAuthorizedTrade({ opportunityId: opportunity.opportunityId, instruction });
  assert.equal(first.orderId, second.orderId);
  assert.equal(engine.broker.listOrders().length, 1);
  assert.throws(() => engine.submitAuthorizedTrade({ opportunityId: opportunity.opportunityId, instruction: { ...instruction, idempotencyKey: "retry-new-key" } }), /intent/u);
});

test("offline workflow and demo never fetch, preserve discovery ids, replay all analyses and render safely", async (t) => {
  let calls = 0;
  t.mock.method(globalThis, "fetch", async () => { calls++; throw new Error("network forbidden in acceptance"); });
  const projectRoot = root();
  const demo = await runDemoWorkflow({ projectRoot });
  assert.equal(demo.cycle.status, "COMPLETE");
  assert.equal(demo.synthetic, true);
  assert.ok(demo.analyses.every((analysis) => analysis.reports.length === 7));
  assert.ok(demo.replays.every((replay) => replay.status === "MATCHED"));
  const again = await runLocalWorkflow({ projectRoot: demo.demoRoot, env: {}, clock });
  assert.deepEqual(again.cycle.opportunities.map((item) => item.opportunityId), demo.cycle.opportunities.map((item) => item.opportunityId));
  assert.equal(again.status.counts.orders, 0);
  assert.equal(calls, 0);
  assert.ok(fs.existsSync(again.files.html));
  assert.ok(fs.readFileSync(again.files.html, "utf8").includes("Content-Security-Policy"));
  assert.equal(escapeHtml('<script>"&'), "&lt;script&gt;&quot;&amp;");
  assert.ok(!fs.existsSync(path.join(demo.demoRoot, "var", "data", "workflow.lock")));
  await assert.rejects(withWorkspaceLock(projectRoot, () => withWorkspaceLock(projectRoot, () => null)), /holds/u);
  await assert.rejects(dataFetchPolicy(false)("https://never-contacted.example"), /DATA_NETWORK_DISABLED/u);
  assert.equal(calls, 0);
});

test("missing caches produce an actionable blocked report without fabricating data", async () => {
  const projectRoot = root();
  const report = await runLocalWorkflow({ projectRoot, env: {}, clock });
  assert.equal(report.cycle.status, "BLOCKED");
  assert.equal(report.orderSubmissionCount, 0);
  assert.equal(report.status.researchReady, false);
  assert.equal(report.analyses.length, 0);
  assert.ok(fs.existsSync(report.files.json));
  const runtime = createLocalRuntime({ projectRoot, env: {}, clock });
  new JsonFileStore(runtime.config.barsFile).write([]);
  await assert.rejects(runLocalWorkflow({ projectRoot, env: {}, clock }), /Bars store/u);
});

test("daily LLM reservation survives router restart and failed calls never refund it", async () => {
  const file = path.join(root(), "llm-budget.json");
  const config = loadLlmConfig({ LLM_ENABLED: "true", LLM_BASE_URL: "https://configured.example/v1", LLM_API_KEY: "test-only-key", LLM_MODEL: "test-only-model" });
  let calls = 0;
  const make = (time = clock) => new ModelRouter({ config, budget: new LlmBudget({ store: new JsonFileStore(file, { defaultValue: { version: 1, days: {} } }), maxCalls: 1, maxReservedTokens: 24000, clock: time }),
    fetchImpl: async () => { calls++; throw new Error("simulated failure"); } });
  const request = { task: "synthesis", messages: [{ role: "user", content: "test" }] };
  await assert.rejects(make().complete(request), /LLM_REQUEST_FAILED/u);
  await assert.rejects(make().complete(request), /LLM_DAILY_BUDGET_EXCEEDED/u);
  assert.equal(calls, 1);
  await assert.rejects(make(() => new Date("2026-11-27T16:00:00Z")).complete(request), /LLM_REQUEST_FAILED/u);
  assert.equal(calls, 2);
  assert.ok(!fs.readFileSync(file, "utf8").includes("test-only-key"));
  new JsonFileStore(file).write({ version: 9, days: {} });
  await assert.rejects(make().complete(request), /LLM_BUDGET_STORE_INVALID/u);
  assert.equal(calls, 2);
});

test("trade review rejects a modified decision snapshot rather than certifying it reproducible", () => {
  const snapshot = createDecisionSnapshot({ snapshotId: "s1", tradeId: "t1", agentDecision: { expectedReturn: 0.1 } }, { clock });
  const changed = structuredClone(snapshot);
  changed.agentDecision.expectedReturn = 999;
  assert.throws(() => reviewTrade({ reviewId: "r1", snapshot: changed, actual: {} }), /integrity/u);
});

test("verified evidence loses verification if its source payload changes", () => {
  const registry = new EvidenceRegistry(clock);
  const source = { sourceId: "synthetic-official", sourceType: "EXCHANGE_DISCLOSURE", canonicalUrl: "urn:synthetic:official", symbol: "600000",
    publishedAt: "2026-11-26T00:00:00Z", collectedAt: "2026-11-26T01:00:00Z", content: "synthetic report", metadata: { operatingRevenue: 100 } };
  const first = registry.ingest(source);
  registry.verify(first.evidenceId, { status: "VERIFIED", verifierRole: "SYSTEM_OPERATOR", verificationNote: "synthetic fixture" });
  assert.equal(registry.isUsable(first.evidenceId), true);
  registry.ingest({ ...source, collectedAt: "2026-11-27T01:00:00Z" });
  assert.equal(registry.isUsable(first.evidenceId), true);
  registry.ingest({ ...source, metadata: { operatingRevenue: 200 } });
  assert.equal(registry.isUsable(first.evidenceId), false);
  assert.equal(registry.get(first.evidenceId).verificationInvalidatedReason, "source_payload_changed");
  assert.throws(() => registry.ingest({ ...source, symbol: "000001" }), /symbol/u);
});

test("paper operational drill rehearses UNKNOWN, partial cancellation, T+1, staged recovery and restart without network", (t) => {
  let calls = 0;
  t.mock.method(globalThis, "fetch", () => { calls++; throw new Error("network forbidden"); });
  const result = runPaperDrill({ projectRoot: root() });
  assert.equal(result.status, "PASSED");
  assert.equal(result.checks.length, 9);
  assert.ok(result.checks.every((check) => check.passed));
  assert.equal(result.synthetic, true);
  assert.equal(result.tradeAuthorization, false);
  assert.equal(calls, 0);
});
