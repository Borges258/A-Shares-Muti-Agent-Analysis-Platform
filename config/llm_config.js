class LlmConfigError extends Error {
  constructor(message) { super(message); this.name = "LlmConfigError"; }
}

// Loading local configuration never probes a provider.
function loadLlmConfig(values = {}) {
  const get = (...keys) => keys.map((key) => values[key]).find((value) => value !== undefined && value !== "") ?? "";
  const integer = (key, fallback) => {
    const value = Number(get(key) || fallback);
    if (!Number.isSafeInteger(value) || value <= 0) throw new LlmConfigError(`${key} must be a positive integer`);
    return value;
  };
  const enabled = get("LLM_ENABLED") || "false";
  const unlimited = get("LLM_UNLIMITED") || "false";
  if (!["true", "false"].includes(unlimited)) throw new LlmConfigError("LLM_UNLIMITED must be true or false");
  if (!["true", "false"].includes(enabled)) throw new LlmConfigError("LLM_ENABLED must be true or false");
  const ids = (get("LLM_PROVIDERS") || "default").split(",").map((id) => id.trim());
  if (ids.some((id) => !/^[a-z][a-z0-9_]*$/u.test(id)) || new Set(ids).size !== ids.length) throw new LlmConfigError("LLM_PROVIDERS must contain unique lowercase provider identifiers");
  const providers = Object.create(null);
  for (const id of ids) {
    const prefix = `LLM_${id.toUpperCase()}_`;
    const baseUrl = id === "default" ? get(`${prefix}BASE_URL`, "LLM_BASE_URL", "BASE_URL", "BASEURL", "base_url", "baseurl") : get(`${prefix}BASE_URL`);
    const apiKey = id === "default" ? get(`${prefix}API_KEY`, "LLM_API_KEY", "API_KEY", "APIKEY", "apikey", "apiky") : get(`${prefix}API_KEY`);
    const model = id === "default" ? get(`${prefix}MODEL`, "LLM_MODEL", "MODEL", "model") : get(`${prefix}MODEL`);
    let endpoint = null;
    if (baseUrl) {
      let url;
      try { url = new URL(baseUrl); } catch { throw new LlmConfigError(`Invalid base URL for provider ${id}`); }
      if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw new LlmConfigError(`Invalid base URL for provider ${id}`);
      endpoint = `${url.href.replace(/\/+$/u, "").replace(/\/chat\/completions$/u, "")}/chat/completions`;
    }
    const provider = { id, endpoint, model };
    // Available to the transport, excluded from JSON, spread and ordinary logs.
    Object.defineProperty(provider, "apiKey", { value: apiKey, enumerable: false });
    providers[id] = Object.freeze(provider);
  }
  const defaultProvider = get("LLM_DEFAULT_PROVIDER") || ids[0];
  const routes = Object.create(null);
  for (const task of ["market", "fundamental", "disclosure", "news", "fact", "quant", "strategy", "synthesis"]) {
    const provider = get(`LLM_ROUTE_${task.toUpperCase()}_PROVIDER`) || defaultProvider;
    if (!providers[provider]) throw new LlmConfigError(`Unknown provider for ${task}`);
    routes[task] = Object.freeze({ provider, model: get(`LLM_ROUTE_${task.toUpperCase()}_MODEL`) || providers[provider].model });
  }
  if (enabled === "true") {
    for (const route of Object.values(routes)) {
      const provider = providers[route.provider];
      if (!provider.endpoint || !provider.apiKey || !route.model) throw new LlmConfigError(`Incomplete LLM configuration for provider ${route.provider}`);
    }
  }
  return Object.freeze({ enabled: enabled === "true", unlimited: unlimited === "true", providers: Object.freeze(providers), routes: Object.freeze(routes),
    maxCalls: integer("LLM_MAX_CALLS", 3), maxOutputTokens: integer("LLM_MAX_OUTPUT_TOKENS", 512),
    maxReservedTokens: integer("LLM_MAX_RESERVED_TOKENS", 24000), maxInputBytes: integer("LLM_MAX_INPUT_BYTES", 12000),
    maxDailyCalls: integer("LLM_MAX_DAILY_CALLS", 3), maxDailyReservedTokens: integer("LLM_MAX_DAILY_RESERVED_TOKENS", 24000),
    timeoutMs: integer("LLM_TIMEOUT_MS", 20000) });
}

export { loadLlmConfig, LlmConfigError };
