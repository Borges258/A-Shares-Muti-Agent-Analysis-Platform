import { MarketDataAdapter } from "./market_data_adapter.js";
import { RealSourceError, fetchJson, fetchText } from "./real_sources.js";

const SINA_MARKET_LIST_URL = "https://vip.stock.finance.sina.com.cn/quotes_service/api/json_v2.php/Market_Center.getHQNodeData";
const SINA_MARKET_COUNT_URL = "https://vip.stock.finance.sina.com.cn/quotes_service/api/json_v2.php/Market_Center.getHQNodeStockCount";
const SINA_BATCH_QUOTE_URL = "https://hq.sinajs.cn/list=";

function normalizeNumber(value) {
  if (value === null || value === undefined || value === "") return null;
  const normalized = Number(value);
  return Number.isFinite(normalized) ? normalized : null;
}

function normalizeSinaMarketTimestamp(date, time) {
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(date ?? "") || !/^\d{2}:\d{2}:\d{2}$/u.test(time ?? "")) {
    throw new RealSourceError("Sina market quote has no complete trading date and time", { sourceId: "sina-market" });
  }
  const timestamp = new Date(`${date}T${time}+08:00`);
  if (Number.isNaN(timestamp.valueOf())) throw new RealSourceError("Sina market quote has an invalid trading timestamp", { sourceId: "sina-market" });
  return timestamp.toISOString();
}

function parseSinaQuoteTimestamps(body) {
  if (typeof body !== "string") throw new RealSourceError("Sina batch quote response must be text", { sourceId: "sina-market" });
  const timestamps = new Map();
  const pattern = /var hq_str_([a-z]{2}\d{6})="[^"\r\n]*?,(\d{4}-\d{2}-\d{2}),(\d{2}:\d{2}:\d{2}),[^"\r\n]*";/gu;
  for (const match of body.matchAll(pattern)) timestamps.set(match[1], normalizeSinaMarketTimestamp(match[2], match[3]));
  return timestamps;
}

function marketForPrefix(prefixedSymbol) {
  if (prefixedSymbol.startsWith("sh")) return "SH";
  if (prefixedSymbol.startsWith("sz")) return "SZ";
  if (prefixedSymbol.startsWith("bj")) return "BJ";
  throw new RealSourceError(`Unsupported Sina market symbol: ${prefixedSymbol}`, { sourceId: "sina-market" });
}

function chunks(values, size) {
  const result = [];
  for (let index = 0; index < values.length; index += size) result.push(values.slice(index, index + size));
  return result;
}

class SinaAshareMarketAdapter extends MarketDataAdapter {
  constructor({ timeoutMs = 15000, pageSize = 100, maxPages = 100, pageConcurrency = 4, quoteBatchSize = 500, quoteConcurrency = 2, listUrl = SINA_MARKET_LIST_URL, countUrl = SINA_MARKET_COUNT_URL, quoteUrl = SINA_BATCH_QUOTE_URL, clock = () => new Date(), fetchImpl = globalThis.fetch } = {}) {
    super({ sourceId: "sina-market", sourceType: "PUBLIC_MARKET_DATA" });
    if (![pageSize, maxPages, pageConcurrency, quoteBatchSize, quoteConcurrency].every((value) => Number.isSafeInteger(value) && value > 0)) {
      throw new RealSourceError("Sina market pagination and concurrency limits must be positive integers", { sourceId: this.sourceId });
    }
    if (pageSize > 100) throw new RealSourceError("Sina market pageSize cannot exceed the verified upstream limit of 100", { sourceId: this.sourceId });
    this.timeoutMs = timeoutMs;
    this.pageSize = pageSize;
    this.maxPages = maxPages;
    this.pageConcurrency = pageConcurrency;
    this.quoteBatchSize = quoteBatchSize;
    this.quoteConcurrency = quoteConcurrency;
    this.listUrl = listUrl;
    this.countUrl = countUrl;
    this.quoteUrl = quoteUrl;
    this.clock = clock;
    this.fetchImpl = fetchImpl;
  }

