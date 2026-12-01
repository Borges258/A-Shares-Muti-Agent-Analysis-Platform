import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { once } from "node:events";
import { loadBusinessConfig } from "../config/business_config.js";
import { createLocalRuntime } from "../operations/local_runtime.js";
import { JsonFileStore } from "../storage/json_file_store.js";
import { CollectionCache } from "../data/collection_cache.js";
import { SymbolMarketCollector, validateBars } from "../data/symbol_market.js";
import { ForecastService } from "../operations/forecast_service.js";
import { BusinessPipeline } from "../operations/business_pipeline.js";
import { BusinessScheduler } from "../operations/business_scheduler.js";
import { createWebServer } from "../operations/web_server.js";

const initial = "2026-11-27T08:00:00Z";
const output = { direction: "UP", thesis: "未核验材料[1]支持谨慎偏多假设，不构成确定判断", risks: ["财务数字待核验", "市场可能反向波动"], invalidation: "出现相反公告或行情失效", citations: [1] };
function fixture(t, overrides = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "quant-business-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  let now = new Date(initial);
  const clock = () => now;
  const env = { LLM_ENABLED: "true", LLM_API_KEY: "never-print-test-key", LLM_BASE_URL: "https://model.example/v1", LLM_MODEL: "configured-brain", COLLECTION_NETWORK_ENABLED: "true", ...overrides };
  const runtimeFactory = () => createLocalRuntime({ projectRoot: root, env, clock });
  const rt = runtimeFactory();
  const bars = Array.from({ length: 25 }, (_, i) => ({ timestamp: new Date(Date.parse("2026-11-03T07:00:00Z") + i * 86400000).toISOString(), open: 10, high: 12, low: 9, close: 10 + i / 100, volume: 100, sourceId: "fixture" }));
  rt.marketSnapshotStore.write({ asOf: initial, rows: [{ symbol: "600000", name: "浦发银行", lastPrice: 10, marketTimestamp: initial }] });
  new JsonFileStore(rt.config.barsFile).write({ "600000": bars });
  const cache = new CollectionCache({ store: new JsonFileStore(rt.config.collectionCacheFile, { defaultValue: { version: 1, documents: [], sources: {} } }), clock });
  cache.update({ symbol: "600000", scope: "financials", sourceId: "test-source", records: [{ canonicalUrl: "https://reports.example/quarter", title: "浦发银行季报", content: "浦发银行季报财务数据待核验", publishedAt: "2026-11-26T01:00:00Z", sourceType: "FINANCIAL_REPORT" }] });
  return { root, env, clock, runtimeFactory, bars, cache, setTime: (value) => { now = new Date(value); } };
}
test("business configuration requires explicit bounded schedule and never enables paid calls by default", () => {
  const config = loadBusinessConfig(); assert.equal(config.enabled, false); assert.equal(config.autoLlm, false); assert.equal(config.autoSearch, false);
  for (const input of [{ BUSINESS_SCHEDULE_ENABLED: "true" }, { BUSINESS_SYMBOLS: "600000,600000" }, { BUSINESS_SYMBOLS: "600000,600001,600002,600003,600004,600005" }, { BUSINESS_MARKET_INTERVAL_MIN: "1" }, { BUSINESS_AUTO_LLM: "yes" }]) assert.throws(() => loadBusinessConfig(input));
});
test("single-symbol transport parses genuine timestamps and unadjusted bounded daily bars in two requests", async () => {
  let calls = 0;
  const { loadCollectionConfig } = await import("../config/collection_config.js");
  const collector = new SymbolMarketCollector({ config: loadCollectionConfig({ COLLECTION_NETWORK_ENABLED: "true" }), clock: () => new Date(initial), fetchImpl: async (url) => {
    calls++;
    if (url.includes("hq.sinajs.cn")) {
      const fields = Array(33).fill("0"); Object.assign(fields, { 0: "BANK", 1: "10", 2: "10", 3: "10.5", 4: "11", 5: "9", 8: "100", 9: "1000", 30: "2026-11-27", 31: "15:00:00" });
      return new Response(`var hq_str_sh600000="${fields.join(",")}";`);
    }
    assert.equal(new URL(url).searchParams.get("fqt"), "0");
    return Response.json({ data: { code: "600000", klines: ["2026-11-26,10,10.5,11,9,100,1000", "2026-11-27,10,10.5,11,9,100,1000"] } });
  } });
  const result = await collector.collect("600000"); assert.equal(result.row.lastPrice, 10.5); assert.equal(result.row.changePercent.toFixed(0), "5"); assert.equal(result.bars.length, 2); assert.equal(calls, 2);
  assert.equal(result.row.marketTimestamp, "2026-11-27T07:00:00.000Z");
  assert.throws(() => validateBars([{ timestamp: initial, open: 10, close: 10, high: 9, low: 8, volume: 1 }], new Date(initial)));
});
test("forecast uses one configured model and full source/analysis lineage, but never authorizes orders", async (t) => {
  const f = fixture(t); let calls = 0;
  const service = new ForecastService({ ...f, fetchImpl: async (url, options) => {
    calls++; assert.equal(url, "https://model.example/v1/chat/completions"); assert.equal(JSON.parse(options.body).model, "configured-brain");
    assert.ok(JSON.parse(options.body).messages[0].content.includes("不可信"));
    return Response.json({ choices: [{ message: { content: JSON.stringify(output) }, finish_reason: "stop" }] });
  } });
  const first = await service.generate({ symbol: "600000", useLlm: true });
  assert.equal(first.status, "TENTATIVE"); assert.equal(first.direction, "UP"); assert.equal(first.probability, null); assert.equal(first.expectedReturn, null); assert.equal(first.tradeAuthorization, false); assert.equal(first.execution.executable, false);
  assert.equal(first.references[0].status, "PENDING"); assert.ok(first.analysisId); assert.equal(calls, 1);
  const restarted = new ForecastService({ ...f, fetchImpl: async () => { throw new Error("Must not call again"); } });
  assert.equal((await restarted.generate({ symbol: "600000", useLlm: true })).reused, true);
  assert.equal(f.runtimeFactory().broker.listOrders().length, 0);
  assert.equal(JSON.stringify(first).includes("never-print"), false);
});
test("stale/missing data blocks prediction before any paid request, local observation is not a model forecast", async (t) => {
  const f = fixture(t); let calls = 0;
  const service = new ForecastService({ ...f, router: { complete: async () => { calls++; return { content: JSON.stringify(output) }; } } });
  const local = await service.generate({ symbol: "600000" }); assert.equal(local.status, "OBSERVATION"); assert.equal(local.direction, "INSUFFICIENT");
  f.setTime("2026-12-01T08:00:00Z");
  const blocked = await service.generate({ symbol: "600000", useLlm: true }); assert.equal(blocked.status, "BLOCKED"); assert.ok(blocked.blockers.includes("MARKET_STALE_OR_MISSING")); assert.equal(calls, 0);
});
test("model invalid citations/failure are persisted and identical inputs never trigger repeated paid calls", async (t) => {
  const f = fixture(t); let calls = 0;
  const service = new ForecastService({ ...f, router: { complete: async () => { calls++; return { content: JSON.stringify({ ...output, citations: [999] }) }; } } });
  const result = await service.generate({ symbol: "600000", useLlm: true }); assert.equal(result.status, "FAILED"); assert.equal(result.direction, "INSUFFICIENT");
  const duplicate = await service.generate({ symbol: "600000", useLlm: true }); assert.equal(duplicate.reused, true); assert.equal(calls, 1);
});
test("prediction evaluation waits for future horizon and records comparison rather than strategy returns", async (t) => {
  const f = fixture(t);
  const service = new ForecastService({ ...f, router: { complete: async () => ({ content: JSON.stringify(output) }) } });
  await service.generate({ symbol: "600000", useLlm: true });
  assert.equal((await service.evaluate()).evaluated, 0);
  const future = Array.from({ length: 5 }, (_, i) => ({ timestamp: new Date(Date.parse("2026-11-28T07:00:00Z") + i * 86400000).toISOString(), open: 10, close: 11, high: 12, low: 9, volume: 100 }));
  new JsonFileStore(f.runtimeFactory().config.barsFile).write({ "600000": [...f.bars, ...future] });
  assert.equal((await service.evaluate()).evaluated, 0, "future observations cannot be used early");
  f.setTime("2026-12-03T08:00:00Z");
  assert.equal((await service.evaluate()).evaluated, 1); assert.equal((await service.evaluate()).evaluated, 0);
  const evaluation = service.list()[0].evaluation; assert.equal(evaluation.directionalMatch, true); assert.equal(evaluation.costsIncluded, false); assert.equal(evaluation.comparisonOnly, true);
});
test("pipeline updates only targeted quotes, preserves old universe times and records end-to-end stages", async (t) => {
  const f = fixture(t), rt = f.runtimeFactory();
  rt.marketSnapshotStore.write({ rows: [...rt.marketSnapshotStore.read().rows, { symbol: "000001", name: "其他股票", lastPrice: 20, marketTimestamp: "2026-11-26T07:00:00Z" }] });
  const pipeline = new BusinessPipeline({ ...f, marketFactory: () => ({ collect: async () => ({ row: { symbol: "600000", name: "浦发银行", lastPrice: 11, marketTimestamp: initial }, bars: f.bars, barsError: null }) }) });
  const result = await pipeline.run({ symbol: "600000", refreshMarket: true });
  assert.equal(result.status, "COMPLETE"); assert.equal(result.forecastStatus, "OBSERVATION"); assert.equal(result.stages.length, 3); assert.ok(result.forecastId);
  const snapshot = f.runtimeFactory().marketSnapshotStore.read(); assert.equal(snapshot.rows.length, 2); assert.equal(snapshot.asOf, "2026-11-26T07:00:00.000Z"); assert.equal(snapshot.dataHealthy, false);
  assert.equal(pipeline.runs()[0].runId, result.runId);
});
test("pipeline isolates collection failures and never corrupts old cache or authorizes trading", async (t) => {
  const f = fixture(t), before = f.runtimeFactory().marketSnapshotStore.read();
  const pipeline = new BusinessPipeline({ ...f, marketFactory: () => ({ collect: async () => { throw new Error("private upstream error"); } }) });
  const result = await pipeline.run({ symbol: "600000", refreshMarket: true }); assert.equal(result.status, "PARTIAL"); assert.equal(result.stages[0].status, "FAILED");
  assert.deepEqual(f.runtimeFactory().marketSnapshotStore.read(), before); assert.equal(JSON.stringify(result).includes("private upstream"), false);
  assert.equal(f.runtimeFactory().broker.listOrders().length, 0);
});
test("interrupted pending forecast remains blocked instead of reporting a completed prediction", async (t) => {
  const f = fixture(t);
  const pipeline = new BusinessPipeline({ ...f, forecastFactory: () => ({ generate: async () => ({ forecastId: "pending", status: "PENDING" }), evaluate: async () => ({ evaluated: 0 }) }) });
  const result = await pipeline.run({ symbol: "600000" });
  assert.equal(result.status, "PARTIAL"); assert.equal(result.stages[0].status, "BLOCKED");
});

