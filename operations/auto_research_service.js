import { JsonFileStore } from "../storage/json_file_store.js";
import { CollectionCache } from "../data/collection_cache.js";
import { createCollectionService } from "./collection_service.js";

// Autonomous paper preparation shares persistent source timestamps with manual collection.
// Cache TTLs avoid re-fetching slow financial reports or paid search at every price tick.
export class AutoResearchService {
  constructor({ runtimeFactory, collectionFactory = createCollectionService, clock = () => new Date() }) { Object.assign(this, { runtimeFactory, collectionFactory, clock }); }
  async prepare(symbol, settings, stage = () => {}, signal) {
    const rt = this.runtimeFactory(), c = rt.config;
    const cache = new CollectionCache({ store: new JsonFileStore(c.collectionCacheFile, { defaultValue: { version: 1, documents: [], sources: {} } }), clock: this.clock });
    const view = cache.view(symbol), now = this.clock().valueOf();
    const cancelled = () => { if (signal?.aborted) throw Object.assign(new Error("Preparation cancelled"), { code: "COLLECTION_CANCELLED" }); };
    const fresh = (scope, ttl) => view.sources.some(s => s.scope === scope && ["UPDATED", "EMPTY"].includes(s.status)
      && Number.isFinite(Date.parse(s.lastAttemptAt)) && now >= Date.parse(s.lastAttemptAt) && now - Date.parse(s.lastAttemptAt) < ttl);
    const recentFailure = (scope) => view.sources.some(s => s.scope === scope && s.status === "FAILED" && now >= Date.parse(s.lastAttemptAt)
      && now - Date.parse(s.lastAttemptAt) < Math.max(c.collection.cooldownMs, Math.min(settings.intervalMin, 15) * 60000));
    const scopes = settings.refreshMaterials ? ["news", "financials", "disclosures"].filter(scope => {
      const ttl = scope === "news" ? Math.min(c.business.newsIntervalMs, settings.intervalMin * 60000) : c.business.financialIntervalMs;
      const hasMaterial = view.items.some(d => d.scope === scope && Number.isFinite(Date.parse(d.publishedAt)) && now - Date.parse(d.publishedAt) <= c.business.documentMaxAgeMs);
      return !recentFailure(scope) && (!fresh(scope, ttl) || !hasMaterial && !fresh(scope, Math.min(ttl, settings.intervalMin * 60000)));
    }) : [];
    const useSearch = settings.useSearch && !fresh("search", c.business.newsIntervalMs) && !recentFailure("search");
    cancelled();
    if (!scopes.length && !useSearch) {
      stage("公司资料仍在更新周期内，复用已保存材料；稍后重新核对行情");
      return { status: "REUSED", scopes: [], useSearch: false, documentCount: view.items.length };
    }
    const service = this.collectionFactory({ runtime: rt, clock: this.clock });
    const result = await service.run({ kind: "refresh", symbol, scopes: scopes.length ? scopes : ["news"], useSearch, useLlm: false }, value => { cancelled(); stage(value); });
    cancelled();
    return { status: result.status, scopes, useSearch, documentCount: result.documentCount,
      sources: (result.sources || []).map(s => ({ scope: s.scope, sourceId: s.sourceId, status: s.status })) };
  }
}
