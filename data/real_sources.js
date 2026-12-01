import { MarketDataAdapter, DataAdapterError } from "./market_data_adapter.js";

const EASTMONEY_QUOTE_URL = "https://push2.eastmoney.com/api/qt/clist/get";
const EASTMONEY_NOTICE_URL = "https://np-anotice-stock.eastmoney.com/api/security/ann";
const EASTMONEY_FINANCE_URL = "https://datacenter.eastmoney.com/securities/api/data/v1/get";
const EASTMONEY_NEWS_SEARCH_URL = "https://search-api-web.eastmoney.com/search/jsonp";
const SINA_FINANCE_NEWS_URL = "https://feed.mix.sina.com.cn/api/roll/get";
const EASTMONEY_A_SHARE_FILTER = "m:0+t:6,m:1+t:2,m:0+t:80,m:1+t:23,m:0+t:81+s:2048";

class RealSourceError extends DataAdapterError {
  constructor(message, { sourceId, status = null, cause = null } = {}) {
    super(message);
    this.name = "RealSourceError";
    this.sourceId = sourceId;
    this.status = status;
    this.cause = cause;
  }
}

async function fetchText(url, { sourceId, timeoutMs = 10000, headers = {}, method = "GET", body, attempts = 3, retryDelayMs = 150, fetchImpl = globalThis.fetch } = {}) {
  let lastError;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetchImpl(url, {
        signal: controller.signal,
        method,
        body,
        headers: { "User-Agent": "QuantificationAgent/0.1 (paper research)", Accept: "application/json,text/plain,application/rss+xml,text/xml", ...headers }
      });
      const responseBody = await response.text();
      if (!response.ok) throw new RealSourceError(`Source returned HTTP ${response.status}`, { sourceId, status: response.status });
      return responseBody;
    } catch (error) {
      lastError = error;
      const retryable = !(error instanceof RealSourceError) || error.status === 429 || (error.status !== null && error.status >= 500);
      if (!retryable || attempt === attempts) break;
      await new Promise((resolve) => setTimeout(resolve, retryDelayMs * attempt));
    } finally {
      clearTimeout(timeout);
    }
  }
  if (lastError instanceof RealSourceError) throw lastError;
  throw new RealSourceError(`Source request failed after ${attempts} attempts: ${lastError?.message ?? "unknown error"}`, { sourceId, cause: lastError });
}

async function fetchJson(url, options = {}) {
  const body = await fetchText(url, options);
  try {
    return JSON.parse(body);
  } catch (error) {
    throw new RealSourceError(`Source returned invalid JSON: ${error.message}`, { sourceId: options.sourceId, cause: error });
  }
}

function requireSymbol(symbol) {
  if (!/^\d{6}$/.test(symbol)) throw new RealSourceError("A-share symbol must be a six-digit code", { sourceId: "eastmoney" });
}

function eastmoneyExchangeSuffix(symbol) {
  requireSymbol(symbol);
  if (symbol.startsWith("6")) return "SH";
  if (/^(4|8|92)/u.test(symbol)) return "BJ";
  if (/^(0|3)/u.test(symbol)) return "SZ";
  throw new RealSourceError(`Unsupported A-share symbol prefix: ${symbol}`, { sourceId: "eastmoney" });
}

function normalizeEastmoneyDate(value) {
  if (typeof value !== "string") throw new RealSourceError("Eastmoney date is missing or invalid", { sourceId: "eastmoney" });
  const normalized = value.trim()
    .replace(/^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2}):(\d{3})$/u, "$1T$2.$3+08:00")
    .replace(/^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})$/u, "$1T$2+08:00");
  const withChinaTimezone = /^\d{4}-\d{2}-\d{2}$/u.test(normalized) ? `${normalized}T00:00:00+08:00` : normalized;
  const date = new Date(withChinaTimezone);
  if (Number.isNaN(date.valueOf())) throw new RealSourceError(`Invalid Eastmoney date: ${value}`, { sourceId: "eastmoney" });
  return date.toISOString();
}

function normalizeIndustry(value) {
  if (typeof value !== "string") return "UNKNOWN";
  const normalized = value.replace(/\s+/gu, " ").trim();
  if (normalized.length === 0 || /^(?:-|--|未知|其他)$/u.test(normalized)) return "UNKNOWN";
  return normalized.slice(0, 80);
}

