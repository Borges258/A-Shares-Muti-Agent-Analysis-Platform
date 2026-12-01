import { IndexMarketCollector, INDEX_CATALOG } from "../data/index_market.js";
import { JsonFileStore } from "../storage/json_file_store.js";
import { QuoteError, marketSession } from "./quote_service.js";

class IndexService {
  constructor({ configFactory, clock = () => new Date(), collectorFactory = (opts) => new IndexMarketCollector(opts) }) {
    Object.assign(this, { configFactory, clock, collectorFactory });
    this.store = new JsonFileStore(configFactory().indexCacheFile, { defaultValue: { version: 1, items: [] } });
    const saved = this.store.read();
    if (saved?.version !== 1 || !Array.isArray(saved.items) || saved.items.some((p) => !INDEX_CATALOG.some((i) => i.symbol === p.symbol)
      || !Number.isFinite(p.row?.lastPrice) || !Number.isFinite(p.row?.changePercent) || !Number.isFinite(Date.parse(p.row?.marketTimestamp)))) throw new Error("Invalid index cache");
    this.items = new Map(saved.items.map((p) => [p.symbol, { ...p, restored: true }]));
    this.next = 0; this.failures = 0;
  }
  snapshot() {
    const now = this.clock();
    return { items: INDEX_CATALOG.map((i) => {
      const p = this.items.get(i.symbol);
      return { ...i, row: p?.row || null, receivedAt: p?.receivedAt || null, error: p?.error || null,
        stale: !p?.row || p.restored || Boolean(p.error) || now - new Date(p.row.marketTimestamp) > this.configFactory().quotes.staleMs };
    }), marketSession: marketSession(now), persistenceError: Boolean(this.persistenceError), sourceMode: "polling-snapshot", tradeAuthorization: false };
  }
  async refresh() {
    if (!this.configFactory().quotes.networkEnabled) throw new QuoteError("QUOTE_DISABLED");
    if (this.flight) return this.flight;
    if (this.clock().valueOf() < this.next) return this.snapshot();
    this.next = this.clock().valueOf() + 15000;
    this.flight = (async () => {
      try {
        const config = this.configFactory();
        const result = await this.collectorFactory({ config: { ...config.collection, networkEnabled: true, timeoutMs: Math.min(5000, config.collection.timeoutMs) }, clock: this.clock }).collect();
        let failed = false;
        for (const item of result) {
          const previous = this.items.get(item.symbol);
          if (!item.row || previous?.row && Date.parse(item.row.marketTimestamp) < Date.parse(previous.row.marketTimestamp)) {
            failed = true; this.items.set(item.symbol, { ...previous, error: "INDEX_UNAVAILABLE" });
          } else this.items.set(item.symbol, { ...item, receivedAt: this.clock().toISOString(), restored: false });
        }
        this.failures = failed ? this.failures + 1 : 0;
        try { this.store.write({ version: 1, items: [...this.items.values()].filter((p) => p.row) }); this.persistenceError = false; }
        catch { this.persistenceError = true; }
      } catch {
        this.failures++;
        for (const i of INDEX_CATALOG) this.items.set(i.symbol, { ...this.items.get(i.symbol), error: "INDEX_UNAVAILABLE" });
      }
      if (this.failures) this.next = this.clock().valueOf() + Math.min(120000, 15000 * 2 ** Math.min(this.failures, 3));
      return this.snapshot();
    })();
    try { return await this.flight; } finally { this.flight = null; }
  }
}
export { IndexService };
