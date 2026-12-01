import { randomUUID } from "node:crypto";
import { JsonFileStore } from "../storage/json_file_store.js";
import { CollectionError } from "../data/bounded_fetch.js";
import { SymbolMarketCollector } from "../data/symbol_market.js";
import { createCollectionService } from "./collection_service.js";
import { ForecastService } from "./forecast_service.js";
import { withWorkspaceLock } from "./workspace_lock.js";

class BusinessPipeline {
  constructor({ runtimeFactory, clock = () => new Date(), fetchImpl = globalThis.fetch, collectionFactory = createCollectionService, marketFactory = (options) => new SymbolMarketCollector(options), forecastFactory = (options) => new ForecastService(options), quoteProvider = () => null }) {
    Object.assign(this, { runtimeFactory, clock, fetchImpl, collectionFactory, marketFactory, forecastFactory, quoteProvider });
  }
  runs() {
    const saved = new JsonFileStore(this.runtimeFactory().config.businessRunsFile, { defaultValue: { version: 1, items: [] } }).read();
    if (saved?.version !== 1 || !Array.isArray(saved.items)) throw new CollectionError("COLLECTION_BUSINESS_STORE_INVALID");
    return saved.items;
  }
  validate(input) {
    if (typeof input.symbol !== "string" || !/^(?:6\d{5}|[03]\d{5}|[48]\d{5}|92\d{4})$/u.test(input.symbol) || ["useLlm", "useSearch", "refreshMarket"].some((k) => input[k] !== undefined && typeof input[k] !== "boolean")
      || input.scopes !== undefined && (!Array.isArray(input.scopes) || input.scopes.length > 3 || new Set(input.scopes).size !== input.scopes.length || input.scopes.some((s) => !["news", "financials", "disclosures"].includes(s)))) throw new CollectionError("COLLECTION_INVALID_INPUT");
    const config = this.runtimeFactory().config;
    if ((input.refreshMarket || input.scopes?.length || input.useSearch) && !config.collection.networkEnabled) throw new CollectionError("COLLECTION_NETWORK_DISABLED");
    if (input.useLlm && !config.llm.enabled) throw new CollectionError("LLM_DISABLED");
    if (input.useSearch && (!config.collection.search.configured || !config.collection.search.enabled)) throw new CollectionError("SEARCH_NOT_CONFIGURED");
  }
  async save(run) {
    const rt = this.runtimeFactory();
    await withWorkspaceLock(rt.config.storageDirectory, () => {
      const store = new JsonFileStore(rt.config.businessRunsFile, { defaultValue: { version: 1, items: [] } }), saved = store.read();
      if (saved?.version !== 1 || !Array.isArray(saved.items)) throw new CollectionError("COLLECTION_BUSINESS_STORE_INVALID");
      store.write({ version: 1, items: [structuredClone(run), ...saved.items.filter((r) => r.runId !== run.runId)].slice(0, 200) });
    });
  }
  async collectMarket(symbol) {
    const initial = this.runtimeFactory();
    const result = await this.marketFactory({ config: initial.config.collection, clock: this.clock, fetchImpl: this.fetchImpl }).collect(symbol);
    if (result.row?.symbol !== symbol) throw new CollectionError("COLLECTION_INVALID_QUOTE");
    await withWorkspaceLock(initial.config.storageDirectory, () => {
      const rt = this.runtimeFactory(), prior = rt.marketSnapshotStore.read();
      if (prior !== null && (!prior || !Array.isArray(prior.rows))) throw new CollectionError("COLLECTION_INVALID_SNAPSHOT");
      const previous = prior?.rows?.find((r) => r.symbol === symbol);
      if (previous?.marketTimestamp && new Date(previous.marketTimestamp) > new Date(result.row.marketTimestamp)) throw new CollectionError("COLLECTION_QUOTE_TIME_REGRESSION");
      const row = { ...previous, ...result.row };
      const rows = [...(prior?.rows || []).filter((r) => r.symbol !== symbol), row];
      const stamps = rows.map((r) => new Date(r.marketTimestamp || NaN).valueOf());
      // Minimum timestamp deliberately avoids labelling untouched universe rows as fresh.
      rt.marketSnapshotStore.write({ ...prior, rows, asOf: stamps.every(Number.isFinite) ? new Date(Math.min(...stamps)).toISOString() : null,
        collectedAt: this.clock().toISOString(), dataHealthy: false, scope: "targeted", sourceId: "mixed-targeted", realtime: false });
      if (result.bars) {
        const store = new JsonFileStore(rt.config.barsFile, { defaultValue: {} }), saved = store.read();
        if (!saved || typeof saved !== "object" || Array.isArray(saved)) throw new CollectionError("COLLECTION_INVALID_BARS");
        // Replace the bounded source window rather than mixing adjustment regimes.
        store.write({ ...saved, [symbol]: result.bars });
      }
      rt.audit.append({ eventType: "BUSINESS_MARKET_UPDATED", actorRole: "SYSTEM_OPERATOR", entityType: "SYMBOL", entityId: symbol, payload: { asOf: row.marketTimestamp, barsUpdated: Boolean(result.bars), tradeAuthorization: false } });
    });
    return { status: result.barsError ? "PARTIAL" : "COMPLETE", asOf: result.row.marketTimestamp, barsUpdated: Boolean(result.bars), errorCode: result.barsError };
  }
  async run(input, onStage = () => {}, signal) {
    this.validate(input);
    const run = { runId: randomUUID(), symbol: input.symbol, status: "RUNNING", startedAt: this.clock().toISOString(), stages: [], forecastId: null, tradeAuthorization: false };
    await this.save(run);
    const guardStage = (name) => { if (signal?.aborted) throw new CollectionError("COLLECTION_CANCELLED"); onStage(name); };
    const step = async (name, action) => {
      if (signal?.aborted) throw new CollectionError("COLLECTION_CANCELLED");
      guardStage(name); const item = { name, status: "RUNNING", startedAt: this.clock().toISOString() }; run.stages.push(item); await this.save(run);
      try { const value = await action(); item.status = value?.status === "PENDING" ? "BLOCKED" : ["PARTIAL", "FAILED", "BLOCKED"].includes(value?.status) ? value.status : "COMPLETE"; return value; }
      catch (e) { item.status = "FAILED"; item.errorCode = /^(?:COLLECTION|SEARCH|LLM)_[A-Z_0-9]+$/u.test(e.code || "") ? e.code : "COLLECTION_STEP_FAILED"; return null; }
      finally { item.completedAt = this.clock().toISOString(); await this.save(run); }
    };
    try {
      if (input.refreshMarket) await step("正在采集单股行情与日K", () => this.collectMarket(input.symbol));
      if (input.scopes?.length || input.useSearch) {
        await step("正在更新财报、公告与新闻缓存", async () => {
          const service = this.collectionFactory({ runtime: this.runtimeFactory(), clock: this.clock, fetchImpl: this.fetchImpl });
          if (input.scopes?.length) return service.run({ kind: "refresh", symbol: input.symbol, scopes: input.scopes, useSearch: input.useSearch || false, useLlm: false }, guardStage);
          return withWorkspaceLock(service.runtime.config.storageDirectory, () => service.searchOnce({ symbol: input.symbol, name: service.runtime.marketSnapshotStore.read()?.rows?.find((r) => r.symbol === input.symbol)?.name }, guardStage));
        });
      }
      const forecastService = this.forecastFactory({ runtimeFactory: this.runtimeFactory, clock: this.clock, fetchImpl: this.fetchImpl, quoteProvider: this.quoteProvider });
      const forecast = await step("正在汇总专家意见与预测假设", () => forecastService.generate({ symbol: input.symbol, useLlm: input.useLlm || false }, guardStage));
      run.forecastId = forecast?.forecastId || null; run.llmAttempted = forecast?.llmAttempted || false;
      await step("正在回看已到期预测与实际行情", () => forecastService.evaluate());
      run.status = !forecast || forecast.status === "FAILED" ? "FAILED" : run.stages.some((s) => ["FAILED", "PARTIAL", "BLOCKED"].includes(s.status)) ? "PARTIAL" : "COMPLETE";
      run.forecastStatus = forecast?.status || "FAILED";
    } catch (error) {
      if (error.code !== "COLLECTION_CANCELLED") throw error;
      run.status = "CANCELLED";
    } finally { run.completedAt = this.clock().toISOString(); await this.save(run); }
    return run;
  }
}
export { BusinessPipeline };
