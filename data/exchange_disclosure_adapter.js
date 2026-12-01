import { RealSourceError, fetchJson, fetchText, normalizeEastmoneyDate, parseJsonp } from "./real_sources.js";

const SSE_DISCLOSURE_URL = "https://query.sse.com.cn/security/stock/queryCompanyBulletin.do";
const SZSE_DISCLOSURE_URL = "https://www.szse.cn/api/disc/announcement/annList";
const BSE_DISCLOSURE_URL = "https://www.bse.cn/disclosureInfoController/companyAnnouncement.do";
const BSE_DOCUMENT_HOST = "www.bse.cn";
const BSE_PAGE_SIZE = 20;
const BSE_JSONP_CALLBACK = "quantificationAgentBse";
const DEFAULT_MAX_PAGES = 10;
const BSE_NEED_FIELDS = Object.freeze(["companyCd", "companyName", "disclosureTitle", "disclosurePostTitle", "destFilePath", "publishDate", "xxfcbj", "fileExt", "xxzrlx"]);

function exchangeForSymbol(symbol) {
  if (!/^\d{6}$/.test(symbol ?? "")) throw new RealSourceError("A-share symbol must be a six-digit code", { sourceId: "exchange-disclosure" });
  if (symbol.startsWith("6")) return "SSE";
  if (/^(0|3)/u.test(symbol)) return "SZSE";
  if (/^(4|8|92)/u.test(symbol)) return "BSE";
  throw new RealSourceError(`Cannot determine exchange for ${symbol}`, { sourceId: "exchange-disclosure" });
}

function bseDocumentUrl(value, baseUrl = `https://${BSE_DOCUMENT_HOST}`) {
  if (typeof value !== "string" || value.trim().length === 0) throw new RealSourceError("BSE announcement has no attachment URL", { sourceId: "bse" });
  const url = new URL(value, baseUrl);
  if (url.hostname !== BSE_DOCUMENT_HOST && !["127.0.0.1", "localhost", "::1"].includes(url.hostname)) throw new RealSourceError(`BSE attachment host is not allowed: ${url.hostname}`, { sourceId: "bse" });
  if (url.protocol !== "https:" && !(["127.0.0.1", "localhost", "::1"].includes(url.hostname) && url.protocol === "http:")) throw new RealSourceError("BSE attachment URL must use HTTPS", { sourceId: "bse" });
  return url.toString();
}

function normalizeBsePayload(body, callback = BSE_JSONP_CALLBACK) {
  const payload = parseJsonp(body, callback, "bse");
  const result = Array.isArray(payload) ? payload[0] : null;
  const listInfo = result?.listInfo;
  if (!listInfo || !Array.isArray(listInfo.content)) throw new RealSourceError("BSE response has no listInfo.content array", { sourceId: "bse" });
  return listInfo;
}

class ExchangeDisclosureAdapter {
  constructor({ timeoutMs = 15000, maxPages = DEFAULT_MAX_PAGES, sseUrl = SSE_DISCLOSURE_URL, szseUrl = SZSE_DISCLOSURE_URL, bseUrl = BSE_DISCLOSURE_URL, clock = () => new Date(), fetchImpl = globalThis.fetch } = {}) {
    if (!Number.isInteger(maxPages) || maxPages < 1) throw new RealSourceError("maxPages must be a positive integer", { sourceId: "exchange-disclosure" });
    this.sourceId = "official-exchange-disclosure";
    this.timeoutMs = timeoutMs;
    this.maxPages = maxPages;
    this.sseUrl = sseUrl;
    this.szseUrl = szseUrl;
    this.bseUrl = bseUrl;
    this.clock = clock;
    this.fetchImpl = fetchImpl;
  }

  sourceIdForSymbol(symbol) {
    return exchangeForSymbol(symbol).toLowerCase();
  }

  async fetchAnnouncements(symbol, { startDate, endDate, pageSize = 100, page = 1, maxPages = this.maxPages } = {}) {
    if (!Number.isInteger(pageSize) || pageSize < 1) throw new RealSourceError("pageSize must be a positive integer", { sourceId: this.sourceId });
    if (!Number.isInteger(page) || page < 1) throw new RealSourceError("page must be a positive integer", { sourceId: this.sourceId });
    if (!Number.isInteger(maxPages) || maxPages < 1) throw new RealSourceError("maxPages must be a positive integer", { sourceId: this.sourceId });
    const exchange = exchangeForSymbol(symbol);
    if (exchange === "BSE") return this.#fetchBse(symbol, { startDate, endDate, page, maxPages });
    const records = [];
    const seen = new Set();
    for (let currentPage = page; currentPage < page + maxPages; currentPage += 1) {
      const pageRecords = exchange === "SSE"
        ? await this.#fetchSse(symbol, { startDate, endDate, pageSize, page: currentPage })
        : await this.#fetchSzse(symbol, { startDate, endDate, pageSize, page: currentPage });
      let added = 0;
      for (const record of pageRecords) {
        const key = `${record.canonicalUrl}|${record.publishedAt}|${record.title}`;
        if (seen.has(key)) continue;
        seen.add(key);
        records.push(record);
        added += 1;
      }
      if (pageRecords.length === 0 || pageRecords.length < pageSize || added === 0) break;
    }
    return records;
  }

