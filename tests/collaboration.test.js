import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { once } from "node:events";
import { MultiAgentCoordinator } from "../agents/coordinator.js";
import { collaborationInput, runLocalCollaboration, runModelCollaboration, verifyCollaboration } from "../agents/collaboration.js";
import { CollaborationService, verifyRecord } from "../operations/collaboration_service.js";
import { createLocalRuntime } from "../operations/local_runtime.js";
import { createWebServer } from "../operations/web_server.js";
import { hashSnapshot } from "../storage/snapshot_integrity.js";
import { JsonFileStore } from "../storage/json_file_store.js";
import { ModelConfigurationService } from "../operations/model_configuration_service.js";
import { MODEL_ROLES } from "../config/model_settings.js";
import { replayAnalysis } from "../agents/replay.js";

const clock = () => new Date("2026-11-30T03:00:00Z");
const evidence = (extra = {}) => ({ evidenceId: "e1", symbol: "600000", sourceId: "official", sourceType: "PUBLIC_FINANCE_NEWS", canonicalUrl: "https://official.example/report",
  publishedAt: "2026-11-30T02:00:00Z", collectedAt: "2026-11-30T02:01:00Z", status: "PENDING", content: "公司公布经营进展，收入增长仍需后续财报验证。", ...extra });
const row = { symbol: "600000", name: "功能验收股", market: "SH", lastPrice: 10, changePercent: 1, turnover: 200000, marketTimestamp: clock().toISOString() };
function material(records = [evidence()], snapshot = { asOf: clock().toISOString(), rows: [row] }) {
  return collaborationInput(new MultiAgentCoordinator({ clock }).analyzeSymbol({ symbol: "600000", snapshot, evidence: records }, { persist: false, collaborative: false }));
}
function mockRouter(calls, fact = []) {
  return { complete: async ({ task, messages }) => {
    const context = JSON.parse(messages[1].content); calls.push({ task, context });
    return { provider: "synthetic", model: "offline", content: JSON.stringify(task === "fact" ? { concerns: typeof fact === "function" ? fact(context) : fact }
      : { hypotheses: [{ text: "经营改善仅为待验证假设，若后续现金流走弱则失效。", citations: [context.references.find(r => r.kind === "DOCUMENT").id] }] }) };
  } };
}
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "domain-collab-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const env = { LLM_ENABLED: "false", DATA_NETWORK_ENABLED: "false", QUOTE_NETWORK_ENABLED: "false", COLLECTION_NETWORK_ENABLED: "false", BUSINESS_SCHEDULE_ENABLED: "false" };
  const runtimeFactory = () => createLocalRuntime({ projectRoot: root, env, clock });
  const rt = runtimeFactory(); rt.marketSnapshotStore.write({ asOf: clock().toISOString(), rows: [row] });
  const service = new CollaborationService({ runtimeFactory, clock });
  const request = { kind: "collaborate", symbol: "600000", confirm: true, useLlm: false, policy: "strict", maxRounds: 3 };
  return { root, env, rt, runtimeFactory, service, request, clock };
}

test("seven stock professions revise the previous round with linked doubts, without upgrading evidence", () => {
  const input = material(), result = runLocalCollaboration(input, { policy: "relaxed" });
  assert.equal(result.roles.length, 7); assert.ok(result.roles.some(r => r.task === "quant"));
  assert.ok(result.rounds.length >= 2); assert.equal(result.rounds[1].previousRoundHash, result.rounds[0].hash);
  const change = result.rounds[1].draft.changes.find(c => c.action === "QUALIFY" && c.questionIds.length);
  assert.ok(change); assert.ok(result.rounds[0].questions.some(q => change.questionIds.includes(q.questionId) && q.assignedTo === "news"));
  assert.equal(result.inputSnapshot.references.find(r => r.id === "e1").verified, false);
  assert.equal(result.tradeAuthorization, false); assert.equal(verifyCollaboration(result), true);
});

test("relaxed versus strict acceptance compares the identical claim pool, never accuracy", () => {
  const result = runLocalCollaboration(material(), { policy: "relaxed" });
  assert.equal(result.comparison.relaxed.total, result.comparison.strict.total);
  assert.ok(result.comparison.relaxed.accepted > result.comparison.strict.accepted);
  assert.match(result.comparison.meaning, /不是准确率/);
  assert.equal(result.finalReport.qualityChecks.truthOrProfitVerified, false);
});

test("verified literal excerpts remain source records and do not claim semantic truth", () => {
  const result = runLocalCollaboration(material([evidence({ status: "VERIFIED", verification: { verificationScope: "FULL_CONTENT" } })]));
  const excerpt = result.finalReport.observations.find(c => c.type === "SOURCE_EXCERPT");
  assert.ok(excerpt); assert.equal(excerpt.text, evidence().content); assert.equal(excerpt.verification.semanticTruthVerified, false);
});

