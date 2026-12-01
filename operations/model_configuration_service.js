import { ModelSettingsStore, ModelSettingsError, MODEL_ROLES, normalizeBaseUrl, checkProfile, providerStamp } from "../config/model_settings.js";
import { withWorkspaceLock } from "./workspace_lock.js";
import { providerFetch, ProviderTransportError, providerErrorCode } from "../agents/provider_transport.js";
import { LlmBudget } from "../agents/llm_budget.js";
import { JsonFileStore } from "../storage/json_file_store.js";

const fields = (object, allowed) => object && typeof object === "object" && !Array.isArray(object) && Object.keys(object).every((k) => allowed.includes(k));
const invalid = () => { throw new ModelSettingsError("MODEL_CONFIG_INVALID"); };
async function diagnosticJson(fetcher, url, options) {
  const controller = new AbortController(); let timer;
  try {
    return await Promise.race([(async () => {
      const response = await fetcher(url, { ...options, redirect: "error", signal: controller.signal });
      if (!response.ok) throw new ProviderTransportError(Number.isInteger(response.status) && response.status >= 400 && response.status <= 599 ? `LLM_HTTP_${response.status}` : "LLM_INVALID_RESPONSE");
      const raw = await response.text();
      if (Buffer.byteLength(raw) > 1048576) throw new ProviderTransportError("LLM_RESPONSE_LIMIT");
      try { return JSON.parse(raw); } catch { throw new ProviderTransportError("LLM_INVALID_RESPONSE"); }
    })(), new Promise((_, reject) => { timer = setTimeout(() => { reject(new ProviderTransportError("LLM_TIMEOUT")); controller.abort(); }, 10000); })]);
  } finally { clearTimeout(timer); }
}
class ModelConfigurationService {
  constructor({ runtimeFactory, clock = () => new Date(), fetchImpl = null }) { Object.assign(this, { runtimeFactory, clock, fetchImpl }); }
  store(rt) { return new ModelSettingsStore({ filePath: rt.config.llmSettingsFile, keyFilePath: rt.config.llmSecretKeyFile }); }
  profile(rt, store = this.store(rt)) { return store.read() || store.fromConfig(rt.config.llm); }
  get() { const rt = this.runtimeFactory(), store = this.store(rt); return store.public(this.profile(rt, store)); }
  async save(input) {
    if (!fields(input, ["revision", "enabled", "providers", "routes"]) || !Number.isSafeInteger(input.revision) || typeof input.enabled !== "boolean" || !Array.isArray(input.providers) || input.providers.length > 10) invalid();
    const first = this.runtimeFactory();
    return withWorkspaceLock(first.config.storageDirectory, () => {
      const rt = this.runtimeFactory(), store = this.store(rt), previous = this.profile(rt, store);
      if (input.revision !== previous.revision) throw new ModelSettingsError("MODEL_CONFIG_CONFLICT");
      const providers = input.providers.map((p) => {
        if (!fields(p, ["id", "name", "baseUrl", "apiKey", "clearApiKey", "defaultModel", "models"]) || p.apiKey !== undefined && typeof p.apiKey !== "string" || p.clearApiKey !== undefined && typeof p.clearApiKey !== "boolean") invalid();
        const old = previous.providers.find((v) => v.id === p.id), baseUrl = normalizeBaseUrl(p.baseUrl);
        if (old?.apiKey && baseUrl !== old.baseUrl && !p.apiKey && !p.clearApiKey) throw new ModelSettingsError("MODEL_KEY_REQUIRED_FOR_NEW_ADDRESS");
        return { id: p.id, name: p.name, baseUrl, apiKey: p.clearApiKey ? "" : p.apiKey || old?.apiKey || "", defaultModel: p.defaultModel, models: p.models };
      });
      if (!fields(input.routes, MODEL_ROLES.map((r) => r.task))) invalid();
      const routes = Object.fromEntries(Object.entries(input.routes).map(([task, r]) => {
        if (!fields(r, ["provider", "model", "fallback"]) || r.fallback !== undefined && r.fallback !== null && !fields(r.fallback, ["provider", "model"])) invalid();
        return [task, { provider: r.provider, model: r.model, ...(r.fallback ? { fallback: { provider: r.fallback.provider, model: r.fallback.model } } : {}) }];
      }));
      const diagnostics = Object.fromEntries(providers.filter((p) => { const old = previous.providers.find((v) => v.id === p.id); return old && providerStamp(old) === providerStamp(p); }).map((p) => [p.id, previous.diagnostics?.[p.id] || {}]));
      const profile = checkProfile({ enabled: input.enabled, providers, routes, diagnostics, updatedAt: this.clock().toISOString() });
      store.write(profile, input.revision);
      rt.audit.append({ eventType: "MODEL_CONFIGURATION_SAVED", actorRole: "SYSTEM_OPERATOR", entityType: "MODEL_CONFIG", entityId: String(input.revision + 1), payload: { revision: input.revision + 1, enabled: input.enabled, providerCount: providers.length, tradeAuthorization: false } });
      return store.public(store.read());
    });
  }
  async remote(providerId, kind, input) {
    if (!["test", "models"].includes(kind) || !fields(input, ["revision", "confirm"]) || input.confirm !== true || !Number.isSafeInteger(input.revision)) invalid();
    const first = this.runtimeFactory();
    return withWorkspaceLock(first.config.storageDirectory, async () => {
      const rt = this.runtimeFactory(), store = this.store(rt), profile = this.profile(rt, store);
      if (!profile.revision || profile.revision !== input.revision) throw new ModelSettingsError("MODEL_CONFIG_CONFLICT");
      const p = profile.providers.find((v) => v.id === providerId);
      if (!p?.baseUrl || !p.apiKey || kind === "test" && !p.defaultModel) throw new ModelSettingsError("MODEL_PROVIDER_INCOMPLETE");
      // Separate from inference allowance: both actions still have persisted finite quotas/cooldowns.
      const quotaStore = new JsonFileStore(rt.config.llmDiagnosticsBudgetFile, { defaultValue: { version: 1, days: {}, attempts: {} } }), quota = quotaStore.read();
      if (quota?.version !== 1 || !quota.days || typeof quota.days !== "object" || Array.isArray(quota.days) || !quota.attempts || typeof quota.attempts !== "object" || Array.isArray(quota.attempts)) throw new ModelSettingsError("MODEL_CONFIG_INVALID");
      const now = this.clock(), day = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
      const count = quota.days[day] || 0, key = `${providerId}:${kind}`, last = quota.attempts[key];
      if (last !== undefined && !Number.isFinite(new Date(last).valueOf())) invalid();
      if (!Number.isSafeInteger(count) || count < 0) invalid();
      if (!rt.config.llm.unlimited && count >= 10 || last && now.valueOf() - new Date(last).valueOf() < 30000) throw new ModelSettingsError("MODEL_DIAGNOSTIC_LIMIT");
      quota.days[day] = count + 1; quota.attempts[key] = now.toISOString(); quotaStore.write(quota);
      const started = Date.now(); let result;
      try {
        if (kind === "models") {
          const fetcher = this.fetchImpl || providerFetch;
          const payload = await diagnosticJson(fetcher, `${p.baseUrl}/models`, { method: "GET", headers: { authorization: `Bearer ${p.apiKey}` } });
          if (!Array.isArray(payload?.data) || payload.data.length > 5000) throw new ProviderTransportError("LLM_INVALID_RESPONSE");
          const models = [...new Set(payload.data.map((m) => m?.id).filter((id) => typeof id === "string" && id.trim() && id.length <= 160 && !/[\x00-\x1f\x7f]/u.test(id) && !id.includes(p.apiKey)))].sort().slice(0, 200);
          result = { status: "SUCCESS", models, truncated: payload.data.length > models.length, checkedAt: now.toISOString(), latencyMs: Date.now() - started };
        } else {
          // Explicit one-shot inference: reserves the SAME persisted daily budget as research calls.
          const budget = new LlmBudget({ store: new JsonFileStore(rt.config.llmBudgetFile, { defaultValue: { version: 1, days: {} } }), clock: this.clock, maxCalls: rt.config.llm.maxDailyCalls, maxReservedTokens: rt.config.llm.maxDailyReservedTokens, unlimited: rt.config.llm.unlimited });
          const messages = [{ role: "user", content: "Reply only OK." }], maxTokens = Math.min(8, rt.config.llm.maxOutputTokens);
          const inputBytes = Buffer.byteLength(JSON.stringify(messages)), reservation = inputBytes + messages.length * 32 + maxTokens;
          if (inputBytes > rt.config.llm.maxInputBytes) throw new ProviderTransportError("LLM_INVALID_RESPONSE");
          if (!rt.config.llm.unlimited && reservation > rt.config.llm.maxReservedTokens) throw new ModelSettingsError("LLM_BUDGET_EXCEEDED");
          budget.reserve(reservation);
          // Test the explicitly selected persisted provider, not the current agent or .env default.
          const payload = await diagnosticJson(this.fetchImpl || providerFetch, `${p.baseUrl}/chat/completions`, {
            method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${p.apiKey}` },
            body: JSON.stringify({ model: p.defaultModel, messages, max_tokens: maxTokens, stream: false })
          });
          const choice = payload?.choices?.[0], message = choice?.message;
          const hasText = typeof message?.content === "string" && Boolean(message.content.trim());
          const hasReasoning = typeof message?.reasoning_content === "string" && Boolean(message.reasoning_content.trim());
          const complete = hasText && [undefined, null, "stop"].includes(choice?.finish_reason);
          // An eight-token probe may be consumed by reasoning. Connection != usable research output.
          if (!complete && !(choice?.finish_reason === "length" && (hasText || hasReasoning))) throw new ProviderTransportError("LLM_INVALID_RESPONSE");
          result = { status: "SUCCESS", checkedAt: now.toISOString(), latencyMs: Date.now() - started, model: p.defaultModel, outputComplete: complete };
        }
      } catch (e) { result = { status: "FAILED", checkedAt: now.toISOString(), reason: typeof e?.code === "string" && e.code.includes("BUDGET") ? "BUDGET" : providerErrorCode(e) }; }
      result = { ...result, providerId, source: "workspace", revision: profile.revision };
      // Never store or echo provider response text, keys, request bodies or stack traces.
      store.diagnostic(profile, providerId, kind, { ...result, models: undefined });
      rt.audit.append({ eventType: "MODEL_PROVIDER_DIAGNOSTIC", actorRole: "SYSTEM_OPERATOR", entityType: "MODEL_PROVIDER", entityId: providerId, payload: { kind, status: result.status, tradeAuthorization: false } });
      return result;
    });
  }
}
export { ModelConfigurationService };
