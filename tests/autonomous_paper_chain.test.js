import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { once } from "node:events";
import { createLocalRuntime } from "../operations/local_runtime.js";
import { JsonFileStore } from "../storage/json_file_store.js";
import { CollectionCache } from "../data/collection_cache.js";
import { AutoResearchService } from "../operations/auto_research_service.js";
import { QuoteService } from "../operations/quote_service.js";
import { ForecastService } from "../operations/forecast_service.js";
import { PaperAccountService } from "../operations/paper_account_service.js";
import { forecastSummary, latestForecasts } from "../operations/forecast_presentation.js";
import { createWebServer } from "../operations/web_server.js";

// All acquisition and model transports are synthetic. Only disposable workspaces are written.
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "autonomous-paper-"));
  let now = new Date("2026-11-30T02:00:00Z"), modelCalls = 0, quoteCalls = 0, historyCalls = 0, quoteFailure = false, slowHistory = false;
  const advance = ms => { now = new Date(now.valueOf() + ms); }, clock = () => now;
  const env = { COLLECTION_NETWORK_ENABLED: "true", QUOTE_NETWORK_ENABLED: "true", LLM_ENABLED: "true", LLM_UNLIMITED: "true", LLM_BASE_URL: "https://model.example/v1", LLM_API_KEY: "synthetic-only", LLM_MODEL: "saved-brain" };
  const runtimeFactory = () => createLocalRuntime({ projectRoot: root, env, clock }), rt = runtimeFactory();
  const row = () => ({ symbol: "600000", name: "测试股票", market: "SH", lastPrice: 10, previousClose: 10, open: 10, high: 11, low: 9,
    volume: 100000, turnover: 1000000, changePercent: 0, changeAmount: 0, marketTimestamp: clock().toISOString(), sourceId: "synthetic" });
  rt.marketSnapshotStore.write({ asOf: now.toISOString(), rows: [row()] });
  const cache = new CollectionCache({ store: new JsonFileStore(rt.config.collectionCacheFile, { defaultValue: { version: 1, documents: [], sources: {} } }), clock });
  const material = (scope, error = null) => cache.update({ symbol: "600000", scope, sourceId: scope === "search" ? "tavily" : "synthetic", error,
    records: error ? [] : [{ canonicalUrl: `https://source.example/${scope}`, title: "公司资料", content: "经营变化尚待核验", publishedAt: clock().toISOString(), sourceType: "NEWS" }] });
  const batches = [];
  const collectionFactory = () => ({ run: async (input, stage) => {
    batches.push(input); stage("正在采集程序信源"); advance(65000);
    const sources = [...input.scopes, ...(input.useSearch ? ["search"] : [])].map(scope => material(scope));
    return { status: "COMPLETE", sources, documentCount: cache.view("600000").items.length };
  } });
  const auto = () => new AutoResearchService({ runtimeFactory, collectionFactory, clock });
  const quotes = new QuoteService({ configFactory: () => rt.config, clock, collectorFactory: () => ({
    collectQuote: async () => { quoteCalls++; if (quoteFailure) throw new Error("synthetic failure"); return row(); },
    collectBars: async (_, { minute }) => { historyCalls++;
      if (slowHistory && !minute && historyCalls <= 2) advance(20000);
      return Array.from({ length: 25 }, (_, i) => ({ timestamp: new Date(Date.parse("2026-11-30T01:00:00Z") - (25 - i) * 86400000).toISOString(), open: 10, high: 11, low: 9, close: 10, volume: 1000 }));
    }
  }) });
  const output = { direction: "UP", thesis: "资料[1]支持上涨假设，但未核验", risks: ["可能下跌"], invalidation: "出现相反信息", citations: [1], returnRangePercent: { low: -3, base: 2, high: 6 } };
  const forecastOptions = { runtimeFactory, clock, quoteProvider: s => quotes.packet(s), refreshResearchInput: s => quotes.prepareResearch([s]),
    router: { complete: async () => { modelCalls++; return { content: JSON.stringify(output), provider: "test", model: "saved-brain" }; } } };
  const forecasts = new ForecastService(forecastOptions);
  const paperOptions = { configFactory: () => rt.config, quoteProvider: s => quotes.packet(s), refreshQuotes: ss => quotes.refresh(ss),
    clock, prepareResearch: (s, settings, stage) => auto().prepare(s, settings, stage), forecastProvider: (s, stage) => forecasts.generate({ symbol: s, useLlm: true }, stage) };
  const paper = new PaperAccountService(paperOptions);
  const arm = () => { paper.initialize({ initialCash: 100000, confirm: true }); paper.configure({ ...paper.snapshot().settings, enabled: true, symbols: ["600000"], confirm: true }); };
  t.after(() => { quotes.close(); fs.rmSync(root, { recursive: true, force: true }); });
  return { root, env, rt, runtimeFactory, clock, advance, quotes, forecasts, paper, paperOptions, forecastOptions, output, cache, material, auto, batches, arm,
    slowHistory: () => { slowHistory = true; }, failQuotes: () => { quoteFailure = true; }, calls: () => ({ modelCalls, quoteCalls, historyCalls }) };
}

