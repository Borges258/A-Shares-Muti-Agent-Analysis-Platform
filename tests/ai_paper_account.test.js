import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { once } from "node:events";
import { PaperAccountService } from "../operations/paper_account_service.js";
import { LiveAshareBroker, PaperAshareBroker, BROKER_CONTRACT } from "../execution/broker_contract.js";
import { ProductStore } from "../storage/product_store.js";
import { loadRuntimeConfig } from "../config/runtime_config.js";
import { createWebServer } from "../operations/web_server.js";

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ai-paper-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  let now = new Date("2026-11-30T02:00:00Z"), price = 10, calls = 0, forecastId = "forecast-up", direction = "UP";
  const clock = () => now, config = loadRuntimeConfig({ projectRoot: root, env: { COLLECTION_NETWORK_ENABLED: "true", QUOTE_NETWORK_ENABLED: "true", LLM_ENABLED: "true", base_url: "https://test.example/v1", apikey: "test-only-secret", model: "test-model" } });
  const packet = symbol => ({ symbol, stale: false, row: { symbol, name: "模拟股票", lastPrice: price, previousClose: 10, volume: 100000, marketTimestamp: now.toISOString() } });
  const options = { configFactory: () => config, quoteProvider: packet, refreshQuotes: async () => {}, clock,
    forecastProvider: async symbol => { calls++; return { forecastId, symbol, generatedAt: now.toISOString(), direction, thesis: "模拟模型方向，用于跑通验证", status: "TENTATIVE", blockers: [], references: [], inputHash: "test-input" }; } };
  const service = new PaperAccountService(options);
  const settings = patch => ({ ...service.snapshot().settings, ...patch, confirm: true });
  const initialize = () => service.initialize({ initialCash: 100000, confirm: true });
  const trade = patch => service.execute({ symbol: "600000", side: "BUY", quantity: 100, type: "MARKET", clientOrderId: "manual-order-1", confirm: true, ...patch });
  return { root, config, service, options, clock, packet, settings, initialize, trade, calls: () => calls,
    time: v => { now = new Date(v); }, price: v => { price = v; }, forecast: (id, d) => { forecastId = id; direction = d; } };
}