test("bad independent verification remains unusable under collaborative consensus", () => {
  const input = material([evidence({ status: "VERIFIED", verification: { verificationScope: "FULL_CONTENT", independentEvidenceIds: ["missing"] } })]);
  assert.equal(input.references.find(r => r.id === "e1").verified, false);
  assert.ok(runLocalCollaboration(input).finalReport.unresolved.some(d => d.classification === "待核验来源摘录"));
});

test("conflicting, future, expired, duplicate and rejected documents are withdrawn under both rules", () => {
  for (const extra of [{ contradicts: ["other"] }, { publishedAt: "2026-12-01T00:00:00Z" }, { expiresAt: "2026-11-29T00:00:00Z" }, { duplicateOf: "other" }, { status: "REJECTED" }]) {
    const result = runLocalCollaboration(material([evidence(extra)]), { policy: "relaxed" });
    for (const policy of ["relaxed", "strict"]) assert.equal(result.rounds.at(-1).consensus[policy].decisions.find(d => d.claimId === result.rounds[0].draft.claims.find(c => c.citations.includes("e1")).claimId).decision, "WITHDRAWN");
  }
});

test("fact role failure is a veto, not an abstention overridden by majority", () => {
  const input = structuredClone(material()); input.reports.find(r => r.agentId === "FACT_VERIFICATION_AGENT").status = "ERROR";
  const result = runLocalCollaboration(input, { policy: "relaxed" });
  assert.equal(result.comparison.relaxed.accepted, 0);
});

test("empty or wholly rejected material cannot masquerade as consensus; rounds are bounded", () => {
  const input = material([], null), result = runLocalCollaboration(input);
  assert.equal(result.stopReason, "NO_MATERIALS"); assert.equal(result.rounds.length, 2); assert.equal(result.comparison.strict.acceptanceRate, null);
  assert.equal(runLocalCollaboration(material([evidence({ status: "REJECTED" })], null)).stopReason, "NO_SUPPORTED_CLAIMS");
  for (const maxRounds of [1, 4]) assert.throws(() => runLocalCollaboration(input, { maxRounds }));
});

test("optional model chain uses three configured professions once and hands preceding work downstream", async () => {
  const calls = [], checkpoints = [], result = await runModelCollaboration(material(), { router: mockRouter(calls), maxInputBytes: 24000, checkpoint: async e => checkpoints.push(e.type) });
  assert.deepEqual(calls.map(c => c.task), ["fundamental", "fact", "strategy"]);
  assert.ok(calls[1].context.claims.some(c => c.owner === "fundamental" && c.type === "HYPOTHESIS"));
  assert.ok(calls[2].context.priorDomainContributions.fact);
  assert.equal(checkpoints[0], "MODEL_RESERVED"); assert.equal(result.modelCalls.length, 3);
  assert.equal(verifyCollaboration(result), true); assert.equal(result.tradeAuthorization, false);
});

test("model fact doubts assign the stock owner and force withdrawal in the next revision", async () => {
  const result = await runModelCollaboration(material(), { router: mockRouter([], c => [{ claimId: c.claims.find(c => c.type === "HYPOTHESIS").claimId, reason: "缺少现金流原文支持" }]), maxInputBytes: 24000 });
  const doubt = result.rounds[0].questions.find(q => q.code === "MODEL_CONCERN");
  assert.equal(doubt.assignedTo, "fundamental");
  assert.ok(result.rounds[1].draft.changes.some(c => c.action === "WITHDRAW" && c.questionIds.includes(doubt.questionId)));
});

test("malformed outputs and failed checker fail closed, omit raw errors, and never retry", async () => {
  let count = 0;
  const result = await runModelCollaboration(material(), { maxInputBytes: 24000, router: { complete: async ({ task }) => {
    count++; if (task === "fact") throw Object.assign(new Error("SECRET-KEY"), { code: "LLM_HTTP_401" });
    return { content: '{"hypotheses":[{"text":"假设","citations":["invented"]}]}' };
  } } });
  assert.equal(count, 3); assert.equal(result.comparison.relaxed.accepted, 0); assert.equal(result.modelCalls.every(c => c.status === "FAILED"), true);
  assert.doesNotMatch(JSON.stringify(result), /SECRET-KEY/);
});

test("cancellation after a response prevents subsequent paid roles", async () => {
  const controller = new AbortController(), calls = [];
  await assert.rejects(runModelCollaboration(material(), { router: mockRouter(calls), maxInputBytes: 24000, signal: controller.signal,
    checkpoint: async e => { if (e.type === "MODEL_RESULT") controller.abort(); } }), { code: "COLLABORATION_CANCELLED" });
  assert.equal(calls.length, 1);
});

