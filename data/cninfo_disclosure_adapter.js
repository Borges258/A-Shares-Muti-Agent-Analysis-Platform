import { RealSourceError, fetchJson } from "./real_sources.js";

const CNINFO_ANNOUNCEMENT_URL = "https://www.cninfo.com.cn/new/hisAnnouncement/query";
const CNINFO_DOCUMENT_HOST = "static.cninfo.com.cn";
const DEFAULT_MAX_PAGES = 5;

function cleanCninfoText(value) {
  return typeof value === "string"
    ? value.replace(/<[^>]*>/gu, "").replace(/&amp;/gu, "&").replace(/&lt;/gu, "<").replace(/&gt;/gu, ">" ).trim()
    : "";
}

function normalizeCninfoDate(value) {
  const numeric = typeof value === "number" || (typeof value === "string" && /^\d{10,13}$/u.test(value.trim()));
  const date = new Date(numeric ? Number(value) * (String(value).length === 10 ? 1000 : 1) : value);
  if (Number.isNaN(date.valueOf())) throw new RealSourceError(`Invalid CNINFO announcement date: ${value}`, { sourceId: "cninfo" });
  return `${date.toISOString().slice(0, 10)}T00:00:00.000Z`;
}

function cninfoDocumentUrl(value) {
  if (typeof value !== "string" || value.trim().length === 0) throw new RealSourceError("CNINFO announcement has no attachment URL", { sourceId: "cninfo" });
  const url = new URL(value, `https://${CNINFO_DOCUMENT_HOST}/`);
  if (url.hostname !== CNINFO_DOCUMENT_HOST) throw new RealSourceError(`CNINFO attachment host is not allowed: ${url.hostname}`, { sourceId: "cninfo" });
  return url.toString();
}

class CninfoDisclosureAdapter {
  constructor({ timeoutMs = 15000, maxPages = DEFAULT_MAX_PAGES, pageSize = 50, endpoint = CNINFO_ANNOUNCEMENT_URL, companyNameResolver = null, clock = () => new Date(), fetchImpl = globalThis.fetch } = {}) {
    if (![maxPages, pageSize].every((value) => Number.isInteger(value) && value > 0)) throw new RealSourceError("CNINFO maxPages and pageSize must be positive integers", { sourceId: "cninfo" });
    this.sourceId = "cninfo";
    this.sourceType = "EXCHANGE_DISCLOSURE";
    this.timeoutMs = timeoutMs;
    this.maxPages = maxPages;
    this.pageSize = pageSize;
    this.endpoint = endpoint;
    this.companyNameResolver = companyNameResolver;
    this.clock = clock;
    this.fetchImpl = fetchImpl;
  }

  async fetchAnnouncements(symbol, { companyName, startDate, endDate, maxPages = this.maxPages, pageSize = this.pageSize } = {}) {
    if (!/^\d{6}$/u.test(symbol ?? "")) throw new RealSourceError("A-share symbol must be a six-digit code", { sourceId: this.sourceId });
    if (![maxPages, pageSize].every((value) => Number.isInteger(value) && value > 0)) throw new RealSourceError("CNINFO maxPages and pageSize must be positive integers", { sourceId: this.sourceId });
    const resolvedName = companyName ?? (typeof this.companyNameResolver === "function" ? await this.companyNameResolver(symbol) : null);
    if (typeof resolvedName !== "string" || resolvedName.trim().length < 2) throw new RealSourceError("CNINFO requires a company name for exact announcement search", { sourceId: this.sourceId });
    const end = endDate ?? this.clock().toISOString().slice(0, 10);
    const start = startDate ?? new Date(this.clock().valueOf() - 365 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    const records = [];
    const seen = new Set();
    for (let page = 1; page <= maxPages; page += 1) {
      const form = new URLSearchParams({ pageNum: String(page), pageSize: String(pageSize), column: "szse", tabName: "fulltext", plate: "", stock: "", searchkey: resolvedName.trim(), secid: "", category: "", seDate: `${start}~${end}`, isHLtitle: "true" });
      const payload = await fetchJson(this.endpoint, { sourceId: this.sourceId, timeoutMs: this.timeoutMs, method: "POST", body: form.toString(), headers: { Referer: "https://www.cninfo.com.cn/", "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8" }, fetchImpl: this.fetchImpl });
      const rows = payload?.announcements;
      if (!Array.isArray(rows)) throw new RealSourceError("CNINFO response has no announcements array", { sourceId: this.sourceId });
      for (const row of rows) {
        if (String(row.secCode ?? "").padStart(6, "0") !== symbol) continue;
        const title = cleanCninfoText(row.announcementTitle);
        const canonicalUrl = cninfoDocumentUrl(row.adjunctUrl);
        const key = `${canonicalUrl}|${row.announcementTime}|${title}`;
        if (seen.has(key)) continue;
        seen.add(key);
        records.push({
          sourceId: this.sourceId,
          sourceType: this.sourceType,
          symbol,
          title,
          content: title,
          publishedAt: normalizeCninfoDate(row.announcementTime),
          collectedAt: this.clock().toISOString(),
          canonicalUrl,
          metadata: { exchange: "CNINFO", companyName: cleanCninfoText(row.secName) || resolvedName.trim(), announcementId: row.announcementId ?? null, announcementType: row.announcementTypeName ?? row.announcementType ?? null, attachSize: row.adjunctSize ?? null, original: row }
        });
      }
      if (rows.length === 0 || rows.length < pageSize || page * pageSize >= Number(payload.totalAnnouncement ?? 0)) break;
    }
    return records;
  }
}

export { CNINFO_ANNOUNCEMENT_URL, CNINFO_DOCUMENT_HOST, CninfoDisclosureAdapter, DEFAULT_MAX_PAGES, cleanCninfoText, cninfoDocumentUrl, normalizeCninfoDate };
