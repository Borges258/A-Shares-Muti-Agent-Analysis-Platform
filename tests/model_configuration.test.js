import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { once, EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { createLocalRuntime } from "../operations/local_runtime.js";
import { ModelConfigurationService } from "../operations/model_configuration_service.js";
import { MODEL_ROLES, routeFingerprint } from "../config/model_settings.js";
import { ModelRouter } from "../agents/model_router.js";
import { providerFetch, publicAddress, ProviderTransportError } from "../agents/provider_transport.js";
import { createWebServer } from "../operations/web_server.js";
import { JsonFileStore } from "../storage/json_file_store.js";

const secret = "private-test-credential";
const answer = () => Response.json({ choices: [{ message: { content: "OK" }, finish_reason: "stop" }] });
const routes = (provider, model) => Object.fromEntries(MODEL_ROLES.map((r) => [r.task, { provider, model }]));
function fixture(t, fetchImpl = async () => { throw new Error("No network expected"); }, extraEnv = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "quant-model-settings-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  let now = new Date("2026-11-29T08:00:00Z");
  const clock = () => now;
  const env = { LLM_ENABLED: "false", LLM_BASE_URL: "https://env.example/v1", LLM_API_KEY: secret, LLM_MODEL: "env-model", ...extraEnv };
  const runtimeFactory = () => createLocalRuntime({ projectRoot: root, env, clock });
  const service = new ModelConfigurationService({ runtimeFactory, clock, fetchImpl });
  const input = () => ({ revision: service.get().revision, enabled: false, providers: [{ id: "main", name: "研究大脑", baseUrl: "https://model.example/v1", apiKey: secret, defaultModel: "fast", models: ["fast", "deep"] }], routes: routes("main", "fast") });
  return { root, env, clock, runtimeFactory, service, input, advance: () => { now = new Date(now.valueOf() + 31000); } };
}

test("configuration reads inherit env without writes/network and expose eight roles but never secrets", (t) => {
  const f = fixture(t), config = f.service.get();
  assert.equal(config.revision, 0); assert.equal(config.source, "env"); assert.equal(config.roles.length, 8);
  assert.equal(config.providers[0].hasApiKey, true); assert.equal(JSON.stringify(config).includes(secret), false);
  assert.equal(fs.existsSync(f.runtimeFactory().config.llmSettingsFile), false);
  assert.equal(fs.existsSync(f.runtimeFactory().config.llmSecretKeyFile), false);
});

test("unified encrypted configuration persists across runtime restart; env and hard budgets remain unchanged", async (t) => {
  const f = fixture(t), saved = await f.service.save(f.input()), rt = f.runtimeFactory();
  assert.equal(saved.revision, 1); assert.equal(saved.source, "workspace");
  assert.equal(rt.config.llm.providers.main.apiKey, secret); assert.equal(rt.config.llm.routes.fact.provider, "main");
  assert.equal(rt.config.llm.maxDailyCalls, 3); assert.equal(rt.config.llm.enabled, false);
  assert.equal(rt.config.llm.source, "workspace"); assert.equal(rt.config.llm.revision, 1);
  assert.equal(fs.existsSync(path.join(f.root, ".env")), false);
  const disk = fs.readFileSync(rt.config.llmSettingsFile, "utf8");
  assert.equal(disk.includes(secret), false); assert.ok(JSON.parse(disk).providers[0].encryptedApiKey.data);
  assert.equal(JSON.stringify(rt.config).includes(secret), false); assert.equal(JSON.stringify(saved).includes("encryptedApiKey"), false);
  if (process.platform !== "win32") assert.equal(fs.statSync(rt.config.llmSecretKeyFile).mode & 0o777, 0o600);
});

test("all seven agent routes and synthesis resolve independently to the saved provider/model", async (t) => {
  const f = fixture(t), input = f.input(); input.enabled = true;
  input.providers.push({ ...input.providers[0], id: "review", name: "复核大脑", apiKey: "review-secret", baseUrl: "https://review.example/api" });
  input.routes = Object.fromEntries(MODEL_ROLES.map((r, i) => [r.task, { provider: i % 2 ? "review" : "main", model: i % 2 ? "deep" : "fast" }]));
  await f.service.save(input);
  const calls = [], router = new ModelRouter({ config: { ...f.runtimeFactory().config.llm, maxCalls: 8 }, fetchImpl: async (url, options) => { calls.push({ url, ...options }); return answer(); } });
  for (const role of MODEL_ROLES) { const result = await router.complete({ task: role.task, messages: [{ role: "user", content: role.name }] }); assert.deepEqual({ provider: result.provider, model: result.model }, input.routes[role.task]); }
  assert.equal(calls.length, 8); assert.ok(calls[1].url.startsWith("https://review.example/")); assert.equal(calls[1].headers.authorization, "Bearer review-secret");
});

test("explicit fallback route survives encrypted persistence and rejects same or unknown models", async t => {
  const f = fixture(t), input = f.input(); input.enabled = true;
  input.routes.synthesis.fallback = { provider: "main", model: "deep" };
  await f.service.save(input);
  assert.equal(f.service.get().automaticFallback, true);
  assert.deepEqual(f.runtimeFactory().config.llm.routes.synthesis.fallback, { provider: "main", model: "deep" });
  for (const model of ["fast", "missing"]) {
    const next = f.input(); next.routes.synthesis.fallback = { provider: "main", model };
    await assert.rejects(f.service.save(next)); assert.equal(f.service.get().revision, 1);
  }
});

test("blank keys preserve ciphertext semantics; new target requires new key and explicit clearing works", async (t) => {
  const f = fixture(t); await f.service.save(f.input());
  const next = f.input(); delete next.providers[0].apiKey;
  await f.service.save(next); assert.equal(f.runtimeFactory().config.llm.providers.main.apiKey, secret);
  next.revision = 2; next.providers[0].baseUrl = "https://other.example/v1";
  await assert.rejects(f.service.save(next), { code: "MODEL_KEY_REQUIRED_FOR_NEW_ADDRESS" });
  next.providers[0].apiKey = "new-target-secret"; await f.service.save(next);
  assert.equal(f.runtimeFactory().config.llm.providers.main.apiKey, "new-target-secret");
  next.revision = 3; delete next.providers[0].apiKey; next.providers[0].clearApiKey = true;
  await f.service.save(next); assert.equal(f.service.get().providers[0].hasApiKey, false);
});

test("version conflict and invalid references never overwrite committed configuration", async (t) => {
  const f = fixture(t), original = f.input(); await f.service.save(original);
  await assert.rejects(f.service.save(original), { code: "MODEL_CONFIG_CONFLICT" });
  for (const mutate of [(i) => { i.routes.fact.provider = "unknown"; }, (i) => { i.routes.quant.model = "missing"; }, (i) => { delete i.routes.strategy; }, (i) => { i.hardBudget = 99; }, (i) => { i.providers[0].apiKey = "bad\nkey"; }, (i) => { i.routes.news.apiKey = secret; }]) {
    const next = f.input(); mutate(next); await assert.rejects(f.service.save(next)); assert.equal(f.service.get().revision, 1);
  }
});

test("managed targets reject local addresses, userinfo, query secrets and unsafe protocols without probes", async (t) => {
  const f = fixture(t);
  for (const url of ["http://model.example/v1", "https://127.0.0.1/v1", "https://localhost/v1", "https://x.internal/v1", "https://[::1]/v1", "https://model.example/v1?key=x", "https://user:pass@model.example/v1", "https://model.example:444/v1"]) {
    const next = f.input(); next.providers[0].baseUrl = url; await assert.rejects(f.service.save(next));
  }
  assert.equal(f.service.get().revision, 0);
});

test("missing encryption key or damaged config fails closed without replacing existing data", async (t) => {
  const f = fixture(t); await f.service.save(f.input());
  const rt = f.runtimeFactory(), original = fs.readFileSync(rt.config.llmSettingsFile, "utf8");
  fs.renameSync(rt.config.llmSecretKeyFile, `${rt.config.llmSecretKeyFile}.test-backup`);
  assert.throws(() => f.runtimeFactory(), { code: "MODEL_VAULT_UNAVAILABLE" }); assert.equal(fs.readFileSync(rt.config.llmSettingsFile, "utf8"), original);
  fs.renameSync(`${rt.config.llmSecretKeyFile}.test-backup`, rt.config.llmSecretKeyFile);
  new JsonFileStore(rt.config.llmSettingsFile).write({ version: 99 }); assert.throws(() => f.runtimeFactory(), { code: "MODEL_CONFIG_INVALID" });
});

test("catalog lookup is one explicit backend request, returns bounded models and does not spend inference budget", async (t) => {
  let calls = 0;
  const f = fixture(t, async (url, options) => { calls++; assert.equal(url, "https://model.example/v1/models"); assert.equal(options.method, "GET"); assert.equal(options.headers.authorization, `Bearer ${secret}`); return Response.json({ data: [{ id: "deep" }, { id: "fast" }, { id: "fast" }, { id: "bad\nmodel" }] }); });
  await f.service.save(f.input());
  await assert.rejects(f.service.remote("main", "models", { revision: 1, confirm: false })); assert.equal(calls, 0);
  const result = await f.service.remote("main", "models", { revision: 1, confirm: true });
  assert.deepEqual(result.models, ["deep", "fast"]); assert.equal(calls, 1); assert.equal(JSON.stringify(result).includes(secret), false);
  assert.equal(fs.existsSync(f.runtimeFactory().config.llmBudgetFile), false);
  await assert.rejects(f.service.remote("main", "models", { revision: 1, confirm: true }), { code: "MODEL_DIAGNOSTIC_LIMIT" });
});

test("explicit connection test may run with analysis disabled but reserves shared daily inference quota", async (t) => {
  let calls = 0;
  const f = fixture(t, async (_, options) => { calls++; assert.equal(JSON.parse(options.body).max_tokens, 8); return answer(); });
  await f.service.save(f.input());
  const result = await f.service.remote("main", "test", { revision: 1, confirm: true }); assert.equal(result.status, "SUCCESS");
  assert.equal(calls, 1); assert.equal(f.runtimeFactory().config.llm.enabled, false);
  const usage = new JsonFileStore(f.runtimeFactory().config.llmBudgetFile).read(); assert.equal(Object.values(usage.days)[0].calls, 1);
  assert.equal(f.service.get().providers[0].diagnostics.test.status, "SUCCESS");
  await assert.rejects(f.service.remote("main", "test", { revision: 1, confirm: true }), { code: "MODEL_DIAGNOSTIC_LIMIT" });
});

test("diagnostic failures never echo provider output, retry or refund shared model quota", async (t) => {
  let calls = 0;
  const f = fixture(t, async () => { calls++; throw new Error(secret); }, { LLM_MAX_DAILY_CALLS: "1" }); await f.service.save(f.input());
  const result = await f.service.remote("main", "test", { revision: 1, confirm: true }); assert.equal(result.status, "FAILED"); assert.equal(calls, 1); assert.equal(JSON.stringify(result).includes(secret), false);
  f.advance(); const second = await f.service.remote("main", "test", { revision: 1, confirm: true }); assert.equal(second.reason, "BUDGET"); assert.equal(calls, 1);
  assert.equal(JSON.stringify(f.service.get()).includes(secret), false);
});

test("changing provider configuration invalidates its old connection diagnosis", async (t) => {
  const f = fixture(t, async () => answer()); await f.service.save(f.input()); await f.service.remote("main", "test", { revision: 1, confirm: true });
  const next = f.input(); next.providers[0].defaultModel = "deep"; await f.service.save(next);
  assert.deepEqual(f.service.get().providers[0].diagnostics, {});
});

test("public address policy and pinned DNS prevent private targets or DNS rebinding", async () => {
  for (const address of ["127.0.0.1", "10.1.2.3", "169.254.169.254", "172.16.1.1", "192.168.1.1", "100.64.0.1", "::1", "fc00::1", "::ffff:127.0.0.1"]) assert.equal(publicAddress(address), false);
  let requests = 0;
  await assert.rejects(providerFetch("https://public.example/models", {}, { lookupImpl: async () => [{ address: "127.0.0.1", family: 4 }], requestImpl: () => { requests++; } })); assert.equal(requests, 0);
  const response = await providerFetch("https://public.example/models", {}, { lookupImpl: async () => [{ address: "8.8.8.8", family: 4 }], requestImpl: (_, options, callback) => {
    requests++; options.lookup("public.example", { all: true }, (error, addresses) => { assert.equal(error, null); assert.deepEqual(addresses, [{ address: "8.8.8.8", family: 4 }]); });
    const request = new EventEmitter(); request.end = () => { const body = new PassThrough(); body.statusCode = 200; callback(body); body.end('{"data":[]}'); }; return request;
  } });
  assert.deepEqual(await response.json(), { data: [] }); assert.equal(requests, 1);
});

test("model configuration HTTP writes require token and origin, reads are secret-free and never invoke providers", async (t) => {
  const f = fixture(t); let calls = 0;
  const server = createWebServer({ projectRoot: f.root, env: f.env, clock: f.clock, modelConfigurationFactory: (opts) => new ModelConfigurationService({ ...opts, fetchImpl: async () => { calls++; return answer(); } }) });
  server.listen(0, "127.0.0.1"); await once(server, "listening"); t.after(() => new Promise((resolve) => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}/api/v1`;
  const read = async (route, options) => { const r = await fetch(base + route, options); return { status: r.status, body: await r.json() }; };
  const token = (await read("/bootstrap")).body.data.sessionToken;
  const post = (route, input, headers = {}) => read(route, { method: "POST", headers: { "content-type": "application/json", "x-workspace-token": token, ...headers }, body: JSON.stringify(input) });
  assert.equal((await read("/llm/config")).body.data.roles.length, 8); assert.equal(calls, 0);
  assert.equal((await post("/llm/config", f.input(), { "x-workspace-token": "bad" })).status, 403);
  assert.equal((await post("/llm/config", f.input(), { origin: "https://attacker.example" })).status, 403);
  const saved = await post("/llm/config", f.input()); assert.equal(saved.status, 200); assert.equal(JSON.stringify(saved).includes(secret), false);
  const status = (await read("/llm/status")).body.data;
  assert.equal(status.source, "workspace"); assert.equal(status.revision, 1); assert.equal(status.routes.synthesis.provider, "main");
  assert.equal((await post("/llm/providers/main/test", { revision: 1, confirm: false })).status, 400); assert.equal(calls, 0);
  assert.equal((await post("/llm/providers/main/test", { revision: 1, confirm: true })).body.data.status, "SUCCESS"); assert.equal(calls, 1);
  assert.equal((await read("/llm/status")).body.data.providers[0].tested, true);
  assert.equal((await post("/llm/config", { ...f.input(), revision: 0 })).status, 409);
});

test("catalog can be discovered before selecting a default model, while inference test remains blocked", async (t) => {
  const f = fixture(t, async () => Response.json({ data: [{ id: "discovered-model" }] })), input = f.input();
  input.providers[0].models = []; input.providers[0].defaultModel = ""; input.routes = routes("main", "");
  await f.service.save(input);
  assert.deepEqual((await f.service.remote("main", "models", { revision: 1, confirm: true })).models, ["discovered-model"]);
  await assert.rejects(f.service.remote("main", "test", { revision: 1, confirm: true }), { code: "MODEL_PROVIDER_INCOMPLETE" });
});

test("concurrent configuration writers commit at most one version without overwriting the winner", async (t) => {
  const f = fixture(t), a = f.input(), b = f.input(); b.providers[0].name = "另一个修改";
  const results = await Promise.allSettled([f.service.save(a), f.service.save(b)]);
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1); assert.equal(f.service.get().revision, 1);
});

test("diagnostic quota survives service restart and caps catalog attempts independently of inference", async (t) => {
  let calls = 0;
  const transport = async () => { calls++; return Response.json({ data: [] }); };
  const f = fixture(t, transport); await f.service.save(f.input());
  for (let i = 0; i < 10; i++) { const restarted = new ModelConfigurationService({ ...f, fetchImpl: transport }); await restarted.remote("main", "models", { revision: 1, confirm: true }); f.advance(); }
  await assert.rejects(f.service.remote("main", "models", { revision: 1, confirm: true }), { code: "MODEL_DIAGNOSTIC_LIMIT" }); assert.equal(calls, 10);
});

test("pinned provider transport denies redirects, oversized bodies and hung DNS without further requests", async () => {
  for (const [status, maxBytes, body] of [[302, 1024, "redirect"], [200, 4, "too-large"]]) {
    let calls = 0;
    await assert.rejects(providerFetch("https://public.example/models", {}, { maxBytes, lookupImpl: async () => [{ address: "8.8.8.8", family: 4 }], requestImpl: (_, _options, callback) => {
      calls++; const request = new EventEmitter(); request.destroy = () => {}; request.end = () => { const stream = new PassThrough(); stream.statusCode = status; callback(stream); stream.end(body); }; return request;
    } })); assert.equal(calls, 1);
  }
  await assert.rejects(providerFetch("https://public.example/models", {}, { timeoutMs: 5, lookupImpl: () => new Promise(() => {}), requestImpl: () => assert.fail("Must not connect") }));
});

test("research cache fingerprints include the target endpoint but not unrelated saves or credential rotation", async (t) => {
  const f = fixture(t); await f.service.save(f.input());
  const before = routeFingerprint(f.runtimeFactory().config.llm, "synthesis");
  const next = f.input(); next.providers[0].name = "只改显示名"; next.routes.news.model = "deep"; next.providers[0].apiKey = "rotated-secret";
  await f.service.save(next); assert.equal(routeFingerprint(f.runtimeFactory().config.llm, "synthesis"), before);
  next.revision = 2; next.providers[0].baseUrl = "https://new-target.example/v1"; await f.service.save(next);
  assert.notEqual(routeFingerprint(f.runtimeFactory().config.llm, "synthesis"), before);
});

test("configured backup target participates in research cache identity", () => {
  const config = { routes: { synthesis: { provider: "main", model: "fast", fallback: { provider: "backup", model: "deep" } } },
    providers: { main: { endpoint: "https://primary.example/v1" }, backup: { endpoint: "https://backup.example/v1" } } };
  const before = routeFingerprint(config, "synthesis"); config.providers.backup.endpoint = "https://changed.example/v1";
  assert.notEqual(routeFingerprint(config, "synthesis"), before);
});

test("added providers do not silently redirect roles; explicit selection survives restart and overrides changed env", async t => {
  const f = fixture(t), first = f.input(); first.enabled = true;
  await f.service.save(first);
  const next = f.input(); next.enabled = true;
  next.providers.push({ id: "custom", name: "自定义大脑", baseUrl: "https://custom.example/api/v1/chat/completions/", apiKey: "custom-only-key", models: ["custom-model"], defaultModel: "custom-model" });
  await f.service.save(next);
  assert.equal(f.service.get().routes.synthesis.provider, "main", "saving a provider is not authority to change role assignments");
  const saved = f.service.get();
  await f.service.save({ revision: saved.revision, enabled: true, providers: saved.providers.map(({ id, name, baseUrl, defaultModel, models }) => ({ id, name, baseUrl, defaultModel, models })), routes: routes("custom", "custom-model") });
  f.env.LLM_BASE_URL = "not-a-url"; f.env.LLM_API_KEY = "must-not-be-used"; f.env.LLM_MODEL = "old-model";
  const config = f.runtimeFactory().config.llm;
  assert.equal(config.source, "workspace"); assert.equal(config.revision, 3);
  let calls = 0;
  const router = new ModelRouter({ config, fetchImpl: async (url, options) => {
    calls++; assert.equal(url, "https://custom.example/api/v1/chat/completions");
    assert.equal(options.headers.authorization, "Bearer custom-only-key"); assert.equal(JSON.parse(options.body).model, "custom-model");
    return answer();
  } });
  assert.equal((await router.complete({ task: "synthesis", messages: [{ role: "user", content: "test" }] })).provider, "custom");
  assert.equal(calls, 1);
});

test("connection and catalog diagnostics expose sanitized specific failures with one request per action", async t => {
  for (const kind of ["test", "models"]) {
    let status = 401, calls = 0;
    const f = fixture(t, async () => { calls++; return new Response(secret, { status }); }, { LLM_MAX_DAILY_CALLS: "10" });
    await f.service.save(f.input());
    for (status of [400, 401, 403, 404, 429, 503]) {
      const before = calls, result = await f.service.remote("main", kind, { revision: 1, confirm: true });
      assert.equal(result.reason, `LLM_HTTP_${status}`); assert.equal(result.status, "FAILED");
      assert.equal(result.providerId, "main"); assert.equal(result.source, "workspace"); assert.equal(result.revision, 1);
      assert.equal(calls, before + 1); assert.equal(JSON.stringify(result).includes(secret), false); f.advance();
    }
  }
});

test("short reasoning probe verifies connection without claiming complete output or weakening research validation", async t => {
  const response = () => Response.json({ choices: [{ message: { content: null, reasoning_content: "thinking" }, finish_reason: "length" }] });
  let calls = 0;
  const f = fixture(t, async () => { calls++; return response(); }); await f.service.save(f.input());
  const result = await f.service.remote("main", "test", { revision: 1, confirm: true });
  assert.equal(result.status, "SUCCESS"); assert.equal(result.outputComplete, false); assert.equal(calls, 1);
  const router = new ModelRouter({ config: { ...f.runtimeFactory().config.llm, enabled: true }, fetchImpl: async () => response() });
  await assert.rejects(router.complete({ task: "synthesis", messages: [{ role: "user", content: "test" }] }), { code: "LLM_INVALID_RESPONSE" });
  assert.equal(JSON.stringify(f.service.get()).includes("thinking"), false);
});

test("managed transport retains HTTP status for router and never falls back on authentication failure", async t => {
  const f = fixture(t), input = f.input(); input.enabled = true; input.routes.synthesis.fallback = { provider: "main", model: "deep" };
  await f.service.save(input); let calls = 0;
  const transport = (url, options) => providerFetch(url, options, { lookupImpl: async () => [{ address: "8.8.8.8", family: 4 }], requestImpl: (_, _options, callback) => {
    calls++; const request = new EventEmitter(); request.end = () => { const stream = new PassThrough(); stream.statusCode = 401; callback(stream); stream.end(secret); }; return request;
  } });
  const router = new ModelRouter({ config: f.runtimeFactory().config.llm, fetchImpl: transport });
  await assert.rejects(router.complete({ task: "synthesis", messages: [{ role: "user", content: "test" }] }), { code: "LLM_HTTP_401" });
  assert.equal(calls, 1);
});

test("DNS, TLS, timeout and unsafe destinations retain safe diagnostic codes without raw errors", async t => {
  for (const [error, expected] of [[Object.assign(new Error(secret), { code: "ENOTFOUND" }), "LLM_DNS_FAILED"],
    [Object.assign(new Error(secret), { code: "CERT_HAS_EXPIRED" }), "LLM_TLS_FAILED"],
    [new ProviderTransportError("LLM_TIMEOUT"), "LLM_TIMEOUT"], [new ProviderTransportError("LLM_ADDRESS_BLOCKED"), "LLM_ADDRESS_BLOCKED"]]) {
    const f = fixture(t, async () => { throw error; }); await f.service.save(f.input());
    const result = await f.service.remote("main", "test", { revision: 1, confirm: true });
    assert.equal(result.reason, expected); assert.equal(JSON.stringify(result).includes(secret), false);
  }
});