  async fetchUniverse() {
    const headers = { Referer: "https://finance.sina.com.cn/" };
    const rawCount = await fetchJson(`${this.countUrl}?node=hs_a`, { sourceId: this.sourceId, timeoutMs: this.timeoutMs, headers, fetchImpl: this.fetchImpl });
    const expectedCount = Number(rawCount);
    if (!Number.isSafeInteger(expectedCount) || expectedCount <= 0) throw new RealSourceError("Sina market count is invalid", { sourceId: this.sourceId });
    const pageCount = Math.ceil(expectedCount / this.pageSize);
    if (pageCount > this.maxPages) throw new RealSourceError(`Sina market requires ${pageCount} pages, above the configured limit ${this.maxPages}`, { sourceId: this.sourceId });
    const pages = [];
    for (let firstPage = 1; firstPage <= pageCount; firstPage += this.pageConcurrency) {
      const pageNumbers = Array.from({ length: Math.min(this.pageConcurrency, pageCount - firstPage + 1) }, (_, index) => firstPage + index);
      const batch = await Promise.all(pageNumbers.map(async (page) => {
        const params = new URLSearchParams({ page: String(page), num: String(this.pageSize), sort: "symbol", asc: "1", node: "hs_a", symbol: "" });
        const rows = await fetchJson(`${this.listUrl}?${params}`, { sourceId: this.sourceId, timeoutMs: this.timeoutMs, headers, fetchImpl: this.fetchImpl });
        if (!Array.isArray(rows)) throw new RealSourceError(`Sina market page ${page} is not an array`, { sourceId: this.sourceId });
        return rows;
      }));
      pages.push(...batch);
    }
    const rawRows = pages.flat();
    const uniqueRows = [...new Map(rawRows.map((row) => [String(row.symbol ?? "").toLowerCase(), row])).values()];
    if (uniqueRows.length !== expectedCount) {
      throw new RealSourceError(`Sina market universe count mismatch: expected ${expectedCount}, received ${uniqueRows.length}`, { sourceId: this.sourceId });
    }
    const prefixedSymbols = uniqueRows.map((row) => String(row.symbol ?? "").toLowerCase());
    if (prefixedSymbols.some((symbol) => !/^(sh|sz|bj)\d{6}$/u.test(symbol))) throw new RealSourceError("Sina market universe contains an invalid symbol", { sourceId: this.sourceId });
    const timestamps = new Map();
    const quoteBatches = chunks(prefixedSymbols, this.quoteBatchSize);
    for (let firstBatch = 0; firstBatch < quoteBatches.length; firstBatch += this.quoteConcurrency) {
      const current = quoteBatches.slice(firstBatch, firstBatch + this.quoteConcurrency);
      const timestampMaps = await Promise.all(current.map(async (symbols) => {
        const body = await fetchText(`${this.quoteUrl}${symbols.join(",")}`, { sourceId: this.sourceId, timeoutMs: this.timeoutMs, headers, fetchImpl: this.fetchImpl });
        return parseSinaQuoteTimestamps(body);
      }));
      for (const timestampMap of timestampMaps) for (const [symbol, timestamp] of timestampMap) timestamps.set(symbol, timestamp);
    }
    if (timestamps.size !== uniqueRows.length) {
      throw new RealSourceError(`Sina market timestamp coverage mismatch: expected ${uniqueRows.length}, received ${timestamps.size}`, { sourceId: this.sourceId });
    }
    return uniqueRows.map((row) => {
      const prefixedSymbol = String(row.symbol).toLowerCase();
      return {
        symbol: String(row.code ?? prefixedSymbol.slice(2)).padStart(6, "0"),
        name: row.name ?? null,
        market: marketForPrefix(prefixedSymbol),
        lastPrice: normalizeNumber(row.trade),
        changePercent: normalizeNumber(row.changepercent),
        changeAmount: normalizeNumber(row.pricechange),
        volume: normalizeNumber(row.volume),
        turnover: normalizeNumber(row.amount),
        high: normalizeNumber(row.high),
        low: normalizeNumber(row.low),
        open: normalizeNumber(row.open),
        previousClose: normalizeNumber(row.settlement),
        totalMarketValue: normalizeNumber(row.mktcap),
        circulatingMarketValue: normalizeNumber(row.nmc),
        pe: normalizeNumber(row.per),
        pb: normalizeNumber(row.pb),
        marketTimestamp: timestamps.get(prefixedSymbol),
        industry: "UNKNOWN",
        sourceId: this.sourceId
      };
    });
  }

  async fetchSnapshot({ now = this.clock() } = {}) {
    const rows = await this.fetchUniverse();
    const timestamps = rows.map((row) => new Date(row.marketTimestamp).valueOf());
    const dataHealthy = rows.length > 0 && timestamps.every(Number.isFinite);
    const asOf = dataHealthy ? new Date(Math.max(...timestamps)).toISOString() : null;
    return { asOf, collectedAt: now.toISOString(), dataHealthy, sourceId: this.sourceId, rows };
  }
}

export { SINA_BATCH_QUOTE_URL, SINA_MARKET_COUNT_URL, SINA_MARKET_LIST_URL, SinaAshareMarketAdapter, normalizeNumber, normalizeSinaMarketTimestamp, parseSinaQuoteTimestamps };