  async #fetchBse(symbol, { startDate, endDate, page, maxPages }) {
    const end = endDate ?? this.clock().toISOString().slice(0, 10);
    const start = startDate ?? new Date(this.clock().valueOf() - 365 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    const records = [];
    const seen = new Set();
    for (let offset = 0; offset < maxPages; offset += 1) {
      const currentPage = page - 1 + offset;
      const endpoint = new URL(this.bseUrl);
      endpoint.searchParams.set("callback", BSE_JSONP_CALLBACK);
      const form = new URLSearchParams({ disclosureSubtype: "", page: String(currentPage), companyCd: symbol, isNewThree: "1", startTime: start, endTime: end, keyword: "", hyType: "" });
      form.append("disclosureType[]", "5");
      form.append("xxfcbj[]", "2");
      for (const field of BSE_NEED_FIELDS) form.append("needFields[]", field);
      const body = await fetchText(endpoint.toString(), { sourceId: "bse", timeoutMs: this.timeoutMs, method: "POST", body: form.toString(), headers: { Referer: "https://www.bse.cn/disclosure/announcement.html", "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8" }, fetchImpl: this.fetchImpl });
      const listInfo = normalizeBsePayload(body);
      let added = 0;
      for (const row of listInfo.content) {
        if (String(row.companyCd ?? "").padStart(6, "0") !== symbol) continue;
        if (String(row.fileExt ?? "").toLowerCase() !== "pdf") continue;
        const title = `${row.disclosureTitle ?? ""}${row.disclosurePostTitle ?? ""}`.trim();
        if (!title) throw new RealSourceError("BSE announcement has no title", { sourceId: "bse" });
        const canonicalUrl = bseDocumentUrl(row.destFilePath, new URL("/", this.bseUrl).toString());
        const publishedAt = normalizeEastmoneyDate(row.publishDate);
        const key = `${canonicalUrl}|${publishedAt}|${title}`;
        if (seen.has(key)) continue;
        seen.add(key);
        records.push({
          sourceId: "bse",
          sourceType: "EXCHANGE_DISCLOSURE",
          symbol,
          title,
          content: title,
          publishedAt,
          collectedAt: this.clock().toISOString(),
          canonicalUrl,
          metadata: { exchange: "BSE", companyName: row.companyName ?? null, marketTier: row.xxfcbj ?? null, securityType: row.xxzrlx ?? null, fileExt: row.fileExt, original: row }
        });
        added += 1;
      }
      const totalPages = Number(listInfo.totalPages);
      const lastPage = listInfo.lastPage === true || (Number.isFinite(totalPages) && currentPage + 1 >= totalPages);
      if (listInfo.content.length === 0 || listInfo.content.length < BSE_PAGE_SIZE || added === 0 || lastPage) break;
    }
    return records;
  }

  async #fetchSse(symbol, { startDate, endDate, pageSize, page }) {
    const end = endDate ?? this.clock().toISOString().slice(0, 10);
    const start = startDate ?? new Date(this.clock().valueOf() - 365 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    const params = new URLSearchParams({
      isPagination: "true",
      productId: symbol,
      keyWord: "",
      securityType: "0101,120100,020100,020200,120200",
      beginDate: start,
      endDate: end,
      "pageHelp.pageSize": String(pageSize),
      "pageHelp.pageNo": String(page),
      "pageHelp.beginPage": String(page),
      "pageHelp.endPage": String(page)
    });
    const payload = await fetchJson(`${this.sseUrl}?${params}`, { sourceId: "sse", timeoutMs: this.timeoutMs, headers: { Referer: "https://www.sse.com.cn/" }, fetchImpl: this.fetchImpl });
    const rows = payload?.pageHelp?.data;
    if (!Array.isArray(rows)) throw new RealSourceError("SSE response has no pageHelp.data array", { sourceId: "sse" });
    return rows.map((row) => ({
      sourceId: "sse",
      sourceType: "EXCHANGE_DISCLOSURE",
      symbol,
      title: row.TITLE,
      content: row.TITLE,
      publishedAt: normalizeEastmoneyDate(row.ADDDATE || row.SSEDATE),
      collectedAt: this.clock().toISOString(),
      canonicalUrl: new URL(row.URL, "https://www.sse.com.cn").toString(),
      metadata: { exchange: "SSE", disclosureDate: row.SSEDATE, disclosureType: row.BULLETIN_TYPE, companyName: row.SECURITY_NAME, original: row }
    }));
  }

  async #fetchSzse(symbol, { startDate, endDate, pageSize, page }) {
    const end = endDate ?? this.clock().toISOString().slice(0, 10);
    const start = startDate ?? new Date(this.clock().valueOf() - 365 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    const body = { seDate: [start, end], stock: [symbol], channelCode: ["listedNotice_disc"], pageSize, pageNum: page };
    const payload = await fetchJson(this.szseUrl, { sourceId: "szse", timeoutMs: this.timeoutMs, method: "POST", body: JSON.stringify(body), headers: { Referer: "https://www.szse.cn/", "Content-Type": "application/json" }, fetchImpl: this.fetchImpl });
    const rows = payload?.data;
    if (!Array.isArray(rows)) throw new RealSourceError("SZSE response has no data array", { sourceId: "szse" });
    return rows.map((row) => ({
      sourceId: "szse",
      sourceType: "EXCHANGE_DISCLOSURE",
      symbol,
      title: row.title,
      content: row.title,
      publishedAt: normalizeEastmoneyDate(row.publishTime),
      collectedAt: this.clock().toISOString(),
      canonicalUrl: new URL(row.attachPath, "https://disc.static.szse.cn").toString(),
      metadata: { exchange: "SZSE", announcementId: row.annId, companyName: row.secName?.[0] ?? null, attachFormat: row.attachFormat, original: row }
    }));
  }
}

export { BSE_DISCLOSURE_URL, BSE_DOCUMENT_HOST, BSE_JSONP_CALLBACK, BSE_NEED_FIELDS, BSE_PAGE_SIZE, DEFAULT_MAX_PAGES, ExchangeDisclosureAdapter, SSE_DISCLOSURE_URL, SZSE_DISCLOSURE_URL, bseDocumentUrl, exchangeForSymbol, normalizeBsePayload };