test("autonomous paper bootstraps materials and daily bars, refreshes after slow collection, then predicts and fills without a browser", async t => {
  const f = fixture(t); f.arm();
  assert.equal(f.paper.snapshot().settings.intervalMin, 15); assert.equal(f.paper.snapshot().settings.refreshMaterials, true);
  const result = await f.paper.cycle({ confirm: true, automatic: true });
  assert.equal(f.quotes.listeners.size, 0); assert.equal(result.results[0].status, "FILLED");
  assert.equal(f.batches.length, 1); assert.deepEqual(f.batches[0].scopes, ["news", "financials", "disclosures"]);
  assert.equal(f.calls().modelCalls, 1); assert.ok(f.calls().quoteCalls >= 2); assert.ok(f.calls().historyCalls >= 2);
  const forecast = f.forecasts.list()[0]; assert.equal(forecast.researchInput.quoteStale, false); assert.equal(forecast.researchInput.barsValid, true);
  assert.deepEqual(forecast.returnRangePercent, { low: -3, base: 2, high: 6 });
  const account = f.paper.snapshot(); assert.equal(account.fills.length, 1); assert.equal(account.attempts[0].forecastId, forecast.forecastId);
  assert.equal(account.attempts[0].research.status, "COMPLETE"); assert.equal(account.liveTrading, false); assert.equal(account.schedule.forecastHorizonBars, 5);
  assert.equal((await f.paper.cycle({ confirm: true, automatic: true })).skipped, true); assert.equal(f.calls().modelCalls, 1);
});

test("research readiness awaits slow daily history and refreshes its aged quote without subscription", async t => {
  const f = fixture(t); f.slowHistory(); await f.quotes.prepareResearch(["600000"]);
  assert.equal(f.quotes.packet("600000").stale, false); assert.equal(f.quotes.packet("600000").bars.length, 26);
  assert.equal(f.calls().quoteCalls, 2); assert.equal(f.quotes.listeners.size, 0);
});

test("automatic source TTLs persist across service restarts and avoid repeated search and reports", async t => {
  const f = fixture(t), settings = { intervalMin: 15, refreshMaterials: true, useSearch: true };
  await f.auto().prepare("600000", settings); assert.equal(f.batches.length, 1);
  assert.equal((await f.auto().prepare("600000", settings)).status, "REUSED");
  f.advance(15 * 60000); await f.auto().prepare("600000", settings);
  assert.deepEqual(f.batches[1].scopes, ["news"]); assert.equal(f.batches[1].useSearch, false);
  f.advance(61 * 60000); await f.auto().prepare("600000", settings);
  assert.equal(f.batches[2].useSearch, true); assert.equal(f.batches[2].scopes.includes("financials"), false);
  f.advance(361 * 60000); await f.auto().prepare("600000", settings);
  assert.deepEqual(f.batches[3].scopes, ["news", "financials", "disclosures"]);
});

test("failed acquisition backs off and cache-only custody never starts acquisition", async t => {
  const f = fixture(t); for (const scope of ["news", "financials", "disclosures", "search"]) f.material(scope, "COLLECTION_FETCH_FAILED");
  assert.equal((await f.auto().prepare("600000", { intervalMin: 15, refreshMaterials: true, useSearch: true })).status, "REUSED");
  assert.equal(f.batches.length, 0); f.advance(16 * 60000);
  await f.auto().prepare("600000", { intervalMin: 15, refreshMaterials: false, useSearch: false }); assert.equal(f.batches.length, 0);
  await f.auto().prepare("600000", { intervalMin: 15, refreshMaterials: true, useSearch: false }); assert.equal(f.batches.length, 1);
});

