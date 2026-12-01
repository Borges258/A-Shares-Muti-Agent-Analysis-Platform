import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { once } from "node:events";
import { ProductStore } from "../storage/product_store.js";
import { JsonFileStore } from "../storage/json_file_store.js";
import { createLocalRuntime } from "../operations/local_runtime.js";
import { createWebServer } from "../operations/web_server.js";
import { researchInput } from "../operations/research_input.js";
import { ForecastService } from "../operations/forecast_service.js";
import { BusinessPipeline } from "../operations/business_pipeline.js";
import { IndexMarketCollector, INDEX_CATALOG } from "../data/index_market.js";
import { IndexService } from "../operations/index_service.js";
import { loadLlmConfig } from "../config/llm_config.js";
import { LlmBudget } from "../agents/llm_budget.js";
import { ModelRouter } from "../agents/model_router.js";
import { MultiAgentCoordinator } from "../agents/coordinator.js";

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "product-ready-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const clock = () => new Date("2026-11-27T02:00:00Z");
  const env = { DATA_NETWORK_ENABLED: "false", COLLECTION_NETWORK_ENABLED: "false", QUOTE_NETWORK_ENABLED: "false", LLM_ENABLED: "false" };
  const runtimeFactory = () => createLocalRuntime({ projectRoot: root, env, clock });
  const rt = runtimeFactory();
  const row = { symbol: "600000", name: "测试股票", lastPrice: 10, turnover: 100, marketTimestamp: "2026-11-26T07:00:00Z" };
  rt.marketSnapshotStore.write({ rows: [row], asOf: row.marketTimestamp });
  const live = { row: { ...row, lastPrice: 11, marketTimestamp: clock().toISOString() }, stale: false, bars: [], dailyHistoryReady: false };
  return { root, env, clock, rt, runtimeFactory, live };
}

test("unlimited LLM removes total quotas, retains usage, deduplication and per-request protection", async (t) => {
  const f = fixture(t), config = loadLlmConfig({ LLM_ENABLED: "true", LLM_UNLIMITED: "true", LLM_BASE_URL: "https://model.example/v1", LLM_API_KEY: "synthetic-key", LLM_MODEL: "my-model", LLM_MAX_CALLS: "1", LLM_MAX_RESERVED_TOKENS: "1" });
  const store = new JsonFileStore(path.join(f.root, "usage.json"), { defaultValue: { version: 1, days: {} } });
  const budget = new LlmBudget({ store, clock: f.clock, maxCalls: 1, maxReservedTokens: 1, unlimited: true });
  let calls = 0;
  const router = new ModelRouter({ config, budget, fetchImpl: async () => { calls++; return Response.json({ choices: [{ message: { content: "仅供研究" }, finish_reason: "stop" }] }); } });
  const request = (content) => router.complete({ task: "news", messages: [{ role: "user", content }] });
  await Promise.all([request("A"), request("A")]); await request("B");
  assert.equal(calls, 2); assert.equal(Object.values(store.read().days)[0].calls, 2);
  assert.equal(router.status().dailyBudgetEnforced, false);
  await assert.rejects(router.complete({ task: "news", messages: [{ role: "user", content: "C" }], maxOutputTokens: 99999 }), { code: "LLM_OUTPUT_LIMIT" });
  assert.equal(calls, 2);
});

test("point-in-time research uses newer live prices without altering the old store or mutable input", (t) => {
  const f = fixture(t);
  const captured = researchInput({ runtime: f.rt, symbol: "600000", quoteProvider: () => f.live, clock: f.clock });
  assert.equal(captured.snapshot.rows[0].lastPrice, 11);
  assert.equal(captured.metadata.source, "live-quote-channel");
  f.live.row.lastPrice = 12;
  assert.equal(captured.snapshot.rows[0].lastPrice, 11);
  assert.equal(f.rt.marketSnapshotStore.read().rows[0].lastPrice, 10);
  assert.throws(() => { captured.snapshot.rows[0].lastPrice = 0; });
});

test("forecast captures the same live quote and blocks a failed latest channel before requesting a model", async (t) => {
  const f = fixture(t), service = new ForecastService({ ...f, quoteProvider: () => f.live });
  const report = await service.generate({ symbol: "600000" });
  assert.equal(report.referencePrice, 11); assert.equal(report.asOf, f.clock().toISOString());
  assert.equal(report.researchInput.source, "live-quote-channel");
  assert.equal(report.inputSnapshot.quote.price, 11);
  f.live.row.lastPrice = 12; f.live.quoteError = "QUOTE_UNAVAILABLE";
  const failed = await service.generate({ symbol: "600000" });
  assert.ok(failed.blockers.includes("LIVE_QUOTE_UNAVAILABLE_OR_STALE"));
  assert.equal(failed.llmAttempted, false);
});

