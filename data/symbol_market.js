import { CollectionError, createBoundedFetch } from "./bounded_fetch.js";
import { normalizeSinaMarketTimestamp } from "./sina_market_adapter.js";

const marketFor = (symbol) => symbol.startsWith("6") ? "SH" : /^[03]/u.test(symbol) ? "SZ" : "BJ";
function validateBars(input, now = new Date()) {
  if (!Array.isArray(input)) throw new CollectionError("COLLECTION_INVALID_BARS");
  let previous = -Infinity;
  return input.map((bar) => {
    const stamp = new Date(bar.timestamp).valueOf();
    if (!Number.isFinite(stamp) || stamp <= previous || stamp > now.valueOf() || ![bar.open, bar.close, bar.high, bar.low, bar.volume].every(Number.isFinite)
      || bar.low <= 0 || bar.high < Math.max(bar.open, bar.close) || bar.low > Math.min(bar.open, bar.close) || bar.volume < 0
      || bar.turnover !== undefined && (!Number.isFinite(bar.turnover) || bar.turnover < 0)) throw new CollectionError("COLLECTION_INVALID_BARS");
    previous = stamp; return { ...bar };
  });
}
class SymbolMarketCollector {
  constructor({ config, clock = () => new Date(), fetchImpl = globalThis.fetch }) {
    Object.assign(this, { config, clock });
    this.transport = createBoundedFetch({ config: { ...config, maxRequests: Math.min(config.maxRequests, 2) }, fetchImpl, hosts: new Set(["hq.sinajs.cn", "push2his.eastmoney.com"]) });
  }
  async collectQuote(symbol) {
    if (typeof symbol !== "string" || !/^(?:6\d{5}|[03]\d{5}|[48]\d{5}|92\d{4})$/u.test(symbol)) throw new CollectionError("COLLECTION_INVALID_SYMBOL");
    const market = marketFor(symbol), prefix = market.toLowerCase();
    const quote = await this.transport.fetch(`https://hq.sinajs.cn/list=${prefix}${symbol}`, { headers: { Referer: "https://finance.sina.com.cn/" } });
    const text = new TextDecoder("gb18030").decode(await quote.arrayBuffer());
    const match = text.match(new RegExp(`var hq_str_${prefix}${symbol}="([^"\\r\\n]*)";`, "u"));
    if (!match) throw new CollectionError("COLLECTION_INVALID_QUOTE");
    const fields = match[1].split(",");
    const numeric = (i) => fields[i]?.trim() ? Number(fields[i]) : NaN;
    const lastPrice = numeric(3), previousClose = numeric(2), stamp = normalizeSinaMarketTimestamp(fields[30], fields[31]);
    if (!fields[0] || ![lastPrice, previousClose, numeric(1), numeric(4), numeric(5), numeric(8), numeric(9)].every(Number.isFinite)
      || Math.min(lastPrice, previousClose, numeric(1), numeric(5)) <= 0 || numeric(4) < Math.max(lastPrice, numeric(1)) || numeric(5) > Math.min(lastPrice, numeric(1))
      || numeric(8) < 0 || numeric(9) < 0 || new Date(stamp) > this.clock()) throw new CollectionError("COLLECTION_INVALID_QUOTE");
    const row = { symbol, market, name: fields[0], lastPrice, previousClose, open: numeric(1), high: numeric(4), low: numeric(5), volume: numeric(8), turnover: numeric(9),
      changeAmount: lastPrice - previousClose, changePercent: (lastPrice / previousClose - 1) * 100, marketTimestamp: stamp, collectedAt: this.clock().toISOString(), sourceId: "sina-symbol" };
    return row;
  }
  async collectBars(symbol, { minute = false } = {}) {
    if (typeof symbol !== "string" || !/^(?:6\d{5}|[03]\d{5}|[48]\d{5}|92\d{4})$/u.test(symbol)) throw new CollectionError("COLLECTION_INVALID_SYMBOL");
    const market = marketFor(symbol), limit = minute ? 240 : 120;
    const params = new URLSearchParams({ secid: `${market === "SH" ? "1" : "0"}.${symbol}`, klt: minute ? "1" : "101", fqt: "0", lmt: String(limit), end: "20500101", fields1: "f1,f2,f3,f4,f5,f6", fields2: "f51,f52,f53,f54,f55,f56,f57" });
    const response = await this.transport.fetch(`https://push2his.eastmoney.com/api/qt/stock/kline/get?${params}`);
    const payload = await response.json();
    if (String(payload?.data?.code) !== symbol || !Array.isArray(payload?.data?.klines) || payload.data.klines.length > limit) throw new CollectionError("COLLECTION_INVALID_BARS");
    const bars = validateBars(payload.data.klines.map((line) => {
      if (typeof line !== "string") throw new CollectionError("COLLECTION_INVALID_BARS");
      const [date, open, close, high, low, volume, amount] = line.split(",");
      if (!(minute ? /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/u : /^\d{4}-\d{2}-\d{2}$/u).test(date)) throw new CollectionError("COLLECTION_INVALID_BARS");
      return { timestamp: minute ? `${date.replace(" ", "T")}:00+08:00` : `${date}T15:00:00+08:00`, open: Number(open), close: Number(close), high: Number(high), low: Number(low),
        volume: Number(volume) * 100, turnover: Number(amount), adjustment: "none", sourceId: minute ? "eastmoney-minute" : "eastmoney-daily", provisional: minute };
    }).filter((b) => new Date(b.timestamp) <= this.clock()), this.clock());
    if (!bars.length) throw new CollectionError("COLLECTION_INVALID_BARS");
    return bars;
  }
  async collect(symbol) {
    const row = await this.collectQuote(symbol);
    let bars = null, barsError = null;
    try {
      bars = await this.collectBars(symbol);
    } catch { bars = null; barsError = "COLLECTION_BARS_UNAVAILABLE"; }
    return { row, bars, barsError };
  }
}
export { SymbolMarketCollector, validateBars };
