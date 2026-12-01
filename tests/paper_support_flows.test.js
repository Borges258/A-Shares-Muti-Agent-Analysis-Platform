import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { once } from "node:events";
import { PaperAccountService } from "../operations/paper_account_service.js";
import { PriceAlertService } from "../operations/price_alert_service.js";
import { ResearchAssistant } from "../operations/research_assistant.js";
import { ForecastService } from "../operations/forecast_service.js";
import { createLocalRuntime } from "../operations/local_runtime.js";
import { createWebServer } from "../operations/web_server.js";
import { loadRuntimeConfig } from "../config/runtime_config.js";
import { loadLlmConfig } from "../config/llm_config.js";
import { ModelRouter } from "../agents/model_router.js";
import { CollectionCache } from "../data/collection_cache.js";
import { JsonFileStore } from "../storage/json_file_store.js";

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "paper-support-")); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  let now = new Date("2026-11-30T02:00:00Z"), price = 10;
  const env = { QUOTE_NETWORK_ENABLED: "true", LLM_ENABLED: "true", LLM_UNLIMITED: "true", LLM_BASE_URL: "https://model.example/v1", LLM_API_KEY: "synthetic-secret", LLM_MODEL: "configured-model" };
  const clock = () => now, configFactory = () => loadRuntimeConfig({ projectRoot: root, env });
  const quoteProvider = symbol => ({ row: { symbol, lastPrice: price, previousClose: 10, name: "测试股票", volume: 10000, marketTimestamp: now.toISOString() }, stale: false });
  const refreshQuotes = async () => {};
  const paper = new PaperAccountService({ configFactory, quoteProvider, refreshQuotes, clock });
  const alerts = new PriceAlertService({ configFactory, quoteProvider, refreshQuotes, paper, clock });
  return { root, env, clock, configFactory, quoteProvider, refreshQuotes, paper, alerts, time: value => { now = new Date(value); }, price: value => { price = value; } };
}
test("price alert triggers once without LLM and persisted duplicate ticks do not retrigger", async t => {
  const f = fixture(t), a = f.alerts.create({ symbol: "600000", direction: "ABOVE", price: 10, action: "NOTIFY", confirm: true });
  await f.alerts.tick(); await f.alerts.tick(); const saved = f.alerts.list().items.find(i => i.alertId === a.alertId);
  assert.equal(saved.status, "TRIGGERED"); assert.equal(saved.observedPrice, 10); assert.equal(f.paper.snapshot().orders.length, 0);
});
test("conditional liquidation obeys T+1, pause and next-day virtual execution", async t => {
  const f = fixture(t); f.paper.initialize({ initialCash: 100000, confirm: true });
  f.paper.execute({ symbol: "600000", side: "BUY", quantity: 100, type: "MARKET", clientOrderId: "manual-seed-order", confirm: true });
  const make = () => f.alerts.create({ symbol: "600000", direction: "BELOW", price: 10, action: "PAPER_SELL_ALL", confirm: true });
  const first = make(); await f.alerts.tick(); assert.equal(f.alerts.list().items.find(a => a.alertId === first.alertId).status, "BLOCKED");
  const paused = make(); f.alerts.pauseTrading(); await f.alerts.tick(); assert.equal(f.alerts.list().items.find(a => a.alertId === paused.alertId).status, "PAUSED");
  f.time("2026-12-01T02:00:00Z"); const next = make(); await f.alerts.tick();
  assert.equal(f.alerts.list().items.find(a => a.alertId === next.alertId).status, "FILLED"); assert.equal(f.paper.snapshot().positions.length, 0);
});
test("assistant uses one configured synthesis call and persists answer/reference/duplicate request", async t => {
  const f = fixture(t); let calls = 0;
  const assistant = new ResearchAssistant({ runtimeFactory: () => ({ config: f.configFactory() }), quoteProvider: f.quoteProvider, clock: f.clock,
    router: { complete: async input => { calls++; assert.equal(input.task, "synthesis"); assert.ok(input.messages[0].content.includes("不能提交")); return { provider: "default", model: "configured-model", content: "目前资料不足，不能确定财务变化。" }; } } });
  const request = { symbol: "600000", question: "跌破30元就帮我清仓？", requestId: "same-chat-request", confirm: true };
  assert.equal((await assistant.ask(request)).status, "COMPLETE"); assert.equal((await assistant.ask(request)).reused, true); assert.equal(calls, 1);
  assert.equal(assistant.history("600000").items.length, 1); assert.equal(f.paper.snapshot().orders.length, 0);
  await assert.rejects(assistant.ask({ ...request, question: "变更问题" }));
});
test("optional fallback tries only a configured backup once; no malformed-output retry or duplicate charge", async () => {
  const config = loadLlmConfig({ LLM_ENABLED: "true", LLM_UNLIMITED: "true", LLM_BASE_URL: "https://primary.example/v1", LLM_API_KEY: "test-secret", LLM_MODEL: "primary" });
  const c = { ...config, routes: { ...config.routes, synthesis: { provider: "default", model: "primary", fallback: { provider: "default", model: "backup" } } } };
  let calls = 0;
  const router = new ModelRouter({ config: c, fetchImpl: async (_, input) => { calls++; return JSON.parse(input.body).model === "primary" ? new Response("unavailable", { status: 503 }) : Response.json({ choices: [{ message: { content: "备用模型答复" }, finish_reason: "stop" }] }); } });
  const request = { task: "synthesis", messages: [{ role: "user", content: "测试" }] };
  const result = await router.complete(request); assert.equal(result.model, "backup"); assert.equal(result.usedFallback, true); assert.equal(calls, 2);
  await router.complete(request); assert.equal(calls, 2);
  let invalidCalls = 0;
  const invalid = new ModelRouter({ config: c, fetchImpl: async () => { invalidCalls++; return Response.json({ choices: [] }); } });
  await assert.rejects(invalid.complete(request), { code: "LLM_INVALID_RESPONSE" }); assert.equal(invalidCalls, 1);
  const malformed = new ModelRouter({ config: c, fetchImpl: async () => { invalidCalls++; return new Response("not-json"); } });
  await assert.rejects(malformed.complete(request), { code: "LLM_INVALID_RESPONSE" }); assert.equal(invalidCalls, 2, "malformed JSON never starts a backup request");
});
test("full local research to configured model prediction to cash/position paper fill runs without upstream calls", async t => {
  const f = fixture(t), runtimeFactory = () => createLocalRuntime({ projectRoot: f.root, env: f.env, clock: f.clock }), rt = runtimeFactory();
  rt.marketSnapshotStore.write({ asOf: f.clock().toISOString(), rows: [f.quoteProvider("600000").row] });
  const bars = Array.from({ length: 25 }, (_, i) => ({ timestamp: new Date(f.clock().valueOf() - (25 - i) * 86400000).toISOString(), open: 10, high: 11, low: 9, close: 10, volume: 1000 }));
  new JsonFileStore(rt.config.barsFile).write({ "600000": bars });
  const cache = new CollectionCache({ store: new JsonFileStore(rt.config.collectionCacheFile, { defaultValue: { version: 1, documents: [], sources: {} } }), clock: f.clock });
  cache.update({ symbol: "600000", scope: "news", sourceId: "test-source", records: [{ title: "模拟新闻资料", content: "测试公司经营情况，仅用于通路测试", sourceType: "NEWS", canonicalUrl: "https://news.example/report", publishedAt: "2026-11-29T01:00:00Z" }] });
  let calls = 0;
  const forecasts = new ForecastService({ runtimeFactory, clock: f.clock, quoteProvider: f.quoteProvider, fetchImpl: async (url, options) => {
    calls++; assert.equal(url, "https://model.example/v1/chat/completions"); assert.equal(JSON.parse(options.body).model, "configured-model");
    return Response.json({ choices: [{ message: { content: JSON.stringify({ direction: "UP", thesis: "基于测试材料[1]形成模拟假设，资料未核验", risks: ["仅虚拟资金通路测试"], invalidation: "行情失效", citations: [1] }) }, finish_reason: "stop" }] });
  } });
  const paper = new PaperAccountService({ configFactory: f.configFactory, quoteProvider: f.quoteProvider, refreshQuotes: f.refreshQuotes, clock: f.clock,
    forecastProvider: (symbol, stage) => forecasts.generate({ symbol, useLlm: true }, stage) });
  // This fixture intentionally uses existing materials with collection networking disabled.
  paper.initialize({ initialCash: 100000, confirm: true }); paper.configure({ ...paper.snapshot().settings, enabled: true, refreshMaterials: false, symbols: ["600000"], confirm: true });
  const result = await paper.cycle({ confirm: true }); assert.equal(result.results[0].status, "FILLED"); assert.equal(calls, 1);
  const account = paper.snapshot(); assert.equal(account.decisions[0].references.length, 1); assert.ok(account.fills[0].forecastId);
  assert.equal(account.positions[0].sellableQuantity, 0); assert.equal(paper.reconcile().balanced, true);
});
test("model route presets persist without keys and require session and valid configured models", async t => {
  const f = fixture(t), server = createWebServer({ projectRoot: f.root, env: f.env, clock: f.clock });
  server.listen(0, "127.0.0.1"); await once(server, "listening"); t.after(async () => { await new Promise(resolve => server.close(resolve)); });
  const base = `http://127.0.0.1:${server.address().port}/api/v1`, get = async url => (await (await fetch(base + url)).json()).data;
  const token = (await get("/bootstrap")).sessionToken, config = await get("/llm/config");
  const post = data => fetch(base + "/llm/presets", { method: "POST", headers: { "content-type": "application/json", "x-workspace-token": token }, body: JSON.stringify(data) });
  const input = { revision: 0, key: "quick", routes: config.routes, confirm: true };
  assert.equal((await post(input)).status, 200); assert.equal((await get("/llm/presets")).items.quick.routes.market.model, "configured-model");
  assert.equal(JSON.stringify(await get("/llm/presets")).includes("synthetic-secret"), false);
  input.revision = 1; input.routes.market.model = "nonexistent"; assert.equal((await post(input)).status, 400);
});
