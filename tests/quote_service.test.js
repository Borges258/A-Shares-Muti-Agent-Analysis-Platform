import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { once } from "node:events";
import { QuoteService, marketSession } from "../operations/quote_service.js";
import { loadQuoteConfig } from "../config/quote_config.js";
import { loadRuntimeConfig } from "../config/runtime_config.js";
import { SymbolMarketCollector } from "../data/symbol_market.js";
import { createWebServer } from "../operations/web_server.js";
import { JsonFileStore } from "../storage/json_file_store.js";

function fixture(t, overrides = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "quote-test-"));
  let now = new Date("2026-11-27T02:00:00Z"), price = 10.5, fail = false, quoteCalls = 0, barsCalls = 0;
  const clock = () => now;
  const env = { QUOTE_NETWORK_ENABLED: "true", ...overrides };
  const configFactory = () => loadRuntimeConfig({ projectRoot: root, env });
  const row = (symbol) => ({ symbol, name: "测试银行", market: "SH", lastPrice: price, previousClose: 10, open: 10, high: 12, low: 9, volume: 1200, turnover: 12000,
    changeAmount: price - 10, changePercent: (price / 10 - 1) * 100, marketTimestamp: now.toISOString(), sourceId: "synthetic-quote" });
  const history = (minute) => [{ timestamp: minute ? now.toISOString() : "2026-11-26T07:00:00Z", open: 10, high: 11, low: 9, close: 10, volume: 1000 }];
  const collectorFactory = () => ({ collectQuote: async (symbol) => { quoteCalls++; if (fail) throw new Error("synthetic secret must not leak"); return row(symbol); },
    collectBars: async (_, { minute }) => { barsCalls++; return history(minute); } });
  const service = new QuoteService({ configFactory, clock, collectorFactory });
  t.after(() => { service.close(); fs.rmSync(root, { recursive: true, force: true }); });
  return { root, env, clock, service, configFactory, collectorFactory, row, history,
    counts: () => ({ quoteCalls, barsCalls }), advance: (ms = 6000) => { now = new Date(now.valueOf() + ms); },
    setPrice: (p) => { price = p; }, fail: () => { fail = true; } };
}
const settleHistory = (service) => Promise.all([...service.historyFlights.values()]);

