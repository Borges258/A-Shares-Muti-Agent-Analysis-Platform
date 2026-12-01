import fs from "node:fs";
import path from "node:path";
import { randomBytes, createCipheriv, createDecipheriv, createHash } from "node:crypto";
import { JsonFileStore } from "../storage/json_file_store.js";
import { loadLlmConfig } from "./llm_config.js";

const MODEL_ROLES = Object.freeze([
  ["market", "MARKET_ANALYSIS_AGENT", "行情观察员"], ["fundamental", "FUNDAMENTAL_ANALYSIS_AGENT", "财报分析师"],
  ["disclosure", "DISCLOSURE_ANALYSIS_AGENT", "公告解读员"], ["news", "NEWS_ANALYSIS_AGENT", "新闻情报员"],
  ["fact", "FACT_VERIFICATION_AGENT", "事实核验员"], ["quant", "QUANT_ANALYSIS_AGENT", "量化研究员"],
  ["strategy", "STRATEGY_ASSESSMENT_AGENT", "策略评估员"], ["synthesis", "SYNTHESIS", "综合研究助手"]
].map(([task, agentId, name]) => Object.freeze({ task, agentId, name })));
class ModelSettingsError extends Error { constructor(code) { super(code); this.name = "ModelSettingsError"; this.code = code; } }
const fail = () => { throw new ModelSettingsError("MODEL_CONFIG_INVALID"); };
const text = (value, max, empty = false) => typeof value === "string" && value.length <= max && !/[\x00-\x1f\x7f]/u.test(value) && (empty || value.trim().length > 0);
function normalizeBaseUrl(value) {
  if (value === "") return "";
  if (!text(value, 2048)) fail();
  let url; try { url = new URL(value); } catch { fail(); }
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash || url.port && url.port !== "443") fail();
  const host = url.hostname.toLowerCase();
  if (!host.includes(".") || host.endsWith(".local") || host.endsWith(".localhost") || host.endsWith(".internal") || /^[\d.]+$/u.test(host) || host.includes(":")) fail();
  return url.href.replace(/\/+$/u, "").replace(/\/chat\/completions$/u, "");
}
function checkProfile(profile) {
  if (!profile || typeof profile.enabled !== "boolean" || !Array.isArray(profile.providers) || !profile.providers.length || profile.providers.length > 10 || !profile.routes || typeof profile.routes !== "object" || Array.isArray(profile.routes)) fail();
  const ids = new Set();
  for (const p of profile.providers) {
    if (!p || !/^[a-z][a-z0-9_]{0,39}$/u.test(p.id) || ids.has(p.id) || !text(p.name, 80) || !text(p.apiKey, 4096, true) || !text(p.defaultModel, 160, true)
      || !Array.isArray(p.models) || p.models.length > 50 || new Set(p.models).size !== p.models.length || p.models.some((m) => !text(m, 160)) || p.defaultModel && !p.models.includes(p.defaultModel)) fail();
    ids.add(p.id); if (normalizeBaseUrl(p.baseUrl) !== p.baseUrl) fail();
  }
  if (Object.keys(profile.routes).length !== MODEL_ROLES.length || Object.keys(profile.routes).some((k) => !MODEL_ROLES.some((r) => r.task === k))) fail();
  for (const role of MODEL_ROLES) {
    const r = profile.routes[role.task], p = profile.providers.find((v) => v.id === r?.provider);
    if (!p || !text(r.model, 160, true) || r.model && !p.models.includes(r.model) || profile.enabled && (!p.baseUrl || !p.apiKey || !r.model)) fail();
    if (r.fallback !== undefined && r.fallback !== null) {
      const f = r.fallback, backup = profile.providers.find(v => v.id === f?.provider);
      if (!backup || !text(f.model, 160) || !backup.models.includes(f.model) || f.provider === r.provider && f.model === r.model
        || profile.enabled && (!backup.baseUrl || !backup.apiKey)) fail();
    }
  }
  return profile;
}
function providerStamp(p) { return createHash("sha256").update(JSON.stringify([p.id, p.baseUrl, p.apiKey, p.defaultModel])).digest("hex"); }
function routeFingerprint(config, task) {
  const route = config.routes[task];
  return createHash("sha256").update(JSON.stringify({ task, ...route, endpoint: config.providers[route.provider]?.endpoint,
    ...(route.fallback ? { fallbackEndpoint: config.providers[route.fallback.provider]?.endpoint } : {}) })).digest("hex");
}
class ModelSettingsStore {
  constructor({ filePath, keyFilePath }) { this.filePath = filePath; this.keyFilePath = keyFilePath; }
  key(create = false) {
    try {
      if (!fs.existsSync(this.keyFilePath) && create) {
        fs.mkdirSync(path.dirname(this.keyFilePath), { recursive: true });
        const fd = fs.openSync(this.keyFilePath, "wx", 0o600);
        try { fs.writeFileSync(fd, randomBytes(32)); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
      }
      const value = fs.readFileSync(this.keyFilePath); if (value.length !== 32) fail(); return value;
    } catch { throw new ModelSettingsError("MODEL_VAULT_UNAVAILABLE"); }
  }
  seal(value, id) {
    if (!value) return null;
    const iv = randomBytes(12), cipher = createCipheriv("aes-256-gcm", this.key(true), iv);
    cipher.setAAD(Buffer.from(`model-settings:1:${id}`));
    const data = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
    return { iv: iv.toString("base64"), tag: cipher.getAuthTag().toString("base64"), data: data.toString("base64") };
  }
  open(value, id) {
    if (value === null) return "";
    try {
      const cipher = createDecipheriv("aes-256-gcm", this.key(), Buffer.from(value.iv, "base64"));
      cipher.setAAD(Buffer.from(`model-settings:1:${id}`)); cipher.setAuthTag(Buffer.from(value.tag, "base64"));
      return Buffer.concat([cipher.update(Buffer.from(value.data, "base64")), cipher.final()]).toString("utf8");
    } catch { throw new ModelSettingsError("MODEL_VAULT_UNAVAILABLE"); }
  }
  raw() {
    const store = new JsonFileStore(this.filePath, { defaultValue: null });
    let raw; try { raw = store.read(); } catch { throw new ModelSettingsError("MODEL_CONFIG_INVALID"); }
    if (raw !== null && (raw.version !== 1 || !Number.isSafeInteger(raw.revision) || raw.revision < 1 || !Array.isArray(raw.providers))) fail();
    if (raw === null && store.exists()) fail();
    return { store, raw };
  }
  read() {
    const { raw } = this.raw(); if (!raw) return null;
    const profile = { ...raw, providers: raw.providers.map(({ encryptedApiKey, ...p }) => ({ ...p, apiKey: this.open(encryptedApiKey, p.id) })) };
    checkProfile(profile); return profile;
  }
  fromConfig(config) {
    const providers = Object.values(config.providers).map((p) => ({ id: p.id, name: p.name || (p.id === "default" ? "我的默认提供商" : p.id),
      baseUrl: p.endpoint ? p.endpoint.replace(/\/chat\/completions$/u, "") : "", apiKey: p.apiKey, defaultModel: p.model,
      models: [...new Set([p.model, ...Object.values(config.routes).filter((r) => r.provider === p.id).map((r) => r.model)].filter(Boolean))] }));
    return { version: 1, revision: 0, enabled: config.enabled, providers, routes: structuredClone(config.routes), diagnostics: {} };
  }
  public(profile) {
    return { version: 1, revision: profile.revision, enabled: profile.enabled, source: profile.revision ? "workspace" : "env", updatedAt: profile.updatedAt || null,
      providers: profile.providers.map((p) => ({ id: p.id, name: p.name, baseUrl: p.baseUrl, defaultModel: p.defaultModel, models: p.models,
        hasApiKey: Boolean(p.apiKey), configured: Boolean(p.baseUrl && p.apiKey && p.defaultModel), diagnostics: profile.diagnostics?.[p.id] || {} })),
      routes: profile.routes, roles: MODEL_ROLES, automaticFallback: Object.values(profile.routes).some(r => Boolean(r.fallback)) };
  }
  write(profile, expectedRevision) {
    checkProfile(profile);
    const { store, raw } = this.raw();
    if (!Number.isSafeInteger(expectedRevision) || expectedRevision !== (raw?.revision || 0)) throw new ModelSettingsError("MODEL_CONFIG_CONFLICT");
    store.write({ version: 1, revision: expectedRevision + 1, updatedAt: profile.updatedAt, enabled: profile.enabled,
      providers: profile.providers.map(({ apiKey, ...p }) => ({ ...p, encryptedApiKey: this.seal(apiKey, p.id) })), routes: profile.routes, diagnostics: profile.diagnostics || {} });
  }
  diagnostic(profile, providerId, kind, result) {
    const { store, raw } = this.raw();
    // Diagnostics require a saved configuration, never silently import .env secrets on a network action.
    if (!raw || raw.revision !== profile.revision) throw new ModelSettingsError("MODEL_CONFIG_CONFLICT");
    store.write({ ...raw, diagnostics: { ...raw.diagnostics, [providerId]: { ...raw.diagnostics?.[providerId], [kind]: result } } });
  }
}
function managedLlmConfig({ values, filePath, keyFilePath }) {
  const settings = new ModelSettingsStore({ filePath, keyFilePath }).read();
  // Environment retains the hard budgets; a saved profile owns only providers, routes and enablement.
  const budgetKeys = ["LLM_UNLIMITED", "LLM_MAX_CALLS", "LLM_MAX_OUTPUT_TOKENS", "LLM_MAX_RESERVED_TOKENS", "LLM_MAX_INPUT_BYTES", "LLM_MAX_DAILY_CALLS", "LLM_MAX_DAILY_RESERVED_TOKENS", "LLM_TIMEOUT_MS"];
  const config = loadLlmConfig(settings ? Object.fromEntries(Object.entries(values).filter(([k]) => budgetKeys.includes(k))) : values);
  if (!settings) return Object.freeze({ ...config, source: "env", revision: 0 });
  const providers = Object.create(null);
  for (const p of settings.providers) {
    const provider = { id: p.id, name: p.name, endpoint: p.baseUrl ? `${p.baseUrl}/chat/completions` : null, model: p.defaultModel, managed: true };
    Object.defineProperty(provider, "apiKey", { value: p.apiKey, enumerable: false }); providers[p.id] = Object.freeze(provider);
  }
  return Object.freeze({ ...config, enabled: settings.enabled, providers: Object.freeze(providers),
    routes: Object.freeze(Object.fromEntries(Object.entries(settings.routes).map(([k, r]) => [k, Object.freeze({ ...r })]))), source: "workspace", revision: settings.revision });
}
export { MODEL_ROLES, ModelSettingsStore, ModelSettingsError, normalizeBaseUrl, checkProfile, providerStamp, routeFingerprint, managedLlmConfig };