class EastmoneyAshareAdapter extends MarketDataAdapter {
  constructor({ timeoutMs = 10000, pageSize = 100, maxPages = 100, quoteUrl = EASTMONEY_QUOTE_URL, noticeUrl = EASTMONEY_NOTICE_URL, financeUrl = EASTMONEY_FINANCE_URL, fetchImpl = globalThis.fetch, clock = () => new Date() } = {}) {
    super({ sourceId: "eastmoney", sourceType: "PUBLIC_MARKET_AND_DISCLOSURE" });
    this.timeoutMs = timeoutMs;
    this.pageSize = pageSize;
    this.maxPages = maxPages;
    this.quoteUrl = quoteUrl;
    this.noticeUrl = noticeUrl;
    this.financeUrl = financeUrl;
    this.fetchImpl = fetchImpl;
    this.clock = clock;
  }

  async fetchUniverse() {
    if (!Number.isInteger(this.pageSize) || this.pageSize <= 0 || !Number.isInteger(this.maxPages) || this.maxPages <= 0) throw new RealSourceError("pageSize and maxPages must be positive integers", { sourceId: this.sourceId });
    const rawRows = [];
    let total = Infinity;
    for (let page = 1; page <= this.maxPages && rawRows.length < total; page += 1) {
      const params = new URLSearchParams({
        pn: String(page), pz: String(this.pageSize), po: "1", np: "1", fltt: "2", invt: "2", fid: "f3",
        fs: EASTMONEY_A_SHARE_FILTER, fields: "f12,f14,f2,f3,f4,f5,f6,f15,f16,f17,f18,f20,f21,f22,f23,f100,f124"
      });
      const payload = await fetchJson(`${this.quoteUrl}?${params}`, { sourceId: this.sourceId, timeoutMs: this.timeoutMs, fetchImpl: this.fetchImpl });
      const rows = payload?.data?.diff;
      if (!Array.isArray(rows)) throw new RealSourceError("Eastmoney universe response has no data.diff array", { sourceId: this.sourceId });
      total = Number.isFinite(payload?.data?.total) ? payload.data.total : rawRows.length + rows.length;
      rawRows.push(...rows);
      if (rows.length === 0) break;
    }
    const uniqueRows = [...new Map(rawRows.map((row) => [String(row.f12), row])).values()];
    return uniqueRows.map((row) => ({
      symbol: String(row.f12).padStart(6, "0"),
      name: row.f14 ?? null,
      market: String(row.f12).startsWith("6") ? "SH" : /^(4|8|92)/u.test(String(row.f12)) ? "BJ" : "SZ",
      lastPrice: row.f2,
      changePercent: row.f3,
      changeAmount: row.f4,
      volume: row.f5,
      turnover: row.f6,
      high: row.f15,
      low: row.f16,
      open: row.f17,
      previousClose: row.f18,
      totalMarketValue: row.f20,
      circulatingMarketValue: row.f21,
      pe: row.f22,
      pb: row.f23,
      marketTimestamp: Number.isFinite(row.f124) ? new Date(row.f124 * 1000).toISOString() : null,
      industry: normalizeIndustry(row.f100),
      sourceId: this.sourceId
    }));
  }

  async fetchSnapshot({ now = null } = {}) {
    const rows = await this.fetchUniverse();
    const timestamps = rows.map((row) => row.marketTimestamp).filter(Boolean).map((value) => new Date(value).valueOf());
    const latestTimestamp = timestamps.length > 0 ? new Date(Math.max(...timestamps)).toISOString() : null;
    const collectedAt = now ?? this.clock();
    return { asOf: latestTimestamp, collectedAt: collectedAt.toISOString(), dataHealthy: rows.length > 0 && timestamps.length === rows.length, sourceId: this.sourceId, fieldLineage: { industry: "eastmoney_f100" }, rows };
  }

  async fetchAnnouncements(symbol, { pageSize = 50, pageIndex = 1 } = {}) {
    requireSymbol(symbol);
    const params = new URLSearchParams({ sr: "-1", page_size: String(pageSize), page_index: String(pageIndex), ann_type: "A", client_source: "web", stock_list: symbol });
    const payload = await fetchJson(`${this.noticeUrl}?${params}`, { sourceId: this.sourceId, timeoutMs: this.timeoutMs, fetchImpl: this.fetchImpl });
    const list = payload?.data?.list;
    if (!Array.isArray(list)) throw new RealSourceError("Eastmoney announcement response has no data.list array", { sourceId: this.sourceId });
    return list.map((item) => ({
      sourceId: this.sourceId,
      sourceType: "AGGREGATED_DISCLOSURE",
      symbol,
      announcementId: item.art_code,
      title: item.title_ch || item.title,
      publishedAt: normalizeEastmoneyDate(item.display_time || item.notice_date),
      collectedAt: new Date().toISOString(),
      canonicalUrl: `https://data.eastmoney.com/notices/detail/${symbol}/${item.art_code}.html`,
      content: item.title_ch || item.title,
      eventStatus: "NEW",
      raw: item
    }));
  }