test("invalid history containers fail closed instead of becoming empty research data", (t) => {
  const f = fixture(t); new JsonFileStore(f.rt.config.barsFile).write([]);
  assert.throws(() => researchInput({ runtime: f.rt, symbol: "600000", clock: f.clock }), { code: "COLLECTION_INVALID_BARS" });
});

test("SQLite settings compare revisions; interrupted jobs survive restart without re-execution", (t) => {
  const f = fixture(t), file = path.join(f.root, "product.sqlite"), store = new ProductStore(file);
  assert.equal(store.saveSettings("preferences", { watch: ["600000"] }, 0).revision, 1);
  assert.throws(() => store.saveSettings("preferences", { watch: [] }, 0), { code: "CONFLICT" });
  store.saveJob({ jobId: "one", createdAt: f.clock().toISOString(), status: "RUNNING", stage: "request sent" }); store.close();
  const restarted = new ProductStore(file), jobs = restarted.recoverJobs(f.clock().toISOString());
  assert.equal(jobs[0].status, "INTERRUPTED"); assert.deepEqual(restarted.settings("preferences", {}).watch, ["600000"]); restarted.close();
});

test("product database backup verifies integrity and restores settings without overwriting originals", (t) => {
  const f = fixture(t), file = path.join(f.root, "backup-source.sqlite"), backup = path.join(f.root, "backups", "snapshot.sqlite");
  const store = new ProductStore(file); store.saveSettings("preferences", { watch: ["600000"] }, 0);
  assert.equal(store.backup(backup).verified, true);
  store.saveSettings("preferences", { watch: [] }, 1);
  const restored = new ProductStore(backup);
  assert.deepEqual(restored.settings("preferences", {}).watch, ["600000"]);
  assert.deepEqual(store.settings("preferences", {}).watch, []);
  assert.throws(() => store.backup(backup)); store.close(); restored.close();
});

test("settings revision is owned by SQLite and cannot be shadowed by payload", t => {
  const f = fixture(t), store = new ProductStore(path.join(f.root, "reserved-revision.sqlite"));
  assert.equal(store.settings("test", { revision: 900 }).revision, 0);
  const saved = store.saveSettings("test", { revision: 900, value: "first" }, 0);
  assert.equal(saved.revision, 1); assert.equal(store.settings("test").revision, 1);
  assert.equal(store.saveSettings("test", { ...saved, value: "second" }, 1).revision, 2);
  assert.throws(() => store.saveSettings("test", {}, 1), { code: "CONFLICT" });
});

test("index collector batches fixed A-share indices and tolerates partial missing rows", async (t) => {
  const f = fixture(t); let calls = 0;
  const fields = Array(32).fill("0"); fields[0] = "index"; fields[2] = "3200"; fields[3] = "3300"; fields[30] = "2026-11-27"; fields[31] = "10:00:00";
  const collector = new IndexMarketCollector({ config: { ...f.rt.config.collection, networkEnabled: true }, clock: f.clock, fetchImpl: async (url) => {
    calls++; assert.ok(url.includes("sh000001,sz399001,sz399006")); return new Response(`var hq_str_sh000001="${fields.join(",")}";`);
  } });
  const result = await collector.collect();
  assert.equal(calls, 1); assert.equal(result[0].row.lastPrice, 3300); assert.equal(result[1].row, null); assert.equal(result[1].error, "INDEX_UNAVAILABLE");
});

test("index passive reads are offline, refresh deduplicates, failure retains old quotes and restart is stale", async (t) => {
  const f = fixture(t); let now = f.clock().valueOf(), calls = 0, fail = false;
  const configFactory = () => ({ ...f.rt.config, quotes: { ...f.rt.config.quotes, networkEnabled: true } });
  const options = { configFactory, clock: () => new Date(now), collectorFactory: () => ({ collect: async () => {
    calls++; if (fail) throw new Error("private transport detail");
    return INDEX_CATALOG.map((i) => ({ ...i, row: { ...i, lastPrice: 3300, changePercent: 1, marketTimestamp: f.clock().toISOString() } }));
  } }) };
  const service = new IndexService(options); service.snapshot(); assert.equal(calls, 0);
  await Promise.all([service.refresh(), service.refresh()]); assert.equal(calls, 1);
  now += 16000; fail = true; await service.refresh();
  assert.equal(service.snapshot().items[0].row.lastPrice, 3300); assert.equal(service.snapshot().items[0].stale, true);
  assert.equal(JSON.stringify(service.snapshot()).includes("private"), false);
  assert.equal(new IndexService(options).snapshot().items[0].stale, true);
});