test("paper account initializes explicitly, persists virtual cash and cannot reset it", t => {
  const f = fixture(t); assert.equal(f.service.snapshot().connected, false); assert.throws(() => f.trade());
  f.initialize(); assert.equal(f.service.snapshot().totalAssets, 100000); assert.throws(() => f.initialize());
  const restarted = new PaperAccountService(f.options); assert.equal(restarted.snapshot().initialCash, 100000);
  assert.equal(restarted.snapshot().liveTrading, false); assert.equal(restarted.snapshot().capabilities.live.executable, false);
});
test("manual buy has fees/cash/fill lineage; T+1 blocks same day and next day sell settles", t => {
  const f = fixture(t); f.initialize(); const buy = f.trade(); assert.equal(buy.state, "FILLED");
  assert.equal(f.service.snapshot().fills.length, 1); assert.equal(f.service.snapshot().positions[0].sellableQuantity, 0);
  assert.equal(f.service.snapshot().cash, 100000 - buy.quantity * buy.averagePrice - buy.fees);
  assert.throws(() => f.trade({ side: "SELL", clientOrderId: "manual-sell-1" }), /可卖数量/);
  f.time("2026-12-01T02:00:00Z");
  const sell = f.trade({ side: "SELL", clientOrderId: "manual-sell-2" }); assert.equal(sell.state, "FILLED");
  assert.equal(f.service.snapshot().positions.length, 0); assert.equal(f.service.reconcile().balanced, true);
  assert.equal(f.service.snapshot().totalPnl, sell.realizedPnl);
});
test("client order key is persistent idempotency, changed contents cannot buy twice", t => {
  const f = fixture(t); f.initialize(); const buy = f.trade();
  assert.equal(f.trade().orderId, buy.orderId); assert.equal(f.service.snapshot().orders.length, 1);
  assert.throws(() => f.trade({ quantity: 200 }), /不能改变/);
  assert.equal(new PaperAccountService(f.options).execute({ symbol: "600000", side: "BUY", quantity: 100, type: "MARKET", clientOrderId: "manual-order-1", confirm: true }).reused, true);
});
test("limit orders reserve money, cancel releases it and eligible fresh quote matches once", async t => {
  const f = fixture(t); f.initialize(); const pending = f.trade({ type: "LIMIT", limitPrice: 9.5 });
  assert.equal(pending.state, "OPEN"); assert.equal(f.service.snapshot().availableCash, 99045);
  f.service.cancel({ orderId: pending.orderId, confirm: true }); assert.equal(f.service.snapshot().availableCash, 100000);
  const pending2 = f.trade({ type: "LIMIT", limitPrice: 9.5, clientOrderId: "limit-order-2" });
  f.time("2026-11-30T02:01:00Z"); f.price(9.4); await f.service.refresh(); await f.service.refresh();
  assert.equal(f.service.snapshot().orders.find(o => o.orderId === pending2.orderId).state, "FILLED"); assert.equal(f.service.snapshot().fills.length, 1);
});
test("risk denies oversize/invalid hand, stale quote, holiday, closed session and price-limit fills", t => {
  const f = fixture(t); f.initialize();
  assert.throws(() => f.trade({ quantity: 99 }), /整数手/); assert.throws(() => f.trade({ quantity: 2000 }), /单笔/);
  f.service.configure(f.settings({ closedDates: ["2026-11-30"] })); assert.throws(() => f.trade(), /休市/);
  f.service.configure(f.settings({ closedDates: [] }));
  const stale = new PaperAccountService({ ...f.options, quoteProvider: symbol => ({ ...f.packet(symbol), stale: true }) }); assert.throws(() => stale.execute({ symbol: "600000", side: "BUY", quantity: 100, type: "MARKET", clientOrderId: "stale-order-1", confirm: true }), /实时行情/);
  f.price(11); assert.equal(f.trade().state, "EXPIRED");
  f.time("2026-11-30T12:00:00Z"); assert.throws(() => f.trade({ clientOrderId: "closed-order-1" }), /交易时段/);
});
test("AI cycle routes prediction to virtual buy, stores evidence, then next-day bearish sell", async t => {
  const f = fixture(t); f.initialize(); f.service.configure(f.settings({ enabled: true, symbols: ["600000"], managed: ["600000"] }));
  const first = await f.service.cycle({ confirm: true }); assert.equal(first.results[0].status, "FILLED");
  assert.equal(f.calls(), 1); const a = f.service.snapshot(); assert.equal(a.fills[0].source, "AI"); assert.equal(a.decisions[0].forecastId, "forecast-up");
  await f.service.cycle({ confirm: true }); assert.equal(f.service.snapshot().fills.length, 1, "same forecast must not add duplicate orders");
  f.time("2026-12-01T02:00:00Z"); f.forecast("forecast-down", "DOWN");
  await f.service.cycle({ confirm: true }); assert.equal(f.service.snapshot().positions.length, 0); assert.equal(f.service.snapshot().fills[0].side, "SELL");
});
test("emergency pause invalidates an in-flight model response before order creation", async t => {
  const f = fixture(t); f.initialize(); f.service.configure(f.settings({ enabled: true, symbols: ["600000"] }));
  let release; const gate = new Promise(resolve => { release = resolve; }); let entered;
  const ready = new Promise(resolve => { entered = resolve; });
  const service = new PaperAccountService({ ...f.options, forecastProvider: async symbol => { entered(); await gate; return { forecastId: "paused-forecast", symbol, status: "TENTATIVE", direction: "UP", generatedAt: f.clock().toISOString(), blockers: [] }; } });
  const work = service.cycle({ confirm: true }); await ready; service.pause(); release(); await work;
  assert.equal(service.snapshot().orders.length, 0); assert.equal(service.snapshot().settings.enabled, false);
});
test("restart disarms AI without dropping funds, limit orders or decisions", t => {
  const f = fixture(t); f.initialize(); f.trade({ type: "LIMIT", limitPrice: 9.5 });
  f.service.configure(f.settings({ enabled: true, symbols: ["600000"] }));
  const restarted = new PaperAccountService(f.options); restarted.start(); restarted.stop();
  assert.equal(restarted.snapshot().settings.enabled, false); assert.equal(restarted.snapshot().orders.length, 1); assert.equal(restarted.snapshot().cash, 100000);
});
test("paper settings reject stale revisions; real A-share plugin remains a non-executable contract", t => {
  const f = fixture(t); f.initialize(); const input = f.settings({}); f.service.configure(input); assert.throws(() => f.service.configure(input), /配置已更新/);
  assert.throws(() => new LiveAshareBroker().submit({}), { code: "LIVE_DISABLED" }); assert.equal(BROKER_CONTRACT.market, "CN_A");
});

test("daily virtual PnL reconstructs prior-close holdings and includes today's buy/sell fees", t => {
  const f = fixture(t); f.initialize();
  assert.equal(f.service.snapshot().dailyPnl, 0);
  f.trade(); const bought = f.service.snapshot();
  assert.equal(bought.dailyPnl, bought.totalPnl);
  f.time("2026-12-01T02:00:00Z"); f.price(10.5);
  assert.equal(f.service.snapshot().dailyPnl, 50);
  const sell = f.trade({ side: "SELL", clientOrderId: "daily-pnl-sell" });
  assert.equal(f.service.snapshot().dailyPnl, Math.round((sell.quantity * sell.averagePrice - sell.fees - 1000) * 100) / 100);
});

