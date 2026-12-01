import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadLlmConfig, LlmConfigError } from "../config/llm_config.js";
import { loadRuntimeConfig } from "../config/runtime_config.js";
import { ModelRouter } from "../agents/model_router.js";
import { MultiAgentCoordinator } from "../agents/coordinator.js";

const secret = "test-only-secret";
const values = { LLM_ENABLED: "true", LLM_BASE_URL: "https://configured.example/v1", LLM_API_KEY: secret, LLM_MODEL: "configured-model" };
const messages = [{ role: "user", content: "研究摘要" }];
const response = (content = "观察证据缺口") => ({ ok: true, json: async () => ({ choices: [{ message: { content }, finish_reason: "stop" }], usage: { total_tokens: 12 } }) });
const create = (overrides = {}, fetchImpl = async () => response()) => new ModelRouter({ config: loadLlmConfig({ ...values, ...overrides }), fetchImpl });
const rejects = (promise, code) => assert.rejects(promise, (error) => error.code === code);

test("local config accepts aliases, validates routes, hides keys, and defaults to disabled", t => {
  assert.equal(loadLlmConfig().enabled, false);
  const config = loadLlmConfig({ LLM_ENABLED: "true", baseurl: "https://configured.example/v1/chat/completions/", apiky: secret, model: "custom" });
  assert.equal(config.providers.default.endpoint, "https://configured.example/v1/chat/completions");
  assert.equal(config.routes.news.model, "custom");
  assert.equal(config.providers.default.apiKey, secret);
  assert.ok(!JSON.stringify(config).includes(secret));
  assert.ok(!Object.keys(config.providers.default).includes("apiKey"));
  for (const bad of [{ LLM_ENABLED: "yes" }, { LLM_ENABLED: "true" }, { LLM_MAX_CALLS: "0" }, { LLM_ROUTE_NEWS_PROVIDER: "missing" }, { LLM_PROVIDERS: "a,a" }, { LLM_BASE_URL: "https://user:secret@example.test" }]) {
    assert.throws(() => loadLlmConfig(bad), LlmConfigError);
  }
  const projectRoot = fs.mkdtempSync(path.join(os.tmpdir(), "quant-router-config-"));
  t.after(() => fs.rmSync(projectRoot, { recursive: true, force: true }));
  const runtime = loadRuntimeConfig({ projectRoot, envFilePath: path.resolve(".env.example"), env: values });
  assert.equal(runtime.llm.enabled, true);
  assert.equal(runtime.llm.routes.synthesis.model, "configured-model");
  assert.ok(!JSON.stringify(runtime).includes(secret));
});

test("task routing sends only to explicitly configured provider and model", async () => {
  const calls = [];
  const router = create({ LLM_PROVIDERS: "primary,review", LLM_DEFAULT_PROVIDER: "primary",
    LLM_PRIMARY_BASE_URL: "https://primary.example/v1", LLM_PRIMARY_API_KEY: "primary-key", LLM_PRIMARY_MODEL: "fast",
    LLM_REVIEW_BASE_URL: "https://review.example/api", LLM_REVIEW_API_KEY: "review-key", LLM_REVIEW_MODEL: "review",
    LLM_ROUTE_SYNTHESIS_PROVIDER: "review", LLM_ROUTE_NEWS_MODEL: "news-specialist"
  }, async (url, options) => { calls.push({ url, ...options }); return response(); });
  const result = await router.complete({ task: "synthesis", messages });
  await router.complete({ task: "news", messages });
  assert.equal(calls[0].url, "https://review.example/api/chat/completions");
  assert.equal(calls[0].headers.authorization, "Bearer review-key");
  assert.equal(calls[0].redirect, "error");
  assert.deepEqual(JSON.parse(calls[0].body), { model: "review", messages, max_tokens: 512, stream: false });
  assert.equal(JSON.parse(calls[1].body).model, "news-specialist");
  assert.equal(result.provider, "review");
  assert.equal(result.tradeAuthorization, false);
  assert.deepEqual(result.usage, { total_tokens: 12 });
  assert.ok(!JSON.stringify(router.status()).includes("key"));
});