test("per-expert auxiliary analysis invokes only the selected configured route and cannot grant trading", async () => {
  const tasks = [];
  const coordinator = new MultiAgentCoordinator({ modelRouter: { complete: async ({ task }) => { tasks.push(task); return { content: "未核验材料仅供观察", provider: "mine", model: "mine" }; } } });
  const result = await coordinator.analyzeSymbolWithLlm({ symbol: "600000", snapshot: null, evidence: [], strategies: [] }, { task: "fundamental" });
  assert.deepEqual(tasks, ["fundamental"]); assert.equal(result.llmResearch.task, "fundamental"); assert.equal(result.tradeAuthorization, false);
  assert.equal(result.reports.length, 7);
});

test("pipeline cancellation prevents subsequent stages and paid work", async (t) => {
  const f = fixture(t), controller = new AbortController(); controller.abort(); let forecasts = 0;
  const pipeline = new BusinessPipeline({ ...f, forecastFactory: () => ({ generate: async () => { forecasts++; }, evaluate: async () => {} }) });
  const result = await pipeline.run({ symbol: "600000" }, () => {}, controller.signal);
  assert.equal(result.status, "CANCELLED"); assert.equal(forecasts, 0); assert.equal(pipeline.runs()[0].status, "CANCELLED");
});

test("HTTP stock analysis consumes the displayed live quote rather than the old persistent market snapshot", async (t) => {
  const f = fixture(t);
  const quotes = { entries: new Map([["600000", { row: f.live.row }]]), packet: () => f.live,
    snapshot: () => ({ items: [f.live] }), close: () => {} };
  const server = createWebServer({ projectRoot: f.root, env: f.env, clock: f.clock, quoteFactory: () => quotes });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  const base = `http://127.0.0.1:${server.address().port}/api/v1`;
  const get = async (route) => (await (await fetch(base + route)).json()).data;
  try {
    const token = (await get("/bootstrap")).sessionToken;
    await get("/quotes/snapshot?symbols=600000");
    const response = await fetch(base + "/jobs", { method: "POST", headers: { "content-type": "application/json", "x-workspace-token": token }, body: JSON.stringify({ kind: "analyze", symbol: "600000" }) });
    const created = (await response.json()).data; assert.equal(response.status, 202);
    let job;
    for (let i = 0; i < 50; i++) { job = await get(`/jobs/${created.jobId}`); if (!["RUNNING", "QUEUED"].includes(job.status)) break; await new Promise((r) => setTimeout(r, 10)); }
    assert.equal(job.status, "SUCCEEDED");
    const record = f.rt.analysisStore.read().find((a) => a.analysisId === job.result.analysisId);
    assert.equal(record.inputSnapshot.snapshot.rows[0].lastPrice, 11);
    assert.equal((await get(`/analyses/${record.analysisId}`)).marketAsOf, f.clock().toISOString());
    assert.equal(f.rt.marketSnapshotStore.read().rows[0].lastPrice, 10);
  } finally { await new Promise((resolve) => server.close(resolve)); }
});

test("HTTP preferences and schedule are versioned, protected and effective after restart without network", async (t) => {
  const f = fixture(t); let server;
  const start = async () => { server = createWebServer({ projectRoot: f.root, env: f.env, clock: f.clock }); server.listen(0, "127.0.0.1"); await once(server, "listening"); return `http://127.0.0.1:${server.address().port}/api/v1`; };
  let base = await start();
  const get = async (route) => (await (await fetch(base + route)).json()).data;
  let token = (await get("/bootstrap")).sessionToken;
  const post = async (route, input, key = token) => { const response = await fetch(base + route, { method: "POST", headers: { "content-type": "application/json", "x-workspace-token": key }, body: JSON.stringify(input) }); return { code: response.status, ...(await response.json()) }; };
  try {
    const pref = { revision: 0, watch: ["600000"], theme: "dark", colors: "cn" };
    assert.equal((await post("/preferences", pref, "wrong")).code, 403);
    assert.equal((await post("/preferences", pref)).code, 200); assert.equal((await post("/preferences", pref)).code, 409);
    const settings = await get("/services/settings"); settings.symbols = ["600000"]; settings.newsIntervalMin = 120;
    assert.equal((await post("/services/settings", settings)).code, 200);
    assert.equal((await post("/services/settings", { ...settings, revision: 1, enabled: true })).code, 400);
    assert.equal((await get("/business/status")).intervals.news, 120 * 60000);
    await new Promise((resolve) => server.close(resolve)); base = await start(); token = (await get("/bootstrap")).sessionToken;
    assert.equal((await get("/preferences")).theme, "dark"); assert.equal((await get("/services/settings")).revision, 1);
    assert.equal((await get("/indices")).items.length, 3);
    assert.equal((await post("/indices/refresh", {})).code, 422);
  } finally { await new Promise((resolve) => server.close(resolve)); }
});
