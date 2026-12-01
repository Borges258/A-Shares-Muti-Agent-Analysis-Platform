import { CollectionError, createBoundedFetch, safePublicUrl } from "./bounded_fetch.js";

// This tool only searches Tavily. Result URLs are data and are never fetched by the tool.
class TavilySearch {
  constructor({ config, budgetStore, clock = () => new Date(), fetchImpl = globalThis.fetch }) {
    Object.assign(this, { config, budgetStore, clock, fetchImpl });
  }
  status() {
    const day = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit" }).format(this.clock());
    const saved = this.budgetStore.read();
    if (saved?.version !== 1 || !saved.days || typeof saved.days !== "object" || Array.isArray(saved.days)) throw new CollectionError("SEARCH_BUDGET_INVALID");
    const entry = saved.days[day];
    const calls = entry === undefined ? 0 : entry?.calls;
    if (entry !== undefined && (!entry || typeof entry !== "object" || Array.isArray(entry))) throw new CollectionError("SEARCH_BUDGET_INVALID");
    if (!Number.isSafeInteger(calls) || calls < 0) throw new CollectionError("SEARCH_BUDGET_INVALID");
    return { configured: this.config.search.configured, enabled: this.config.search.enabled, day, calls,
      unlimited: Boolean(this.config.search.unlimited), maxDailyCalls: this.config.search.unlimited ? null : this.config.search.maxDailyCalls };
  }
  async search({ query }) {
    if (!this.config.networkEnabled) throw new CollectionError("COLLECTION_NETWORK_DISABLED");
    if (!this.config.search.enabled || !this.config.search.apiKey) throw new CollectionError("SEARCH_NOT_CONFIGURED");
    if (typeof query !== "string" || query.length < 2 || query.length > 240) throw new CollectionError("SEARCH_INVALID_QUERY");
    // Caller holds the workspace lock; reserve before request, never refund failures.
    const status = this.status();
    if (!status.unlimited && status.calls >= status.maxDailyCalls) throw new CollectionError("SEARCH_DAILY_LIMIT");
    const saved = this.budgetStore.read();
    this.budgetStore.write({ version: 1, days: { ...saved.days, [status.day]: { calls: status.calls + 1 } } });
    const transport = createBoundedFetch({ config: { ...this.config, maxRequests: 1 }, fetchImpl: this.fetchImpl, hosts: new Set(["api.tavily.com"]) });
    const response = await transport.fetch("https://api.tavily.com/search", { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${this.config.search.apiKey}` },
      body: JSON.stringify({ query, search_depth: "basic", topic: "news", max_results: this.config.search.maxResults, include_answer: false, include_raw_content: false, include_images: false }) });
    let payload; try { payload = await response.json(); } catch { throw new CollectionError("SEARCH_INVALID_RESPONSE"); }
    if (!Array.isArray(payload.results)) throw new CollectionError("SEARCH_INVALID_RESPONSE");
    return payload.results.slice(0, this.config.search.maxResults).flatMap((r) => {
      const url = safePublicUrl(r.url); if (!url || typeof r.content !== "string" || !r.content.trim()) return [];
      const date = r.published_date ? new Date(r.published_date) : null;
      const publishedAt = date && Number.isFinite(date.valueOf()) && date <= this.clock() ? date.toISOString() : null;
      return [{ sourceId: "tavily", sourceType: "SEARCH_RESULT", canonicalUrl: url, title: String(r.title ?? "搜索线索").slice(0, 300), content: r.content.slice(0, 5000),
        publishedAt, collectedAt: this.clock().toISOString(), metadata: { discoveryOnly: true, publisher: new URL(url).hostname } }];
    });
  }
}
export { TavilySearch };
