import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { once } from "node:events";
import http from "node:http";
import { createWebServer, evidenceDto, initials } from "../operations/web_server.js";
import { JsonFileStore } from "../storage/json_file_store.js";
import { normalizeBars, aggregateBars, movingAverage, macd } from "../web/chart.js";

async function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "quant-web-test-"));
  const clock = () => new Date("2026-11-29T08:00:00Z");
  const row = { symbol: "600000", name: "浦发银行", market: "SH", industry: "银行", lastPrice: 10, changePercent: 2.35, turnover: 1000000, volume: 1000, pe: 5, marketTimestamp: clock().toISOString() };
  new JsonFileStore(path.join(root, "var/data/market-snapshot.json")).write({ asOf: clock().toISOString(), collectedAt: clock().toISOString(), rows: [row] });
  const server = createWebServer({ projectRoot: root, env: { LLM_ENABLED: "false", LLM_API_KEY: "never-expose-this-secret", LLM_BASE_URL: "https://invalid.example/v1", LLM_MODEL: "test-model" }, clock });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  const base = `http://127.0.0.1:${server.address().port}/api/v1`;
  const get = async (route, options) => { const response = await fetch(`${base}${route}`, options); return { status: response.status, body: await response.json(), headers: response.headers }; };
  t.after(async () => { await new Promise((resolve) => server.close(resolve)); fs.rmSync(root, { recursive: true, force: true }); });
  const bootstrap = await get("/bootstrap");
  const post = (body, headers = {}) => get("/jobs", { method: "POST", headers: { "content-type": "application/json", "x-workspace-token": bootstrap.body.data.sessionToken, ...headers }, body: JSON.stringify(body) });
  return { root, server, get, post, bootstrap };
}
test("web bootstrap is local, secret-free and cannot authorize trading", async (t) => {
  const { bootstrap, get } = await fixture(t);
  assert.equal(bootstrap.status, 200);
  assert.equal(bootstrap.body.data.tradeAuthorization, false);
  assert.equal(bootstrap.body.data.capabilities.liveTrading, false);
  assert.ok(bootstrap.headers.get("content-security-policy").includes("frame-ancestors 'none'"));
  const model = await get("/llm/status");
  assert.equal(model.body.data.providers[0].configured, true);
  assert.equal(model.body.data.providers[0].tested, false);
  assert.equal(JSON.stringify(model.body).includes("never-expose"), false);
  assert.equal(JSON.stringify(model.body).includes("invalid.example"), false);
});
test("market supports bounded pagination, local phonetic search and actual sectors", async (t) => {
  const { get } = await fixture(t);
  assert.equal((await get("/market?q=pfyh")).body.data.total, 1);
  assert.equal((await get("/market?q=600000")).body.data.items[0].lastPrice, 10);
  assert.equal((await get("/market?market=SZ")).body.data.total, 0);
  assert.equal((await get("/market?pageSize=100000")).status, 400);
  assert.equal((await get("/market?page=-1")).status, 400);
  assert.equal((await get("/market/sectors")).body.data.items[0].changePercent, 2.35);
  assert.equal((await get("/symbols/600000/bars")).body.data.items.length, 0);
  assert.equal((await get("/symbols/000001")).status, 404);
  assert.equal(initials("浦发银行"), "pfyh");
});
test("API denies cross-origin writes, unconfigured capabilities and unknown mutation routes", async (t) => {
  const { get, post, server } = await fixture(t);
  assert.equal((await post({ kind: "analyze", symbol: "600000" }, { origin: "https://attacker.example" })).status, 403);
  assert.equal((await post({ kind: "analyze", symbol: "600000" }, { "x-workspace-token": "wrong" })).status, 403);
  const hostileHost = await new Promise((resolve, reject) => {
    const request = http.get({ hostname: "127.0.0.1", port: server.address().port, path: "/api/v1/bootstrap", headers: { host: "attacker.example" } }, (response) => { response.resume(); resolve(response.statusCode); });
    request.on("error", reject);
  });
  assert.equal(hostileHost, 403);
  assert.equal((await get("/bootstrap", { headers: { "sec-fetch-site": "cross-site" } })).status, 403);
  assert.equal((await post({ kind: "analyze", symbol: "600000", useLlm: true })).status, 422);
  assert.equal((await post({ kind: "research", dataMode: "live" })).status, 422);
  assert.equal((await post({ kind: "trade", symbol: "600000" })).status, 400);
  assert.equal((await get("/trade", { method: "POST" })).status, 403);
  assert.equal((await get("/../.env")).status, 404);
});
test("local analysis and replay jobs operate without any external requests", async (t) => {
  const { post, get } = await fixture(t);
  assert.equal((await post({ kind: "analyze", symbol: "bad" })).status, 400);
  assert.equal((await post({ kind: "replay", analysisId: "missing" })).status, 404);
  const submitted = await post({ kind: "analyze", symbol: "600000", useLlm: false, dataMode: "local" });
  assert.equal(submitted.status, 202);
  const wait = async (id) => {
    for (let i = 0; i < 50; i++) {
      const result = await get(`/jobs/${id}`);
      if (!["QUEUED", "RUNNING"].includes(result.body.data.status)) return result.body.data;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.fail("job failed to terminate");
  };
  const done = await wait(submitted.body.data.jobId);
  assert.equal(done.status, "SUCCEEDED");
  const analysis = await get(`/analyses/${done.result.analysisId}`);
  assert.equal(analysis.body.data.reports.length, 7);
  assert.equal(analysis.body.data.tradeAuthorization, false);
  assert.equal("inputSnapshot" in analysis.body.data, false);
  const replay = await post({ kind: "replay", analysisId: done.result.analysisId });
  assert.equal((await wait(replay.body.data.jobId)).result.status, "MATCHED");
  assert.equal((await get("/portfolio")).body.data.orders.length, 0);
});
test("invalid local state yields friendly errors with no paths or stack", async (t) => {
  const { root, get } = await fixture(t);
  new JsonFileStore(path.join(root, "var/data/evidence.json")).write({ invalid: true });
  const failed = await get("/system/status");
  assert.equal(failed.status, 503);
  assert.equal(JSON.stringify(failed.body).includes(root), false);
  assert.equal(JSON.stringify(failed.body).includes("stack"), false);
});
test("evidence presentation blocks unsafe URLs and raw structured reports", () => {
  const bad = evidenceDto({ content: '{"secret":"raw"}', canonicalUrl: "javascript:alert(1)", sourceType: "MARKET_SNAPSHOT" });
  assert.equal(bad.url, null); assert.equal(bad.content.includes('"secret"'), false);
  assert.equal(evidenceDto({ canonicalUrl: "https://example.com/report" }).url, "https://example.com/report");
});
test("read-only stock queries do not construct the research runtime or load unrelated evidence, and observe disk changes", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "quant-fast-read-"));
  const file = path.join(root, "var/data/market-snapshot.json"), store = new JsonFileStore(file);
  store.write({ rows: [{ symbol: "600000", name: "测试", lastPrice: 10 }] });
  new JsonFileStore(path.join(root, "var/data/evidence.json")).write({ invalid: "unrelated evidence must not be loaded" });
  let calls = 0;
  const server = createWebServer({ projectRoot: root, env: {}, runtimeFactory: () => { calls++; throw new Error("must not construct expensive runtime for a stock query"); } });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  t.after(async () => { await new Promise((resolve) => server.close(resolve)); fs.rmSync(root, { recursive: true, force: true }); });
  const base = `http://127.0.0.1:${server.address().port}/api/v1`;
  assert.equal((await (await fetch(`${base}/symbols/600000`)).json()).data.lastPrice, 10);
  store.write({ rows: [{ symbol: "600000", name: "测试", lastPrice: 12 }] });
  assert.equal((await (await fetch(`${base}/symbols/600000`)).json()).data.lastPrice, 12);
  assert.equal((await fetch(`${base}/market?pageSize=2`)).status, 200);
  assert.equal(calls, 0);
});
test("chart calculations use genuine OHLC and exchange calendar periods", () => {
  const bars = [
    { timestamp: "2026-11-23T08:00:00Z", open: 10, close: 11, high: 12, low: 9, volume: 100 },
    { timestamp: "2026-11-24T08:00:00Z", open: 11, close: 12, high: 13, low: 10, volume: 200 },
    { timestamp: "2026-11-30T08:00:00Z", open: 12, close: 10, high: 13, low: 9, volume: 300 }
  ];
  assert.equal(normalizeBars([...bars, { open: 1 }]).length, 3);
  const weekly = aggregateBars(bars, "week");
  assert.equal(weekly.length, 2); assert.equal(weekly[0].volume, 300); assert.equal(weekly[0].close, 12);
  assert.deepEqual(movingAverage(bars, 2), [null, 11.5, 11]);
  assert.equal(macd(bars).length, 3);
});
