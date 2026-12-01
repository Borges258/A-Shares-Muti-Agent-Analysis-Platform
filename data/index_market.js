import { CollectionError, createBoundedFetch } from "./bounded_fetch.js";
import { normalizeSinaMarketTimestamp } from "./sina_market_adapter.js";

const INDEX_CATALOG = Object.freeze([
  { symbol: "sh000001", name: "上证指数" }, { symbol: "sz399001", name: "深证成指" }, { symbol: "sz399006", name: "创业板指" }
]);
class IndexMarketCollector {
  constructor({ config, clock = () => new Date(), fetchImpl = globalThis.fetch }) {
    this.clock = clock;
    this.transport = createBoundedFetch({ config: { ...config, maxRequests: 1 }, fetchImpl, hosts: new Set(["hq.sinajs.cn"]) });
  }
  async collect() {
    const response = await this.transport.fetch(`https://hq.sinajs.cn/list=${INDEX_CATALOG.map((i) => i.symbol).join(",")}`, { headers: { Referer: "https://finance.sina.com.cn/" } });
    const text = new TextDecoder("gb18030").decode(await response.arrayBuffer());
    return INDEX_CATALOG.map(({ symbol, name }) => {
      const fields = text.match(new RegExp(`var hq_str_${symbol}="([^"\\r\\n]*)";`, "u"))?.[1].split(",");
      if (!fields) return { symbol, name, row: null, error: "INDEX_UNAVAILABLE" };
      const n = (i) => fields[i]?.trim() ? Number(fields[i]) : NaN;
      try {
        const stamp = normalizeSinaMarketTimestamp(fields[30], fields[31]);
        if (![n(2), n(3)].every((v) => Number.isFinite(v) && v > 0) || Date.parse(stamp) > this.clock().valueOf()) throw new CollectionError("INDEX_INVALID");
        return { symbol, name, row: { symbol, name, lastPrice: n(3), previousClose: n(2), changeAmount: n(3) - n(2), changePercent: (n(3) / n(2) - 1) * 100,
          marketTimestamp: stamp, sourceId: "sina-index" }, error: null };
      } catch { return { symbol, name, row: null, error: "INDEX_UNAVAILABLE" }; }
    });
  }
}
export { INDEX_CATALOG, IndexMarketCollector };