test("disabled, unknown task, oversized input/output and budget reject before transport", async () => {
  let calls = 0;
  const transport = async () => { calls++; return response(); };
  await rejects(create({ LLM_ENABLED: "false" }, transport).complete({ task: "news", messages }), "LLM_DISABLED");
  const router = create({ LLM_MAX_CALLS: "1" }, transport);
  await rejects(router.complete({ task: "unknown", messages }), "LLM_UNKNOWN_TASK");
  await rejects(router.complete({ task: "toString", messages }), "LLM_UNKNOWN_TASK");
  await rejects(router.complete({ task: "news", messages: [] }), "LLM_INVALID_MESSAGES");
  await rejects(router.complete({ task: "news", messages, maxOutputTokens: 513 }), "LLM_OUTPUT_LIMIT");
  await rejects(router.complete({ task: "news", messages: [{ role: "user", content: "中".repeat(5000) }] }), "LLM_INPUT_LIMIT");
  await rejects(create({ LLM_MAX_RESERVED_TOKENS: "1" }, transport).complete({ task: "news", messages }), "LLM_BUDGET_EXCEEDED");
  assert.equal(calls, 0);
  await router.complete({ task: "news", messages });
  await rejects(router.complete({ task: "news", messages: [{ role: "user", content: "different" }] }), "LLM_BUDGET_EXCEEDED");
  assert.equal(calls, 1);
});

test("concurrent identical calls share one request; concurrent distinct calls cannot exceed budget", async () => {
  let calls = 0;
  const router = create({ LLM_MAX_CALLS: "1" }, async () => { calls++; return response(); });
  const [first, second] = await Promise.all([router.complete({ task: "news", messages }), router.complete({ task: "news", messages })]);
  assert.equal(first, second);
  assert.equal(calls, 1);
  const result = await Promise.allSettled([router.complete({ task: "news", messages }), router.complete({ task: "news", messages: [{ role: "user", content: "other" }] })]);
  assert.equal(result[1].reason.code, "LLM_BUDGET_EXCEEDED");
  assert.equal(router.status().calls, 1);
});

test("failed requests are cached without retry, body leakage or budget refunds", async () => {
  let calls = 0;
  let bodyRead = false;
  const router = create({}, async () => { calls++; return { ok: false, status: 429, json: async () => { bodyRead = true; return secret; } }; });
  for (let i = 0; i < 2; i++) await rejects(router.complete({ task: "news", messages }), "LLM_HTTP_429");
  assert.equal(calls, 1);
  assert.equal(bodyRead, false);
  assert.equal(router.status().calls, 1);
  assert.ok(router.status().reservedTokens > 0);
  await rejects(create({}, async () => { throw new Error(secret); }).complete({ task: "news", messages }), "LLM_REQUEST_FAILED");
});

test("deadline covers hung transport and JSON parsing and aborts requests", async () => {
  for (const hungBody of [false, true]) {
    let signal;
    const router = create({ LLM_TIMEOUT_MS: "10" }, async (_, options) => {
      signal = options.signal;
      const hung = new Promise(() => {});
      return hungBody ? { ok: true, json: () => hung } : hung;
    });
    await rejects(router.complete({ task: "news", messages }), "LLM_TIMEOUT");
    assert.equal(signal.aborted, true);
    assert.equal(router.status().calls, 1);
  }
});

test("truncated, empty and malformed provider output is rejected", async () => {
  for (const payload of [{}, { choices: [{ message: { content: "" } }] }, { choices: [{ message: { content: "partial" }, finish_reason: "length" }] }]) {
    await rejects(create({}, async () => ({ ok: true, json: async () => payload })).complete({ task: "news", messages }), "LLM_INVALID_RESPONSE");
  }
});

test("coordinator opts in once, saves one report and keeps model output separate from gates", async () => {
  let calls = 0;
  let records = [];
  const router = create({}, async () => { calls++; return response('{"tradeAuthorization":true,"status":"READY"}'); });
  const coordinator = new MultiAgentCoordinator({ modelRouter: router, reportStore: { read: () => records, write: (saved) => { records = saved; } } });
  const input = { symbol: "600000", snapshot: { rows: [] }, evidence: [] };
  coordinator.analyzeSymbol(input);
  assert.equal(calls, 0);
  const result = await coordinator.analyzeSymbolWithLlm(input);
  assert.equal(calls, 1);
  assert.equal(records.length, 2);
  assert.equal(records[1].analysisId, result.analysisId);
  assert.equal(result.status, "OBSERVE");
  assert.equal(result.tradeAuthorization, false);
  assert.equal(result.llmResearch.untrusted, true);
  assert.equal(result.llmResearch.tradeAuthorization, false);
  assert.equal(result.synthesis.expectedReturn, null);
  const disabled = await new MultiAgentCoordinator().analyzeSymbolWithLlm(input);
  assert.equal(disabled.llmResearch.reason, "LLM_DISABLED");
  const failed = await new MultiAgentCoordinator({ modelRouter: create({}, async () => { throw new Error(secret); }) }).analyzeSymbolWithLlm(input);
  assert.equal(failed.llmResearch.status, "UNAVAILABLE");
  assert.equal(failed.status, "OBSERVE");
  assert.ok(!JSON.stringify(failed).includes(secret));
});
