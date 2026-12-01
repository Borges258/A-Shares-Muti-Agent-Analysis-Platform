import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadRuntimeConfig } from "../config/runtime_config.js";
import { loadLlmConfig } from "../config/llm_config.js";
import { loadCollectionConfig } from "../config/collection_config.js";
import { loadBusinessConfig } from "../config/business_config.js";
import { TavilySearch } from "../data/tavily_search.js";
import { JsonFileStore } from "../storage/json_file_store.js";
import { BusinessScheduler } from "../operations/business_scheduler.js";

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "manual-acceptance-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}
const clock = () => new Date("2026-11-30T02:00:00Z");

test("base_url/apikey/model aliases resolve all eight model routes without a request", () => {
  const c = loadLlmConfig({ LLM_ENABLED: "true", base_url: "https://configured.example/v1", apikey: "test-secret", model: "configured-model" });
  assert.equal(c.enabled, true);
  assert.equal(c.providers.default.endpoint, "https://configured.example/v1/chat/completions");
  assert.equal(Object.keys(c.routes).length, 8);
  assert.ok(Object.values(c.routes).every(r => r.model === "configured-model"));
  assert.equal(JSON.stringify(c).includes("test-secret"), false);
});

test("manual network permissions are independent of automatic paid work and live trading", t => {
  const c = loadRuntimeConfig({ projectRoot: fixture(t), env: {
    DATA_NETWORK_ENABLED: "true", COLLECTION_NETWORK_ENABLED: "true", QUOTE_NETWORK_ENABLED: "true",
    LLM_ENABLED: "true", LLM_UNLIMITED: "true", base_url: "https://configured.example/v1", apikey: "test-secret", model: "configured-model",
    TAVILY_ENABLED: "true", TAVILY_UNLIMITED: "true", TAVILY_API_KEY: "test-search-secret", BUSINESS_UNLIMITED: "true"
  } });
  assert.equal(c.dataNetworkEnabled, true); assert.equal(c.collection.networkEnabled, true); assert.equal(c.quotes.networkEnabled, true);
  assert.equal(c.llm.enabled, true); assert.equal(c.llm.unlimited, true); assert.equal(c.collection.search.unlimited, true);
  assert.equal(c.mode, "paper"); assert.equal(c.business.enabled, false); assert.equal(c.business.autoLlm, false); assert.equal(c.business.autoSearch, false);
  assert.equal(JSON.stringify(c).includes("test-secret"), false);
  assert.throws(() => loadRuntimeConfig({ projectRoot: c.projectRoot, env: { APP_MODE: "live" } }));
});

test("unlimited search passes the daily cap, counts failures and never retries", async t => {
  const config = loadCollectionConfig({ COLLECTION_NETWORK_ENABLED: "true", TAVILY_UNLIMITED: "true", TAVILY_MAX_DAILY_CALLS: "1", TAVILY_API_KEY: "test-search-secret" });
  const store = new JsonFileStore(path.join(fixture(t), "usage.json"), { defaultValue: { version: 1, days: {} } });
  let calls = 0;
  const search = new TavilySearch({ config, budgetStore: store, clock, fetchImpl: async () => {
    calls++; if (calls === 2) throw new Error("private upstream failure"); return Response.json({ results: [] });
  } });
  await search.search({ query: "股票新闻" });
  await assert.rejects(search.search({ query: "公司财报" }), { code: "COLLECTION_SOURCE_FAILED" });
  await search.search({ query: "公司公告" });
  assert.equal(calls, 3); assert.equal(search.status().calls, 3); assert.equal(search.status().maxDailyCalls, null);
  assert.equal(JSON.stringify(search.status()).includes("test-search-secret"), false);
  const disabled = new TavilySearch({ config: { ...config, networkEnabled: false }, budgetStore: store, clock, fetchImpl: async () => { throw new Error("Must not fetch"); } });
  await assert.rejects(disabled.search({ query: "股票新闻" }), { code: "COLLECTION_NETWORK_DISABLED" });
  assert.equal(search.status().calls, 3);
});

test("unlimited scheduler removes only the daily cap and preserves task intervals", async t => {
  const root = fixture(t), config = { businessStateFile: path.join(root, "schedule.json"), storageDirectory: root,
    business: loadBusinessConfig({ BUSINESS_UNLIMITED: "true", BUSINESS_SCHEDULE_ENABLED: "true", BUSINESS_SYMBOLS: "600000", BUSINESS_MAX_DAILY_RUNS: "1" }),
    collection: { networkEnabled: true, search: { enabled: true, configured: true } }, llm: { enabled: true } };
  let calls = 0;
  const scheduler = new BusinessScheduler({ runtimeFactory: () => ({ config }), clock, execute: async input => {
    calls++; assert.equal(input.useLlm, false); assert.equal(input.useSearch, false); return { status: "COMPLETE" };
  } });
  await scheduler.tick(); await scheduler.tick(); await scheduler.tick(); await scheduler.tick();
  assert.equal(calls, 3); assert.equal(scheduler.status().todayRuns, 3); assert.equal(scheduler.status().maxDailyRuns, null);
  assert.equal(scheduler.status().workerStarted, false);
});

test("unlimited switches reject invalid values and do not become implicit permission grants", () => {
  assert.throws(() => loadCollectionConfig({ TAVILY_UNLIMITED: "yes" }));
  assert.throws(() => loadBusinessConfig({ BUSINESS_UNLIMITED: "yes" }));
  assert.equal(loadCollectionConfig({ TAVILY_UNLIMITED: "true" }).networkEnabled, false);
  assert.equal(loadBusinessConfig({ BUSINESS_UNLIMITED: "true" }).enabled, false);
});
