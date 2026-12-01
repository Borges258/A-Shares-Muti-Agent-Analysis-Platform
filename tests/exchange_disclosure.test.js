import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { BSE_JSONP_CALLBACK, ExchangeDisclosureAdapter, bseDocumentUrl, exchangeForSymbol, normalizeBsePayload } from "../data/exchange_disclosure_adapter.js";

function createServer(handler) {
  const server = http.createServer(handler);
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server)));
}

test("exchange mapping distinguishes SSE, SZSE and BSE", () => {
  assert.equal(exchangeForSymbol("600000"), "SSE");
  assert.equal(exchangeForSymbol("000001"), "SZSE");
  assert.equal(exchangeForSymbol("300001"), "SZSE");
  assert.equal(exchangeForSymbol("920001"), "BSE");
});

test("official exchange adapter normalizes SSE and SZSE disclosure listings", async (t) => {
  const server = await createServer((request, response) => {
    response.setHeader("content-type", "application/json");
    if (request.url.startsWith("/sse")) {
      response.end(JSON.stringify({ pageHelp: { data: [{ TITLE: "上海公司公告", ADDDATE: "2026-10-20 17:24:01", SSEDATE: "2026-10-21", URL: "/a.pdf", SECURITY_NAME: "上海公司", BULLETIN_TYPE: "其它" }] } }));
      return;
    }
    response.end(JSON.stringify({ data: [{ annId: 1, title: "深圳公司公告", publishTime: "2026-10-24 00:00:00", attachPath: "/b.pdf", attachFormat: "PDF", secName: ["深圳公司"] }] }));
  });
  t.after(() => server.close());
  const root = `http://127.0.0.1:${server.address().port}`;
  const adapter = new ExchangeDisclosureAdapter({ sseUrl: `${root}/sse`, szseUrl: `${root}/szse`, clock: () => new Date("2026-10-25T00:00:00Z") });
  const sse = await adapter.fetchAnnouncements("600000");
  const szse = await adapter.fetchAnnouncements("000001", { startDate: "2026-10-01", endDate: "2026-10-25" });
  assert.equal(sse[0].sourceType, "EXCHANGE_DISCLOSURE");
  assert.equal(sse[0].metadata.exchange, "SSE");
  assert.equal(szse[0].metadata.exchange, "SZSE");
});

test("official exchange adapter paginates with a bounded deduplicated result", async (t) => {
  const requestedPages = [];
  const row = (id) => ({ TITLE: `公告${id}`, ADDDATE: "2026-10-20 17:24:01", SSEDATE: "2026-10-21", URL: `/${id}.pdf`, SECURITY_NAME: "上海公司", BULLETIN_TYPE: "其它" });
  const server = await createServer((request, response) => {
    const url = new URL(request.url, "http://127.0.0.1");
    const page = Number(url.searchParams.get("pageHelp.pageNo"));
    requestedPages.push(page);
    response.setHeader("content-type", "application/json");
    const data = page === 1 ? [row("a"), row("b")] : page === 2 ? [row("b"), row("c")] : [];
    response.end(JSON.stringify({ pageHelp: { data } }));
  });
  t.after(() => server.close());
  const root = `http://127.0.0.1:${server.address().port}`;
  const adapter = new ExchangeDisclosureAdapter({ sseUrl: root, maxPages: 5, clock: () => new Date("2026-10-25T00:00:00Z") });
  const records = await adapter.fetchAnnouncements("600000", { pageSize: 2 });
  assert.deepEqual(records.map((record) => record.title), ["公告a", "公告b", "公告c"]);
  assert.deepEqual(requestedPages, [1, 2, 3]);
});

test("official exchange adapter queries and normalizes BSE announcement JSONP", async (t) => {
  const requests = [];
  const server = await createServer((request, response) => {
    let body = "";
    request.setEncoding("utf8");
    request.on("data", (chunk) => { body += chunk; });
    request.on("end", () => {
      const url = new URL(request.url, "http://127.0.0.1");
      const form = new URLSearchParams(body);
      requests.push({ callback: url.searchParams.get("callback"), page: Number(form.get("page")), companyCd: form.get("companyCd"), disclosureTypes: form.getAll("disclosureType[]"), needFields: form.getAll("needFields[]") });
      const currentPage = Number(form.get("page"));
      const row = (id, overrides = {}) => ({ companyCd: "920981", companyName: "晶赛科技", destFilePath: `/disclosure/${id}.pdf`, disclosurePostTitle: "", disclosureTitle: `晶赛科技公告${id}`, fileExt: "pdf", publishDate: "2026-10-28", xxfcbj: "2", xxzrlx: "B", ...overrides });
      const content = currentPage === 0
        ? Array.from({ length: 20 }, (_, index) => row(index + 1))
        : [row(21), row("foreign", { companyCd: "920999" }), row("html", { fileExt: "html" })];
      const payload = [{ listInfo: { content, lastPage: currentPage === 1, number: currentPage, totalElements: 21, totalPages: 2 } }];
      response.setHeader("content-type", "application/javascript");
      response.end(`${BSE_JSONP_CALLBACK}(${JSON.stringify(payload)})`);
    });
  });
  t.after(() => server.close());
  const root = `http://127.0.0.1:${server.address().port}`;
  const adapter = new ExchangeDisclosureAdapter({ bseUrl: `${root}/companyAnnouncement.do`, maxPages: 5, clock: () => new Date("2026-10-29T00:00:00Z") });
  assert.equal(adapter.sourceIdForSymbol("920981"), "bse");
  assert.equal(adapter.sourceIdForSymbol("600000"), "sse");
  assert.equal(adapter.sourceIdForSymbol("000001"), "szse");
  const records = await adapter.fetchAnnouncements("920981", { startDate: "2026-01-01", endDate: "2026-10-29" });
  assert.equal(records.length, 21);
  assert.equal(records[0].sourceId, "bse");
  assert.equal(records[0].sourceType, "EXCHANGE_DISCLOSURE");
  assert.equal(records[0].metadata.exchange, "BSE");
  assert.equal(records[0].canonicalUrl, `${root}/disclosure/1.pdf`);
  assert.deepEqual(requests.map((entry) => entry.page), [0, 1]);
  assert.ok(requests.every((entry) => entry.callback === BSE_JSONP_CALLBACK && entry.companyCd === "920981"));
  assert.ok(requests.every((entry) => entry.disclosureTypes.includes("5") && entry.needFields.includes("destFilePath")));
});

test("BSE response and attachment validation fail closed", () => {
  assert.throws(() => normalizeBsePayload("wrong([])"), /invalid JSONP/u);
  assert.throws(() => normalizeBsePayload(`${BSE_JSONP_CALLBACK}([{}])`), /listInfo\.content/u);
  assert.throws(() => bseDocumentUrl("https://example.test/report.pdf"), /host is not allowed/u);
});