test("cash and position corruption fail closed without clearing records", t => {
  const f = fixture(t); f.initialize(); f.trade();
  const store = new ProductStore(f.config.productDatabaseFile), original = store.settings("paper-account");
  store.saveSettings("paper-account", { ...original, cash: original.cash + 100 }, original.revision);
  assert.throws(() => f.service.snapshot(), { code: "PAPER_STATE" });
  const broken = store.settings("paper-account");
  store.saveSettings("paper-account", { ...original, positions: [{ ...original.positions[0], quantity: 200 }] }, broken.revision);
  assert.throws(() => f.service.reconcile(), { code: "PAPER_STATE" });
  assert.equal(store.settings("paper-account").fills.length, 1);
  let revision = store.settings("paper-account").revision;
  store.saveSettings("paper-account", { ...original, orders: [{ ...original.orders[0], filledQuantity: 0 }] }, revision);
  assert.throws(() => f.service.snapshot(), { code: "PAPER_STATE" });
  revision = store.settings("paper-account").revision;
  store.saveSettings("paper-account", { ...original, settings: { ...original.settings, maxTotalPct: null } }, revision);
  assert.throws(() => f.service.snapshot(), { code: "PAPER_STATE" });
});

test("paper broker implements reserved A-share contract without enabling the live adapter", t => {
  const f = fixture(t), broker = new PaperAshareBroker(f.service);
  assert.equal(broker.capabilities().executable, false); f.initialize();
  assert.equal(broker.capabilities().executable, true);
  for (const method of BROKER_CONTRACT.methods) assert.equal(typeof broker[method], "function");
  const o = broker.submit({ symbol: "600000", side: "BUY", quantity: 100, type: "LIMIT", limitPrice: 9.5, clientOrderId: "adapter-limit-key", confirm: true });
  assert.equal(broker.orders().length, 1); assert.equal(broker.fills().length, 0); assert.equal(broker.positions().length, 0);
  broker.cancel({ orderId: o.orderId, confirm: true }); assert.equal(broker.account().availableCash, 100000);
  assert.equal(broker.reconcile().balanced, true); assert.equal(new LiveAshareBroker().capabilities().executable, false);
});

test("pause during material preparation finishes attempt without starting a model or order", async t => {
  const f = fixture(t); f.initialize();
  f.service.configure(f.settings({ enabled: true, symbols: ["600000"], refreshMaterials: true }));
  const service = new PaperAccountService({ ...f.options, prepareResearch: async () => service.pause() });
  const result = await service.cycle({ confirm: true });
  assert.equal(f.calls(), 0); assert.equal(result.results[0].status, "FAILED");
  assert.equal(service.read().attempts[0].status, "FAILED"); assert.equal(service.snapshot().orders.length, 0);
});
test("HTTP paper endpoints require session, expose account and run a persistent paper job", async t => {
  const f = fixture(t);
  const server = createWebServer({ projectRoot: f.root, env: {}, clock: f.clock, paperFactory: () => f.service });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  t.after(async () => { await new Promise(resolve => server.close(resolve)); });
  const base = `http://127.0.0.1:${server.address().port}/api/v1`;
  const get = async url => (await (await fetch(base + url)).json()).data;
  const token = (await get("/bootstrap")).sessionToken;
  const post = (url, data, auth = token) => fetch(base + url, { method: "POST", headers: { "content-type": "application/json", "x-workspace-token": auth }, body: JSON.stringify(data) });
  assert.equal((await post("/paper/initialize", { initialCash: 100000, confirm: true }, "wrong")).status, 403);
  assert.equal((await post("/paper/initialize", { initialCash: 100000, confirm: true })).status, 200);
  assert.equal((await get("/portfolio")).totalAssets, 100000);
  assert.equal((await post("/paper/settings", f.settings({ enabled: true, symbols: ["600000"] }))).status, 200);
  const queued = await (await post("/paper/run", { confirm: true })).json(); assert.ok(queued.data.jobId);
  let job; for (let i = 0; i < 100; i++) { job = await get(`/jobs/${queued.data.jobId}`); if (!["RUNNING", "QUEUED"].includes(job.status)) break; await new Promise(resolve => setTimeout(resolve, 5)); }
  assert.equal(job.status, "SUCCEEDED"); assert.equal((await get("/portfolio")).fills.length, 1);
  assert.equal((await post("/paper/pause", {})).status, 200); assert.equal((await get("/paper/account")).settings.enabled, false);
});