test("integrity verification rejects changed round and recomputed-but-invalid checks or final report", () => {
  const original = runLocalCollaboration(material());
  const changed = structuredClone(original); changed.rounds[0].checks[0].verified = false;
  assert.equal(verifyCollaboration(changed), false);
  const forged = structuredClone(original); forged.finalReport.summary = "全部真实可靠"; const { hash, ...body } = forged; forged.hash = hashSnapshot(body);
  assert.equal(verifyCollaboration(forged), false);
});

test("new collaboration analysis and legacy 1.2 reports both replay locally without model requests", () => {
  const input = { symbol: "600000", snapshot: { asOf: clock().toISOString(), rows: [row] }, evidence: [evidence()] };
  for (const collaborative of [false, true]) {
    const analysis = new MultiAgentCoordinator({ clock }).analyzeSymbol(input, { collaborative });
    assert.equal(replayAnalysis(analysis).status, "MATCHED"); assert.equal(replayAnalysis(analysis).llmReplayed, false);
  }
});

test("oversized model context stops requests instead of silently increasing the input budget", async () => {
  let calls = 0;
  const result = await runModelCollaboration(material(), { maxInputBytes: 100, router: { complete: () => { calls++; } } });
  assert.equal(calls, 0); assert.ok(result.modelCalls.every(c => c.reason === "LLM_INPUT_LIMIT"));
});

test("inactive events are withdrawn even under relaxed source rules", () => {
  for (const eventStatus of ["EXPIRED", "INVALIDATED", "PRICED_IN"]) {
    const result = runLocalCollaboration(material([evidence({ eventStatus })], null), { policy: "relaxed" });
    assert.equal(result.stopReason, "NO_SUPPORTED_CLAIMS");
  }
});

test("sessions persist, survive restart, deduplicate, verify and reject corrupted storage", async t => {
  const f = fixture(t), first = await f.service.run(f.request), restarted = new CollaborationService(f);
  assert.equal(verifyRecord(first), true); assert.equal(restarted.verify(first.sessionId), true);
  assert.equal((await restarted.run(f.request)).reused, true); assert.equal(restarted.list().length, 1);
  const saved = JSON.parse(fs.readFileSync(f.rt.config.collaborationsFile, "utf8")); saved.items[0].status = "FORGED";
  fs.writeFileSync(f.rt.config.collaborationsFile, JSON.stringify(saved));
  assert.throws(() => restarted.list(), { code: "COLLABORATION_STORE_INVALID" });
});

test("cancelled reservation is saved and cannot be replayed by a repeated click", async t => {
  const f = fixture(t), controller = new AbortController(); controller.abort();
  const record = await f.service.run(f.request, () => {}, controller.signal);
  assert.equal(record.status, "CANCELLED"); assert.equal(record.modelCalls.length, 0); assert.equal(verifyRecord(record), true);
  assert.equal((await f.service.run(f.request)).reused, true);
});

test("failed persistence prevents starting any model work", async t => {
  const f = fixture(t); let requests = 0;
  f.service.store = () => ({ read: () => ({ version: 1, items: [] }), write: () => { throw new Error("disk unavailable"); } });
  f.service.router = { complete: () => { requests++; } };
  await assert.rejects(f.service.run(f.request), /disk unavailable/); assert.equal(requests, 0);
});

async function paidFixture(t, failFirst = false) {
  const f = fixture(t); f.env.LLM_UNLIMITED = "true";
  const settings = new ModelConfigurationService(f);
  const tasks = MODEL_ROLES.map(r => r.task);
  const routes = Object.fromEntries(tasks.map(task => [task, { provider: "saved", model: task, fallback: { provider: "saved", model: "fallback" } }]));
  await settings.save({ revision: settings.get().revision, enabled: true,
    providers: [{ id: "saved", name: "本地验收模型", baseUrl: "https://saved.example/v1", apiKey: "synthetic-persisted-key", defaultModel: "fundamental", models: [...tasks, "fallback"] }], routes });
  f.rt.evidence.ingest(evidence());
  new JsonFileStore(f.rt.config.barsFile).write({ "600000": [{ timestamp: "2026-11-27T07:00:00Z", open: 10, high: 11, low: 9, close: 10, volume: 100 }] });
  const calls = [];
  const service = new CollaborationService({ ...f, fetchImpl: async (url, options) => {
    const body = JSON.parse(options.body), context = JSON.parse(body.messages[1].content);
    const saved = JSON.parse(fs.readFileSync(f.rt.config.collaborationsFile, "utf8")).items[0];
    assert.equal(saved.events.at(-1).type, "MODEL_RESERVED", "reservation must hit disk before transport");
    calls.push({ url, key: options.headers.authorization, model: body.model });
    if (failFirst && calls.length === 1) return new Response("synthetic", { status: 503 });
    const content = body.model === "fact" ? { concerns: [] } : { hypotheses: [{ text: "业绩仍待后续财报验证，若现金流转弱则假设失效。", citations: [context.references.find(r => r.kind === "DOCUMENT").id] }] };
    return Response.json({ choices: [{ finish_reason: "stop", message: { content: JSON.stringify(content) } }] });
  } });
  return { ...f, service, calls, request: { ...f.request, useLlm: true } };
}