test("quote acquisition failure after preparation remains a hard pre-model blocker and records the exact cause", async t => {
  const f = fixture(t); f.arm();
  const paper = new PaperAccountService({ ...f.paperOptions, prepareResearch: async (...args) => {
    const result = await f.auto().prepare(...args); f.failQuotes(); return result;
  } });
  const result = await paper.cycle({ confirm: true }); assert.equal(result.results[0].status, "FAILED");
  assert.equal(f.calls().modelCalls, 0); assert.equal(paper.snapshot().fills.length, 0);
  const attempt = paper.snapshot().attempts[0]; assert.ok(attempt.blockers.includes("LIVE_QUOTE_UNAVAILABLE_OR_STALE"));
  assert.match(attempt.message, /行情已过期或更新失败/u); assert.equal(attempt.llmAttempted, false); assert.ok(attempt.forecastId);
});

test("pause during research quote readiness prevents the following model request", async t => {
  const f = fixture(t); f.arm();
  const forecasts = new ForecastService({ ...f.forecastOptions, refreshResearchInput: async s => { await f.quotes.prepareResearch([s]); f.paper.pause(); } });
  const paper = new PaperAccountService({ ...f.paperOptions, forecastProvider: (s, stage) => forecasts.generate({ symbol: s, useLlm: true }, stage) });
  await paper.cycle({ confirm: true }); assert.equal(f.calls().modelCalls, 0); assert.equal(paper.snapshot().fills.length, 0);
});

for (const [name, direction, range, accepted] of [
  ["up", "UP", { low: -3, base: 2, high: 5 }, true], ["down", "DOWN", { low: -8, base: -3, high: 2 }, true],
  ["range", "RANGE", { low: -2, base: 0, high: 2 }, true], ["optional legacy", "UP", undefined, true],
  ["insufficient", "INSUFFICIENT", null, true], ["reversed", "UP", { low: 3, base: 2, high: 5 }, false],
  ["wrong sign", "DOWN", { low: -3, base: 2, high: 5 }, false], ["string", "UP", { low: -3, base: "2", high: 5 }, false],
  ["unbounded", "UP", { low: -100, base: 2, high: 1001 }, false], ["insufficient with numbers", "INSUFFICIENT", { low: -2, base: 0, high: 2 }, false]
]) test(`forecast range validates ${name} without manufacturing a percentage`, async t => {
  const f = fixture(t); f.material("news"); Object.assign(f.output, { direction, returnRangePercent: range });
  const report = await f.forecasts.generate({ symbol: "600000", useLlm: true });
  assert.equal(report.status, accepted ? "TENTATIVE" : "FAILED"); assert.equal(f.calls().modelCalls, 1);
  assert.deepEqual(report.returnRangePercent, accepted ? range ?? null : null); assert.equal(report.calibrated, false); assert.equal(report.expectedReturn, null);
});

test("forecast display distinguishes none, blocked, failed, expired and directional forecasts; read API never generates", async t => {
  const f = fixture(t); f.material("news"); const report = await f.forecasts.generate({ symbol: "600000", useLlm: true });
  assert.equal(forecastSummary(null, f.clock()).label, "尚未预测");
  assert.equal(forecastSummary(report, f.clock()).label, "预测上涨");
  assert.equal(forecastSummary({ ...report, status: "FAILED" }, f.clock()).returnRangePercent, null);
  assert.equal(forecastSummary({ ...report, status: "BLOCKED", blockers: ["NO_DATED_MATERIALS"] }, f.clock()).label, "资料待补齐");
  assert.equal(latestForecasts([{ ...report, generatedAt: "2026-11-29T01:00:00Z" }, report]).get("600000").forecastId, report.forecastId);
  const server = createWebServer({ projectRoot: f.root, env: {}, clock: f.clock, runtimeFactory: () => { throw new Error("No heavy runtime on reads"); },
    forecastFactory: () => { throw new Error("No prediction generation on reads"); } });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  t.after(async () => { await new Promise(resolve => server.close(resolve)); });
  const base = `http://127.0.0.1:${server.address().port}/api/v1`;
  const response = await fetch(base + "/predictions?symbols=600000,000001"), data = (await response.json()).data;
  assert.equal(data.items[0].label, "预测上涨"); assert.deepEqual(data.items[0].returnRangePercent, f.output.returnRangePercent);
  assert.equal(data.items[1].label, "尚未预测"); assert.equal(f.calls().modelCalls, 1);
  assert.equal((await fetch(base + "/predictions?symbols=bad")).status, 400);
  assert.equal((await (await fetch(base + "/market")).json()).data.items[0].rating, "预测上涨");
  f.advance(3600001); assert.equal(forecastSummary(report, f.clock()).label, "预测待更新"); assert.equal(forecastSummary(report, f.clock()).returnRangePercent, null);
});