test("quote configuration is independent, bounded, offline by default; session clock uses Shanghai", () => {
  assert.equal(loadQuoteConfig().networkEnabled, false);
  assert.equal(loadQuoteConfig().intervalMs, 5000);
  for (const config of [{ QUOTE_INTERVAL_MS: "1" }, { QUOTE_NETWORK_ENABLED: "yes" }, { QUOTE_MAX_REQUESTS_PER_MINUTE: "999" }]) assert.throws(() => loadQuoteConfig(config));
  assert.equal(marketSession(new Date("2026-11-27T02:00:00Z")), true);
  assert.equal(marketSession(new Date("2026-11-27T04:00:00Z")), false);
  assert.equal(marketSession(new Date("2026-11-29T02:00:00Z")), false);
});
test("quote publishes before slow history; shares in-flight refresh and dynamically replaces same-day candle", async (t) => {
  const f = fixture(t); let release;
  const pending = new Promise((resolve) => { release = resolve; });
  const service = new QuoteService({ configFactory: f.configFactory, clock: f.clock, collectorFactory: () => ({ collectQuote: async (s) => f.row(s), collectBars: () => pending }) });
  t.after(() => service.close());
  const events = [], detach = service.subscribe(["600000"], (data) => events.push(data));
  await service.refresh(["600000"]);
  assert.equal(events.at(-1).items[0].row.lastPrice, 10.5);
  assert.equal(service.historyFlights.size, 2, "history is still pending after quote delivery");
  release(f.history(false)); await settleHistory(service);
  assert.equal(service.packet("600000").bars.length, 2);
  f.advance(); f.setPrice(11); await service.refresh(["600000"]);
  const packet = service.packet("600000");
  assert.equal(packet.bars.length, 2); assert.equal(packet.bars.at(-1).close, 11); assert.equal(packet.bars.at(-1).volume, 1200);
  assert.equal(packet.bars.at(-1).provisional, true); assert.equal(packet.tradeAuthorization, false);
  detach(); assert.equal(service.timer, null);
});
test("multiple viewers share one quote request; cooldown, stale age and failures retain earlier prices", async (t) => {
  const f = fixture(t), a = f.service.subscribe(["600000"], () => {}), b = f.service.subscribe(["600000"], () => {});
  await Promise.all([f.service.refresh(["600000"]), f.service.refresh(["600000"])]); await settleHistory(f.service);
  assert.equal(f.counts().quoteCalls, 1); assert.equal(f.counts().barsCalls, 2);
  f.advance(20000); assert.equal(f.service.packet("600000").stale, true);
  f.fail(); await f.service.refresh(["600000"]);
  assert.equal(f.service.packet("600000").row.lastPrice, 10.5);
  assert.equal(f.service.packet("600000").quoteError, "QUOTE_UNAVAILABLE");
  assert.equal(JSON.stringify(f.service.snapshot(["600000"])).includes("synthetic secret"), false);
  await f.service.refresh(["600000"]); assert.equal(f.counts().quoteCalls, 2, "failure backoff prevents repeated calls");
  a(); b(); assert.equal(f.service.listeners.size, 0);
});
test("quote time regression, request budgets, invalid symbols and subscription limits fail safely", async (t) => {
  const f = fixture(t, { QUOTE_MAX_REQUESTS_PER_MINUTE: "3" });
  await f.service.refresh(["600000"]); await settleHistory(f.service);
  f.advance(); await f.service.refresh(["600000"]);
  assert.equal(f.counts().quoteCalls, 1); assert.equal(f.service.packet("600000").stale, true);
  await assert.rejects(f.service.refresh(["../secret"]));
  await assert.rejects(f.service.refresh(["600000", "600000"]));
  const detach = f.service.subscribe(["600000", "600001", "600002", "600003", "600004"], () => {});
  assert.throws(() => f.service.subscribe(["600005"], () => {})); detach();
  const g = fixture(t); await g.service.refresh(["600000"]); await settleHistory(g.service); g.advance();
  g.service.collectorFactory = () => ({ collectQuote: async (symbol) => ({ ...g.row(symbol), marketTimestamp: "2026-11-26T02:00:00Z" }) });
  await g.service.refresh(["600000"]); assert.equal(g.service.packet("600000").row.marketTimestamp, "2026-11-27T02:00:00.000Z");
  assert.equal(g.service.packet("600000").quoteError, "QUOTE_UNAVAILABLE");
});
test("disabled quotes and passive reads never request any upstream data", async (t) => {
  const f = fixture(t, { QUOTE_NETWORK_ENABLED: "false" });
  f.service.status(); f.service.snapshot(["600000"]);
  await assert.rejects(f.service.refresh(["600000"]), { code: "QUOTE_DISABLED" });
  assert.throws(() => f.service.subscribe(["600000"], () => {}));
  assert.deepEqual(f.counts(), { quoteCalls: 0, barsCalls: 0 });
});
test("history loads independently when the quote source is unavailable", async (t) => {
  const f = fixture(t); f.fail();
  await f.service.refresh(["600000"]); await settleHistory(f.service);
  const packet = f.service.packet("600000");
  assert.equal(packet.row, null); assert.equal(packet.quoteError, "QUOTE_UNAVAILABLE");
  assert.equal(packet.bars.length, 1); assert.equal(packet.minuteBars.length, 1);
  assert.equal(f.counts().barsCalls, 2, "a failing quote must not block either history source request");
});
test("asynchronous quote cache survives restart as stale data and corrupt cache fails closed", async (t) => {
  const f = fixture(t);
  await f.service.refresh(["600000"]); await settleHistory(f.service);
  const file = f.configFactory().quoteCacheFile, deadline = Date.now() + 3000;
  while (!fs.existsSync(file) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(fs.existsSync(file), true, "quote delivery is followed by a background persistent write");
  const restored = new QuoteService({ configFactory: f.configFactory, clock: f.clock, collectorFactory: () => { throw new Error("must not fetch on startup"); } });
  t.after(() => restored.close());
  assert.equal(restored.packet("600000").row.lastPrice, 10.5); assert.equal(restored.packet("600000").stale, true);
  assert.equal(f.counts().quoteCalls, 1);
  new JsonFileStore(file).write({ version: 1, entries: [{ symbol: "600000", row: { lastPrice: "invalid" } }] });
  assert.throws(() => new QuoteService({ configFactory: f.configFactory, clock: f.clock }));
});
test("minute transport parses dated real bars, normalizes lots to shares and rejects future minutes", async () => {
  const config = { networkEnabled: true, maxRequests: 2, timeoutMs: 1000, maxResponseBytes: 10000 };
  const c = new SymbolMarketCollector({ config, clock: () => new Date("2026-11-27T02:00:00Z"), fetchImpl: async (url) => {
    assert.equal(new URL(url).searchParams.get("klt"), "1");
    return Response.json({ data: { code: "600000", klines: ["2026-11-27 09:59,10,10.5,11,9,10,10000", "2026-11-27 10:01,10,10.5,11,9,10,10000"] } });
  } });
  const bars = await c.collectBars("600000", { minute: true });
  assert.equal(bars.length, 1); assert.equal(bars[0].volume, 1000); assert.equal(bars[0].timestamp, "2026-11-27T09:59:00+08:00");
});
test("HTTP quote refresh requires session protection, SSE requires a ticket, stream delivers updates and releases on close", async (t) => {
  const f = fixture(t);
  const server = createWebServer({ projectRoot: f.root, env: f.env, clock: f.clock, quoteFactory: () => f.service, indexFactory: () => ({ snapshot: () => ({ items: [] }), refresh: async () => ({ items: [] }) }) });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}/api/v1`;
  const token = (await (await fetch(`${base}/bootstrap`)).json()).data.sessionToken;
  const post = (endpoint, body, auth = true) => fetch(`${base}${endpoint}`, { method: "POST", headers: { "content-type": "application/json", ...(auth ? { "x-workspace-token": token } : {}) }, body: JSON.stringify(body) });
  assert.equal((await post("/quotes/refresh", { symbols: ["600000"] }, false)).status, 403);
  assert.equal((await fetch(`${base}/quotes/stream?ticket=missing`)).status, 403);
  await fetch(`${base}/quotes/snapshot?symbols=600000`); assert.equal(f.counts().quoteCalls, 0);
  const { data } = await (await post("/quotes/ticket", { symbols: ["600000"] })).json();
  assert.equal(f.counts().quoteCalls, 0, "ticket issuance alone does not dispatch a request");
  const abort = new AbortController();
  const response = await fetch(`${base}/quotes/stream?ticket=${data.ticket}`, { signal: abort.signal });
  assert.match(response.headers.get("content-type"), /text\/event-stream/u);
  const reader = response.body.getReader(); let text = "";
  while (!text.includes('"lastPrice":10.5')) { const { value } = await reader.read(); text += new TextDecoder().decode(value); }
  assert.match(text, /event: quotes/u);
  await (await post("/quotes/refresh", { symbols: ["600000"] })).json(); assert.equal(f.counts().quoteCalls, 1);
  const market = (await (await fetch(`${base}/symbols/600000`)).json()).data;
  assert.equal(market.lastPrice, 10.5, "normal stock reads overlay the latest in-memory quote");
  abort.abort(); await reader.cancel().catch(() => {});
});
test("SSE snapshots larger than the HTTP high-water mark are drained without disconnecting valid viewers", async (t) => {
  const f = fixture(t), symbols = ["600000", "600001", "600002", "600003", "600004"];
  for (const symbol of symbols) f.service.entries.set(symbol, { symbol, row: f.row(symbol), receivedAt: f.clock().toISOString(), bars: Array.from({ length: 120 }, (_, i) => ({
    ...f.history(false)[0], timestamp: new Date(f.clock().valueOf() - (121 - i) * 86400000).toISOString(), sourceId: "synthetic-history", adjustment: "none" })), minuteBars: Array.from({ length: 240 }, (_, i) => ({
    ...f.history(true)[0], timestamp: new Date(f.clock().valueOf() - (240 - i) * 60000).toISOString(), sourceId: "synthetic-minute", adjustment: "none" })) });
  const server = createWebServer({ projectRoot: f.root, env: f.env, clock: f.clock, quoteFactory: () => f.service, indexFactory: () => ({ snapshot: () => ({ items: [] }), refresh: async () => ({ items: [] }) }) });
  server.listen(0, "127.0.0.1"); await once(server, "listening"); t.after(() => new Promise((resolve) => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}/api/v1`, token = (await (await fetch(`${base}/bootstrap`)).json()).data.sessionToken;
  const { data } = await (await fetch(`${base}/quotes/ticket`, { method: "POST", headers: { "content-type": "application/json", "x-workspace-token": token }, body: JSON.stringify({ symbols }) })).json();
  const response = await fetch(`${base}/quotes/stream?ticket=${data.ticket}`, { signal: AbortSignal.timeout(5000) }), reader = response.body.getReader();
  let payload = "";
  while (!payload.includes("\n\n")) { const part = await reader.read(); assert.equal(part.done, false); payload += new TextDecoder().decode(part.value); }
  assert.ok(payload.length > 65536); assert.equal(f.service.listeners.size, 1, "backpressure must not close an otherwise healthy stream");
  await reader.cancel();
});
