import test from "node:test";
import assert from "node:assert/strict";
import { CninfoDisclosureAdapter, cleanCninfoText, cninfoDocumentUrl, normalizeCninfoDate } from "../data/cninfo_disclosure_adapter.js";

const clock = () => new Date("2026-11-03T12:00:00Z");

function item({ code = "600000", title = "<em>浦发银行</em>2026年第三季度报告", url = "finalpage/2026-10-31/1225650092.PDF", time = 1793452800000, name = "<em>浦发银行</em>" } = {}) {
  return { secCode: code, secName: name, announcementTitle: title, adjunctUrl: url, announcementTime: time, announcementId: `id-${code}-${url}`, adjunctSize: 1234, announcementTypeName: "定期报告" };
}

test("CNINFO adapter searches by issuer name, filters exact code and normalizes official PDF records", async () => {
  const requests = [];
  const fetchImpl = async (url, options) => {
    requests.push({ url: String(url), options });
    return new Response(JSON.stringify({ totalAnnouncement: 2, announcements: [item(), item({ code: "600001", url: "finalpage/wrong-code.pdf" })] }), { status: 200 });
  };
  const adapter = new CninfoDisclosureAdapter({ endpoint: "https://example.test/query", pageSize: 10, fetchImpl, clock });
  const records = await adapter.fetchAnnouncements("600000", { companyName: "浦发银行" });
  assert.equal(records.length, 1);
  assert.equal(records[0].sourceId, "cninfo");
  assert.equal(records[0].metadata.exchange, "CNINFO");
  assert.equal(records[0].title, "浦发银行2026年第三季度报告");
  assert.equal(records[0].canonicalUrl, "https://static.cninfo.com.cn/finalpage/2026-10-31/1225650092.PDF");
  const form = new URLSearchParams(requests[0].options.body);
  assert.equal(form.get("searchkey"), "浦发银行");
  assert.equal(form.get("tabName"), "fulltext");
  assert.equal(requests[0].options.method, "POST");
});

test("CNINFO adapter paginates with a strict page bound and deduplicates attachments", async () => {
  const pages = [];
  const fetchImpl = async (_url, options) => {
    const page = Number(new URLSearchParams(options.body).get("pageNum"));
    pages.push(page);
    const announcements = page === 1 ? [item({ url: "finalpage/a.PDF" }), item({ url: "finalpage/b.PDF" })] : [item({ url: "finalpage/b.PDF" }), item({ url: "finalpage/c.PDF" })];
    return new Response(JSON.stringify({ totalAnnouncement: 100, announcements }), { status: 200 });
  };
  const adapter = new CninfoDisclosureAdapter({ endpoint: "https://example.test/query", pageSize: 2, maxPages: 2, fetchImpl, clock });
  const records = await adapter.fetchAnnouncements("600000", { companyName: "浦发银行" });
  assert.deepEqual(pages, [1, 2]);
  assert.deepEqual(records.map((record) => record.canonicalUrl), [
    "https://static.cninfo.com.cn/finalpage/a.PDF",
    "https://static.cninfo.com.cn/finalpage/b.PDF",
    "https://static.cninfo.com.cn/finalpage/c.PDF"
  ]);
});

test("CNINFO adapter fails closed without issuer name and rejects nonofficial attachment hosts", async () => {
  const adapter = new CninfoDisclosureAdapter({ endpoint: "https://example.test/query", fetchImpl: async () => new Response(JSON.stringify({ totalAnnouncement: 1, announcements: [item({ url: "https://evil.test/report.pdf" })] }), { status: 200 }), clock });
  await assert.rejects(() => adapter.fetchAnnouncements("600000"), /company name/u);
  await assert.rejects(() => adapter.fetchAnnouncements("600000", { companyName: "浦发银行" }), /not allowed/u);
});

test("CNINFO date and title normalizers handle upstream JSON representations", () => {
  assert.equal(cleanCninfoText("<em>浦发</em>&amp;银行"), "浦发&银行");
  assert.equal(normalizeCninfoDate(1793452800000), "2026-10-31T00:00:00.000Z");
  assert.equal(cninfoDocumentUrl("finalpage/2026-10-31/report.PDF"), "https://static.cninfo.com.cn/finalpage/2026-10-31/report.PDF");
});