test("paid collaboration uses saved per-role routes, persists before transport and never replays on restart", async t => {
  const f = await paidFixture(t), record = await f.service.run(f.request);
  assert.equal(f.calls.length, 3); assert.deepEqual(f.calls.map(c => c.model), ["fundamental", "fact", "strategy"]);
  assert.ok(f.calls.every(c => c.url === "https://saved.example/v1/chat/completions" && c.key === "Bearer synthetic-persisted-key"));
  assert.equal(verifyRecord(record), true); assert.doesNotMatch(JSON.stringify(record), /synthetic-persisted-key/);
  assert.equal(record.modelConfigurationRevision, 1);
  const restarted = new CollaborationService({ ...f, fetchImpl: async () => { throw new Error("must not replay"); } });
  assert.equal((await restarted.run(f.request)).reused, true); assert.equal(f.calls.length, 3);
});

test("a configured fallback is deliberately not called in the bounded collaboration workflow", async t => {
  const f = await paidFixture(t, true), record = await f.service.run(f.request);
  assert.equal(f.calls.length, 3); assert.ok(f.calls.every(c => c.model !== "fallback"));
  assert.equal(record.modelCalls[0].status, "FAILED"); assert.equal(record.status, "PARTIAL");
});

test("paid flow cannot call a provider when its durable reservation fails", async t => {
  const f = await paidFixture(t);
  const original = f.service.store.bind(f.service);
  f.service.store = rt => { const store = original(rt); return { read: () => store.read(), write: value => {
    if (value.items[0].events.some(e => e.type === "MODEL_RESERVED")) throw new Error("reservation disk failure");
    return store.write(value);
  } }; };
  await assert.rejects(f.service.run(f.request), /reservation disk failure/);
  assert.equal(f.calls.length, 0);
  assert.equal(new CollaborationService(f).list()[0].status, "INTERRUPTED", "last durable record must remain non-successful");
});

test("cancel after first paid result retains that result and does not spend on later roles or restart", async t => {
  const f = await paidFixture(t), controller = new AbortController();
  const record = await f.service.run(f.request, stage => { if (stage.includes("本次结果已保存")) controller.abort(); }, controller.signal);
  assert.equal(record.status, "CANCELLED"); assert.equal(record.modelCalls.length, 1); assert.equal(f.calls.length, 1);
  assert.equal(verifyRecord(record), true); assert.equal(new CollaborationService(f).verify(record.sessionId), true);
  assert.equal((await f.service.run(f.request)).reused, true); assert.equal(f.calls.length, 1);
});

test("HTTP collaborative jobs require confirmation and session protection, then expose durable source-checkable reports", async t => {
  const f = fixture(t), server = createWebServer({ projectRoot: f.root, env: f.env, clock });
  server.listen(0, "127.0.0.1"); await once(server, "listening"); t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}/api/v1`;
  const session = (await (await fetch(`${base}/bootstrap`)).json()).data;
  const post = body => fetch(`${base}/jobs`, { method: "POST", headers: { "content-type": "application/json", "x-workspace-token": session.sessionToken }, body: JSON.stringify(body) });
  assert.equal((await fetch(`${base}/jobs`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(f.request) })).status, 403);
  assert.equal((await post({ ...f.request, confirm: false })).status, 400);
  const response = await post(f.request); assert.equal(response.status, 202);
  const job = (await response.json()).data;
  let completed;
  for (let n = 0; n < 50; n++) { completed = (await (await fetch(`${base}/jobs/${job.jobId}`)).json()).data; if (!["RUNNING", "QUEUED"].includes(completed.status)) break; await new Promise(resolve => setTimeout(resolve, 10)); }
  assert.ok(completed.result?.sessionId, JSON.stringify(completed));
  const list = (await (await fetch(`${base}/collaborations?symbol=600000`)).json()).data; assert.equal(list.items.length, 1);
  const record = (await (await fetch(`${base}/collaborations/${completed.result.sessionId}`)).json()).data;
  assert.equal(record.result.roles.length, 7); assert.equal(record.tradeAuthorization, false);
  assert.equal((await (await fetch(`${base}/collaborations/${completed.result.sessionId}/verify`)).json()).data.matched, true);
});