  async fetchFinancialReports(symbol, { pageSize = 20, pageNumber = 1 } = {}) {
    requireSymbol(symbol);
    const secucode = `${symbol}.${eastmoneyExchangeSuffix(symbol)}`;
    const params = new URLSearchParams({
      reportName: "RPT_F10_FINANCE_MAINFINADATA",
      columns: "ALL",
      filter: `(SECUCODE=\"${secucode}\")`,
      pageNumber: String(pageNumber),
      pageSize: String(pageSize),
      sortTypes: "-1",
      sortColumns: "REPORT_DATE",
      source: "HSF10",
      client: "PC"
    });
    const payload = await fetchJson(`${this.financeUrl}?${params}`, { sourceId: this.sourceId, timeoutMs: this.timeoutMs, headers: { Referer: "https://data.eastmoney.com/" }, fetchImpl: this.fetchImpl });
    const rows = payload?.result?.data;
    if (!Array.isArray(rows)) throw new RealSourceError("Eastmoney financial response has no result.data array", { sourceId: this.sourceId });
    return rows.map((row) => ({
      sourceId: this.sourceId,
      sourceType: "FINANCIAL_REPORT",
      symbol,
      canonicalUrl: `https://data.eastmoney.com/stockdata/${symbol}.html`,
      publishedAt: normalizeEastmoneyDate(row.NOTICE_DATE || row.UPDATE_DATE || row.REPORT_DATE),
      collectedAt: new Date().toISOString(),
      content: `${row.SECURITY_NAME_ABBR || symbol} ${row.REPORT_DATE_NAME || row.REPORT_TYPE || "财务报告"}: 营业收入 ${row.TOTALOPERATEREVE ?? "N/A"}, 归母净利润 ${row.PARENTNETPROFIT ?? "N/A"}, 营收同比 ${row.TOTALOPERATEREVETZ ?? "N/A"}%, 净利润同比 ${row.PARENTNETPROFITTZ ?? "N/A"}%`,
      reportDate: row.REPORT_DATE,
      noticeDate: row.NOTICE_DATE,
      reportType: row.REPORT_TYPE,
      companyName: row.SECURITY_NAME_ABBR,
      eps: row.EPSJB,
      bookValuePerShare: row.BPS,
      operatingRevenue: row.TOTALOPERATEREVE,
      netProfit: row.PARENTNETPROFIT,
      revenueGrowth: row.TOTALOPERATEREVETZ,
      netProfitGrowth: row.PARENTNETPROFITTZ,
      roe: row.ROEJQ,
      debtRatio: row.ZCFZL,
      operatingCashFlow: row.NETCASH_OPERATE_PK,
      raw: row
    }));
  }
}

function decodeXml(value) {
  return value.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/gu, "$1").replace(/<[^>]+>/gu, "").replace(/&amp;/gu, "&").replace(/&lt;/gu, "<").replace(/&gt;/gu, ">").trim();
}

class RssNewsAdapter {
  constructor({ feeds, timeoutMs = 10000, fetchImpl = globalThis.fetch } = {}) {
    if (!Array.isArray(feeds) || feeds.length === 0) throw new RealSourceError("At least one RSS/Atom feed URL is required", { sourceId: "rss" });
    this.sourceId = "rss-news";
    this.sourceType = "PUBLIC_NEWS_RSS";
    this.feeds = [...feeds];
    this.timeoutMs = timeoutMs;
    this.fetchImpl = fetchImpl;
  }

