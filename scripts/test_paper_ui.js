// Offline functional acceptance only. No prediction-quality dataset or Loss experiment.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { once } from "node:events";
import assert from "node:assert/strict";
import { createWebServer } from "../operations/web_server.js";
import { createLocalRuntime } from "../operations/local_runtime.js";
import { QuoteService } from "../operations/quote_service.js";
import { ForecastService } from "../operations/forecast_service.js";
import { ResearchAssistant } from "../operations/research_assistant.js";
import { CollectionCache } from "../data/collection_cache.js";
import { JsonFileStore } from "../storage/json_file_store.js";

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ? pathToFileURL(path.resolve(process.env.PLAYWRIGHT_MODULE)).href : "playwright");
const root = fs.mkdtempSync(path.join(os.tmpdir(), "quant-paper-ui-"));
fs.cpSync(path.resolve("web"), path.join(root, "web"), { recursive: true });
const env = { QUOTE_NETWORK_ENABLED: "true", COLLECTION_NETWORK_ENABLED: "false", LLM_ENABLED: "true", LLM_UNLIMITED: "true", LLM_BASE_URL: "https://model.example/v1", LLM_API_KEY: "synthetic-paper-ui-secret", LLM_MODEL: "configured-model" };
const clock = () => new Date("2026-11-30T02:00:00Z"), rt = createLocalRuntime({ projectRoot: root, env, clock });
const row = { symbol: "600000", name: "测试股票", market: "SH", lastPrice: 10, previousClose: 10, open: 10, high: 11, low: 9, volume: 100000, turnover: 1000000, changePercent: 0, changeAmount: 0, marketTimestamp: clock().toISOString(), sourceId: "synthetic-source" };
const bars = Array.from({ length: 25 }, (_, i) => ({ timestamp: new Date(clock().valueOf() - (25 - i) * 86400000).toISOString(), open: 10, high: 11, low: 9, close: 10, volume: 1000 }));
rt.marketSnapshotStore.write({ asOf: clock().toISOString(), rows: [row] }); new JsonFileStore(rt.config.barsFile).write({ "600000": bars });
new CollectionCache({ store: new JsonFileStore(rt.config.collectionCacheFile, { defaultValue: { version: 1, documents: [], sources: {} } }), clock }).update({ symbol: "600000", scope: "news", sourceId: "test-source", records: [{ title: "模拟业务消息", content: "测试新闻，仅用于跑通业务", sourceType: "NEWS", canonicalUrl: "https://news.example/test", publishedAt: "2026-11-29T02:00:00Z" }] });
let modelCalls = 0;
const server = createWebServer({ projectRoot: root, env, clock,
  indexFactory: () => ({ snapshot: () => ({ items: [] }), refresh: async () => ({ items: [] }) }),
  quoteFactory: options => new QuoteService({ ...options, collectorFactory: () => ({ collectQuote: async () => row, collectBars: async (_, { minute }) => minute ? [{ ...bars.at(-1), timestamp: clock().toISOString() }] : bars }) }),
  forecastFactory: options => new ForecastService({ ...options, fetchImpl: async () => { modelCalls++; return Response.json({ choices: [{ message: { content: JSON.stringify({ direction: "UP", thesis: "根据测试消息[1]形成模拟买入假设", risks: ["资料未核验，仅用于虚拟资金"], invalidation: "新消息否定", citations: [1], returnRangePercent: { low: -3, base: 2, high: 6 } }) }, finish_reason: "stop" }] }); } }),
  assistantFactory: options => new ResearchAssistant({ ...options, router: { complete: async () => { modelCalls++; return { provider: "default", model: "configured-model", content: "测试材料[1]不足以确认现金流变化，请核对财报正文。" }; } } }) });