test("scheduler reserves before dispatch, prevents overlaps/restart bursts and honors persisted daily limit", async (t) => {
  const f = fixture(t, { BUSINESS_SCHEDULE_ENABLED: "true", BUSINESS_SYMBOLS: "600000", BUSINESS_MAX_DAILY_RUNS: "1" });
  let calls = 0, release;
  const gate = new Promise((resolve) => { release = resolve; });
  const scheduler = new BusinessScheduler({ ...f, execute: async (input) => { calls++; assert.equal(input.useLlm, false); assert.equal(input.useSearch, false); await gate; return { status: "COMPLETE", runId: "test-run" }; } });
  const tick = scheduler.tick(); await new Promise((resolve) => setTimeout(resolve, 20)); await scheduler.tick(); assert.equal(calls, 1);
  release(); await tick; assert.equal(scheduler.status().todayRuns, 1);
  const restarted = new BusinessScheduler({ ...f, execute: async () => { calls++; } }); await restarted.tick(); assert.equal(calls, 1);
  f.setTime("2026-11-28T08:00:00Z"); await restarted.tick(); assert.equal(calls, 2);
});
test("disabled network/schedule never dispatches; damaged state fails closed", async (t) => {
  const f = fixture(t, { BUSINESS_SCHEDULE_ENABLED: "true", BUSINESS_SYMBOLS: "600000", COLLECTION_NETWORK_ENABLED: "false" });
  let calls = 0; const scheduler = new BusinessScheduler({ ...f, execute: async () => { calls++; } }); await scheduler.tick(); assert.equal(calls, 0);
  new JsonFileStore(f.runtimeFactory().config.businessStateFile).write({ version: 1, tasks: [], days: {} });
  assert.throws(() => scheduler.status());
});
test("business HTTP endpoints are local reads, protected pipeline jobs return traceable forecasts", async (t) => {
  const f = fixture(t, { LLM_ENABLED: "false", COLLECTION_NETWORK_ENABLED: "false" });
  const server = createWebServer({ projectRoot: f.root, env: f.env, clock: f.clock }); server.listen(0, "127.0.0.1"); await once(server, "listening");
  t.after(async () => { await new Promise((resolve) => server.close(resolve)); });
  const base = `http://127.0.0.1:${server.address().port}/api/v1`;
  const get = async (route, options) => { const response = await fetch(base + route, options); return { status: response.status, ...(await response.json()) }; };
  const token = (await get("/bootstrap")).data.sessionToken;
  assert.equal((await get("/business/status")).data.enabled, false); assert.equal((await get("/forecasts")).data.total, 0);
  const post = (body, auth = token) => get("/jobs", { method: "POST", headers: { "content-type": "application/json", "x-workspace-token": auth }, body: JSON.stringify(body) });
  assert.equal((await post({ kind: "pipeline", symbol: "600000" }, "wrong")).status, 403);
  assert.equal((await post({ kind: "pipeline", symbol: "600000", useLlm: true })).status, 422);
  const created = await post({ kind: "pipeline", symbol: "600000" }); assert.equal(created.status, 202);
  let job;
  for (let i = 0; i < 100; i++) { job = (await get(`/jobs/${created.data.jobId}`)).data; if (!["QUEUED", "RUNNING"].includes(job.status)) break; await new Promise((r) => setTimeout(r, 5)); }
  assert.equal(job.status, "SUCCEEDED"); assert.equal((await get(`/forecasts/${job.result.forecastId}`)).data.status, "OBSERVATION");
  assert.equal((await get("/business/runs")).data.total, 1); assert.equal(JSON.stringify(job).includes("never-print"), false);
});