  async fetchNews() {
    const results = [];
    for (const feedUrl of this.feeds) {
      let feedHost;
      try {
        feedHost = new URL(feedUrl).hostname.toLowerCase().replace(/^www\./u, "");
      } catch {
        throw new RealSourceError("RSS feed URL is invalid", { sourceId: this.sourceId });
      }
      const xml = await fetchText(feedUrl, { sourceId: this.sourceId, timeoutMs: this.timeoutMs, headers: { Accept: "application/rss+xml, application/atom+xml, text/xml" }, fetchImpl: this.fetchImpl });
      const items = [...xml.matchAll(/<(item|entry)\b[\s\S]*?<\/\1>/giu)].map((match) => match[0]);
      for (const item of items) {
        const read = (tag) => {
          const match = item.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`, "i"));
          return match ? decodeXml(match[1]) : null;
        };
        const title = read("title");
        const link = read("link") || item.match(/<link[^>]+href=["']([^"']+)["']/iu)?.[1] || null;
        const publishedAt = read("pubDate") || read("published") || read("updated");
        if (!title || !publishedAt) continue;
        results.push({
          sourceId: `rss-news:${feedHost}`,
          sourceType: this.sourceType,
          canonicalUrl: link || feedUrl,
          title,
          content: `${title}${read("description") ? ` ${read("description")}` : ""}`,
          publishedAt: new Date(publishedAt).toISOString(),
          collectedAt: new Date().toISOString(),
          symbol: null,
          metadata: { feedUrl, feedHost, publisherName: feedHost }
        });
      }
    }
    return results;
  }
}

function parseJsonp(body, callback, sourceId) {
  const normalized = String(body ?? "").trim().replace(/;$/u, "");
  const prefix = `${callback}(`;
  if (!normalized.startsWith(prefix) || !normalized.endsWith(")")) throw new RealSourceError("Source returned invalid JSONP", { sourceId });
  try {
    return JSON.parse(normalized.slice(prefix.length, -1));
  } catch (error) {
    throw new RealSourceError(`Source returned invalid JSONP payload: ${error.message}`, { sourceId, cause: error });
  }
}

function eastmoneyArticleUrl(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new RealSourceError("Eastmoney news item has an invalid canonical URL", { sourceId: "eastmoney-news" });
  }
  if (!["http:", "https:"].includes(url.protocol) || !(url.hostname === "eastmoney.com" || url.hostname.endsWith(".eastmoney.com"))) throw new RealSourceError(`Eastmoney news host is not allowed: ${url.hostname}`, { sourceId: "eastmoney-news" });
  url.protocol = "https:";
  return url.toString();
}

class EastmoneyNewsSearchAdapter {
  constructor({ timeoutMs = 10000, pageSize = 20, page = 1, maxPages = 3, endpoint = EASTMONEY_NEWS_SEARCH_URL, callback = "quantificationAgentNews", fetchImpl = globalThis.fetch } = {}) {
    this.sourceId = "eastmoney-news";
    this.sourceType = "PUBLIC_FINANCE_NEWS";
    this.timeoutMs = timeoutMs;
    this.pageSize = pageSize;
    this.page = page;
    this.maxPages = maxPages;
    this.endpoint = endpoint;
    this.callback = callback;
    this.fetchImpl = fetchImpl;
    this.supportsKeywordSearch = true;
    this.supportsGeneralNews = false;
  }

  async fetchNews({ keyword = "" } = {}) {
    if (![this.pageSize, this.page, this.maxPages].every((value) => Number.isSafeInteger(value) && value > 0)) throw new RealSourceError("Eastmoney news pageSize, page, and maxPages must be positive integers", { sourceId: this.sourceId });
    if (typeof keyword !== "string" || keyword.trim().length < 2) throw new RealSourceError("Eastmoney news search requires a keyword of at least two characters", { sourceId: this.sourceId });
    if (!/^[A-Za-z_$][\w$]*$/u.test(this.callback)) throw new RealSourceError("Eastmoney news JSONP callback is invalid", { sourceId: this.sourceId });
    const normalizedKeyword = keyword.trim();
    const records = [];
    const seen = new Set();
    for (let page = this.page; page < this.page + this.maxPages; page += 1) {
      const searchParam = {
        uid: "",
        keyword: normalizedKeyword,
        type: ["cmsArticleWebOld"],
        client: "web",
        clientType: "web",
        clientVersion: "curr",
        param: { cmsArticleWebOld: { searchScope: "title", sort: "time", pageIndex: page, pageSize: this.pageSize, preTag: "", postTag: "" } }
      };
      const params = new URLSearchParams({ cb: this.callback, param: JSON.stringify(searchParam) });
      const body = await fetchText(`${this.endpoint}?${params}`, { sourceId: this.sourceId, timeoutMs: this.timeoutMs, headers: { Referer: "https://so.eastmoney.com/", Accept: "text/javascript,application/javascript" }, fetchImpl: this.fetchImpl });
      const payload = parseJsonp(body, this.callback, this.sourceId);
      if (payload?.code !== 0) throw new RealSourceError(`Eastmoney news search failed: ${payload?.msg ?? payload?.code ?? "unknown error"}`, { sourceId: this.sourceId });
      const items = payload?.result?.cmsArticleWebOld;
      if (!Array.isArray(items)) throw new RealSourceError("Eastmoney news search response has no result.cmsArticleWebOld array", { sourceId: this.sourceId });
      for (const item of items) {
        const canonicalUrl = eastmoneyArticleUrl(item.url);
        if (seen.has(canonicalUrl)) continue;
        const title = decodeXml(item.title ?? "");
        if (!title) throw new RealSourceError("Eastmoney news item has no title", { sourceId: this.sourceId });
        seen.add(canonicalUrl);
        records.push({
          sourceId: this.sourceId,
          sourceType: this.sourceType,
          canonicalUrl,
          title,
          content: `${title}${item.content ? ` ${decodeXml(item.content)}` : ""}`,
          publishedAt: normalizeEastmoneyDate(item.date),
          collectedAt: new Date().toISOString(),
          symbol: null,
          metadata: { articleCode: item.code ?? null, mediaName: item.mediaName ?? null, publisherName: item.mediaName ?? this.sourceId, aggregatorHost: new URL(canonicalUrl).hostname, page, queryKeyword: normalizedKeyword, searchScope: "title", raw: item }
        });
      }
      const total = Number(payload?.hitsTotal ?? 0);
      if (items.length === 0 || items.length < this.pageSize || page * this.pageSize >= total) break;
    }
    return records;
  }
}

class SinaFinanceNewsAdapter {
  constructor({ timeoutMs = 10000, pageId = 153, channelId = 2509, pageSize = 20, page = 1, maxPages = 3, endpoint = SINA_FINANCE_NEWS_URL, fetchImpl = globalThis.fetch } = {}) {
    this.sourceId = "sina-finance-news";
    this.sourceType = "PUBLIC_FINANCE_NEWS";
    this.timeoutMs = timeoutMs;
    this.pageId = pageId;
    this.channelId = channelId;
    this.pageSize = pageSize;
    this.page = page;
    this.maxPages = maxPages;
    this.endpoint = endpoint;
    this.fetchImpl = fetchImpl;
    this.supportsKeywordSearch = true;
  }

  async fetchNews({ keyword = "" } = {}) {
    if (![this.pageSize, this.page, this.maxPages].every((value) => Number.isInteger(value) && value > 0)) throw new RealSourceError("Sina pageSize, page, and maxPages must be positive integers", { sourceId: this.sourceId });
    if (typeof keyword !== "string") throw new RealSourceError("Sina news keyword must be a string", { sourceId: this.sourceId });
    const normalizedKeyword = keyword.trim();
    const records = [];
    const seen = new Set();
    for (let page = this.page; page < this.page + this.maxPages; page += 1) {
      const params = new URLSearchParams({ pageid: String(this.pageId), lid: String(this.channelId), k: normalizedKeyword, num: String(this.pageSize), page: String(page) });
      const payload = await fetchJson(`${this.endpoint}?${params}`, { sourceId: this.sourceId, timeoutMs: this.timeoutMs, headers: { Referer: "https://finance.sina.com.cn/" }, fetchImpl: this.fetchImpl });
      const items = payload?.result?.data;
      if (!Array.isArray(items)) throw new RealSourceError("Sina news response has no result.data array", { sourceId: this.sourceId });
      for (const item of items) {
        const published = Number(item.ctime || item.intime || item.mtime) * 1000;
        if (!Number.isFinite(published)) throw new RealSourceError("Sina news item has invalid timestamp", { sourceId: this.sourceId });
        const canonicalUrl = item.url;
        if (typeof canonicalUrl !== "string" || canonicalUrl.length === 0) throw new RealSourceError("Sina news item has no canonical URL", { sourceId: this.sourceId });
        if (seen.has(canonicalUrl)) continue;
        seen.add(canonicalUrl);
        records.push({
          sourceId: this.sourceId,
          sourceType: this.sourceType,
          canonicalUrl,
          title: item.title,
          content: `${item.title}${item.summary || item.intro ? ` ${item.summary || item.intro}` : ""}`,
          publishedAt: new Date(published).toISOString(),
          collectedAt: new Date().toISOString(),
          symbol: null,
          metadata: { mediaName: item.media_name ?? null, publisherName: item.media_name ?? this.sourceId, channelId: this.channelId, docId: item.docid ?? null, page, queryKeyword: normalizedKeyword || null, raw: item }
        });
      }
      if (items.length === 0 || items.length < this.pageSize) break;
    }
    return records;
  }
}

export { EASTMONEY_A_SHARE_FILTER, EASTMONEY_FINANCE_URL, EASTMONEY_NEWS_SEARCH_URL, EASTMONEY_NOTICE_URL, EASTMONEY_QUOTE_URL, SINA_FINANCE_NEWS_URL, EastmoneyAshareAdapter, EastmoneyNewsSearchAdapter, RealSourceError, RssNewsAdapter, SinaFinanceNewsAdapter, eastmoneyArticleUrl, eastmoneyExchangeSuffix, fetchJson, fetchText, normalizeEastmoneyDate, normalizeIndustry, parseJsonp };