server.listen(0, "127.0.0.1"); await once(server, "listening"); const base = `http://127.0.0.1:${server.address().port}`;
let browser;
try {
  browser = await chromium.launch({ channel: "msedge", headless: true, args: ["--disable-background-networking", "--disable-component-update", "--no-first-run"] });
  const context = await browser.newContext({ viewport: { width: 1280, height: 1080 }, reducedMotion: "reduce" }), blocked = [], errors = [];
  await context.route("**/*", route => { if (route.request().url().startsWith(base + "/")) return route.continue(); blocked.push(route.request().url()); return route.abort(); });
  const page = await context.newPage(); page.on("pageerror", e => errors.push(e.message));
  await page.goto(base); await page.getByRole("heading", { name: "智能工作台", exact: true }).waitFor();
  await page.locator('.mode-pill[data-action="mode"]').click(); await page.locator('[data-action="paper-init"]').click();
  await page.getByRole("heading", { name: "模拟持仓", exact: true }).waitFor(); assert.ok((await page.locator("#main").innerText()).includes("10.00万"));
  await page.locator('[data-action="paper-trade"]').first().click();
  await page.locator("#paper-order-symbol").fill("600000"); await page.locator('[data-action="paper-order-confirm"]').click();
  await page.locator('[data-action="paper-order-submit"]').click();
  await page.getByText("模拟已成交", { exact: true }).first().waitFor();
  assert.ok((await page.locator("#main").innerText()).includes("100 / 0"));
  await page.locator('[data-action="paper-settings"]').first().click(); await page.locator("#paper-enabled").check();
  await page.locator("#paper-symbols").fill("600000"); await page.locator("#paper-managed").fill("600000");
  // This browser fixture is intentionally offline for materials and uses its seeded cache.
  await page.locator("#paper-refreshMaterials").uncheck();
  await page.locator('[data-action="paper-settings-confirm"]').click(); await page.locator('[data-action="paper-settings-save"]').click();
  await page.locator('.mode-pill').filter({ hasText: "AI模拟自动交易" }).waitFor();
  await page.locator('[data-action="paper-run"]').click();
  await page.getByRole("button", { name: "查看决策依据", exact: true }).first().waitFor();
  await page.getByRole("button", { name: "查看决策依据", exact: true }).first().click();
  await page.getByRole("heading", { name: "AI模拟决策依据", exact: true }).waitFor();
  assert.ok((await page.locator("#overlay").innerText()).includes("模拟业务消息")); await page.keyboard.press("Escape");
  await page.locator('[data-action="paper-pause"]').first().click();
  await page.locator('.mode-pill').filter({ hasText: "人工模式" }).waitFor();
  const output = path.resolve("var/web-preview"); fs.mkdirSync(output, { recursive: true }); await page.screenshot({ path: path.join(output, "paper-portfolio-1280.png"), fullPage: true });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  await page.locator('.nav-item[href="#workbench"]').click(); await page.locator("#stock-canvas").getByText("测试股票", { exact: false }).first().waitFor();
  await page.locator("#stock-canvas").getByText("预测上涨", { exact: true }).waitFor();
  assert.ok((await page.locator("#stock-canvas").innerText()).includes("+2.00%"), "workbench shows a numeric scenario from the model, not a hardcoded observation");
  assert.ok((await page.locator("#stock-canvas").innerText()).includes("未来 5 根有效日K"));
  await page.locator(".assistant-reserved summary").click(); await page.locator("#chat-input").fill("现金流怎么样？");
  await page.locator('[data-action="paper-chat"]').click(); await page.locator('[data-action="paper-chat-submit"]').click();
  await page.getByRole("heading", { name: "投资助手 · 已保存问答", exact: true }).waitFor(); assert.ok((await page.locator("#overlay").innerText()).includes("不足以确认现金流"));
  await page.keyboard.press("Escape"); await page.locator('[data-action="paper-alerts"]').click();
  await page.locator("#paper-alert-price").fill("9.50"); await page.locator('[data-action="paper-alert-confirm"]').click(); await page.locator('[data-action="paper-alert-save"]').click();
  await page.getByText("监测中", { exact: false }).first().waitFor(); await page.locator('[data-action="paper-alert-cancel"]').click();
  await page.getByText("已撤销", { exact: false }).first().waitFor(); await page.keyboard.press("Escape");
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: path.join(output, "paper-workbench-1280.png"), fullPage: true });
  assert.ok(await page.locator("#chart [data-trade]").count() >= 1, "chart includes persisted virtual trade markers");
  await page.locator('.nav-item[href="#portfolio"]').click(); await page.getByRole("heading", { name: "模拟持仓", exact: true }).waitFor();
  const token = (await (await fetch(base + "/api/v1/bootstrap")).json()).data.sessionToken;
  row.lastPrice = 10.2;
  await fetch(base + "/api/v1/quotes/refresh", { method: "POST", headers: { "content-type": "application/json", "x-workspace-token": token }, body: JSON.stringify({ symbols: ["600000"] }) });
  await page.waitForFunction(() => document.querySelector("#main")?.innerText.includes("10.01 / 10.20"), null, { timeout: 20000 });
  assert.ok((await page.locator("#main").innerText()).includes("190.00"), "asset PnL repaints after quote-only changes without an account revision");
  // Mimic an autonomous background result. Projection polling must repaint it without an LLM call or manual stock selection.
  await page.locator('.nav-item[href="#workbench"]').click(); await page.locator("#stock-canvas").getByText("测试股票", { exact: false }).first().waitFor();
  const saved = new JsonFileStore(rt.config.forecastsFile).read(), previous = saved.items[0], callsBefore = modelCalls;
  new JsonFileStore(rt.config.forecastsFile).write({ ...saved, items: [{ ...previous, forecastId: "d".repeat(64), direction: "DOWN", thesis: "后台新预测，仅测试展示", returnRangePercent: { low: -6, base: -2, high: 1 } }, ...saved.items] });
  await page.locator("#stock-canvas").getByText("预测下跌", { exact: true }).waitFor({ timeout: 25000 });
  assert.ok((await page.locator("#stock-canvas").innerText()).includes("-2.00%")); assert.equal(modelCalls, callsBefore);
  assert.ok((await page.locator(".stock-list").innerText()).includes("预测下跌"));
  await page.screenshot({ path: path.join(output, "paper-forecast-light-1280.png"), fullPage: true });
  await page.locator('[data-action="theme"]').click();
  await page.screenshot({ path: path.join(output, "paper-forecast-dark-1280.png"), fullPage: true });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  await page.locator('[data-action="predict"]').first().click(); await page.getByRole("heading", { name: "确认生成涨跌幅预测", exact: true }).waitFor();
  assert.equal(modelCalls, callsBefore, "opening prediction confirmation has no model cost"); await page.keyboard.press("Escape");
  assert.equal(blocked.length, 0); assert.deepEqual(errors, []); assert.ok(modelCalls >= 2);
  console.log("模拟交易网页验收通过：初始化、手动买入/T+1、AI托管、模拟自动成交、决策依据、紧急暂停、问答、价格条件及K线B/S；真实外部请求0。");
} finally { await browser?.close(); await new Promise(resolve => server.close(resolve)); fs.rmSync(root, { recursive: true, force: true }); }
