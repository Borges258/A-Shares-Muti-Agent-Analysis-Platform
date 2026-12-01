import { createHash } from "node:crypto";
import { providerFetch, providerErrorCode } from "./provider_transport.js";

class ModelRouterError extends Error {
  constructor(code) { super(code); this.name = "ModelRouterError"; this.code = code; }
}

class ModelRouter {
  #config;
  #fetch;
  #cache = new Map();
  #calls = 0;
  #reservedTokens = 0;
  #budget;
  #active = 0;

  constructor({ config, fetchImpl = globalThis.fetch, budget = null } = {}) {
    this.#config = config;
    this.#fetch = fetchImpl;
    this.#budget = budget;
  }

  status() {
    const config = this.#config;
    return { enabled: config.enabled, routes: config.routes, calls: this.#calls, maxCalls: config.unlimited ? null : config.maxCalls,
      reservedTokens: this.#reservedTokens, maxReservedTokens: config.unlimited ? null : config.maxReservedTokens,
      unlimited: Boolean(config.unlimited), dailyBudgetEnforced: this.#budget !== null && !config.unlimited,
      maxDailyCalls: config.unlimited ? null : config.maxDailyCalls, maxDailyReservedTokens: config.unlimited ? null : config.maxDailyReservedTokens };
  }

  async complete({ task, messages, maxOutputTokens = this.#config.maxOutputTokens } = {}) {
    const config = this.#config;
    if (!config.enabled) throw new ModelRouterError("LLM_DISABLED");
    const route = Object.hasOwn(config.routes, task ?? "") ? config.routes[task] : null;
    if (!route) throw new ModelRouterError("LLM_UNKNOWN_TASK");
    if (!Array.isArray(messages) || messages.length === 0 || messages.some((message) => !message || !["system", "user", "assistant"].includes(message.role) || typeof message.content !== "string")) throw new ModelRouterError("LLM_INVALID_MESSAGES");
    if (!Number.isSafeInteger(maxOutputTokens) || maxOutputTokens <= 0 || maxOutputTokens > config.maxOutputTokens) throw new ModelRouterError("LLM_OUTPUT_LIMIT");
    const cleanMessages = messages.map(({ role, content }) => ({ role, content }));
    const inputBytes = Buffer.byteLength(JSON.stringify(cleanMessages), "utf8");
    if (inputBytes > config.maxInputBytes) throw new ModelRouterError("LLM_INPUT_LIMIT");
    const body = JSON.stringify({ model: route.model, messages: cleanMessages, max_tokens: maxOutputTokens, stream: false });
    const key = createHash("sha256").update(`${JSON.stringify(route)}:${body}`).digest("hex");
    if (this.#cache.has(key)) return this.#cache.get(key);
    if (this.#active >= 2) throw new ModelRouterError("LLM_BUSY");
    // Conservative local reservation, not a billing estimate; failures consume it too.
    const reservation = inputBytes + cleanMessages.length * 32 + maxOutputTokens;
    if (!config.unlimited && (this.#calls >= config.maxCalls || this.#reservedTokens + reservation > config.maxReservedTokens)) throw new ModelRouterError("LLM_BUDGET_EXCEEDED");
    try { this.#budget?.reserve(reservation); }
    catch (error) { throw new ModelRouterError(error.code?.startsWith("LLM_") ? error.code : "LLM_BUDGET_STORE_FAILED"); }
    this.#calls += 1;
    this.#reservedTokens += reservation;
    this.#active++;
    const pending = this.#withFallback(route, body, reservation).finally(() => { this.#active--; });
    this.#cache.set(key, pending);
    return pending;
  }

  async #withFallback(route, body, reservation) {
    try { return await this.#request(this.#config.providers[route.provider], route, body); }
    catch (error) {
      // One optional user-selected backup, never a loop or fallback for invalid output.
      if (!route.fallback || !/^(?:LLM_REQUEST_FAILED|LLM_DNS_FAILED|LLM_TIMEOUT|LLM_HTTP_429|LLM_HTTP_5\d\d)$/u.test(error.code || "")) throw error;
      const config = this.#config, fallback = route.fallback;
      if (!config.providers[fallback.provider]?.endpoint || !config.providers[fallback.provider]?.apiKey || !fallback.model) throw new ModelRouterError("LLM_FALLBACK_NOT_CONFIGURED");
      if (!config.unlimited && (this.#calls >= config.maxCalls || this.#reservedTokens + reservation > config.maxReservedTokens)) throw new ModelRouterError("LLM_BUDGET_EXCEEDED");
      try { this.#budget?.reserve(reservation); }
      catch (e) { throw new ModelRouterError(e.code?.startsWith("LLM_") ? e.code : "LLM_BUDGET_STORE_FAILED"); }
      this.#calls++; this.#reservedTokens += reservation;
      const result = await this.#request(config.providers[fallback.provider], fallback, JSON.stringify({ ...JSON.parse(body), model: fallback.model }));
      return Object.freeze({ ...result, usedFallback: true, primaryProvider: route.provider, primaryModel: route.model });
    }
  }

  async #request(provider, route, body) {
    const controller = new AbortController();
    let timer;
    const deadline = new Promise((_, reject) => {
      timer = setTimeout(() => { controller.abort(); reject(new ModelRouterError("LLM_TIMEOUT")); }, this.#config.timeoutMs);
    });
    try {
      return await Promise.race([deadline, (async () => {
        const fetcher = provider.managed && this.#fetch === globalThis.fetch ? providerFetch : this.#fetch;
        const response = await fetcher(provider.endpoint, { method: "POST", redirect: "error", signal: controller.signal,
          headers: { "content-type": "application/json", authorization: `Bearer ${provider.apiKey}` }, body });
        if (!response.ok) throw new ModelRouterError(`LLM_HTTP_${Number.isInteger(response.status) ? response.status : "ERROR"}`);
        let payload;
        try { payload = await response.json(); } catch { throw new ModelRouterError("LLM_INVALID_RESPONSE"); }
        const choice = payload?.choices?.[0];
        if (typeof choice?.message?.content !== "string" || !choice.message.content.trim() || ![undefined, null, "stop"].includes(choice.finish_reason)) throw new ModelRouterError("LLM_INVALID_RESPONSE");
        const usage = {};
        for (const field of ["prompt_tokens", "completion_tokens", "total_tokens"]) {
          if (Number.isSafeInteger(payload.usage?.[field]) && payload.usage[field] >= 0) usage[field] = payload.usage[field];
        }
        return Object.freeze({ provider: route.provider, model: route.model, content: choice.message.content,
          usage: Object.freeze(usage), tradeAuthorization: false });
      })()]);
    } catch (error) {
      if (error instanceof ModelRouterError) throw error;
      // Never surface provider response bodies, URLs, keys, or transport errors.
      throw new ModelRouterError(controller.signal.aborted ? "LLM_TIMEOUT" : providerErrorCode(error));
    } finally { clearTimeout(timer); }
  }
}

export { ModelRouter, ModelRouterError };
