import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { EASTMONEY_A_SHARE_FILTER, EastmoneyAshareAdapter, EastmoneyNewsSearchAdapter, eastmoneyExchangeSuffix, normalizeEastmoneyDate, normalizeIndustry, RealSourceError, RssNewsAdapter, SinaFinanceNewsAdapter } from "../data/real_sources.js";

function serverFor(routes) {
  const server = http.createServer((request, response) => {
    const route = routes[request.url.split("?")[0]];
    if (!route) { response.writeHead(404); response.end("not found"); return; }
    response.writeHead(200, { "content-type": route.contentType || "application/json" });
    response.end(route.body);
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server)));
}

test("real source client parses official-style announcements and financial reports", async (t) => {
  const server = await serverFor({
    "/ann": { body: JSON.stringify({ data: { list: [{ art_code: "A1", title_ch: "公告", display_time: "2026-01-01 10:00:00" }] } }) },
    "/fin": { body: JSON.stringify({ result: { data: [{ SECURITY_NAME_ABBR: "测试公司", REPORT_DATE: "2026-06-30", EPSJB: 1.2, PARENTNETPROFIT: 100 }] } }) }
  });
  t.after(() => server.close());
  const port = server.address().port;
  const adapter = new EastmoneyAshareAdapter({ timeoutMs: 1000, noticeUrl: `http://127.0.0.1:${port}/ann`, financeUrl: `http://127.0.0.1:${port}/fin` });
  const announcements = await adapter.fetchAnnouncements("600000", { pageSize: 1 });
  const financial = await adapter.fetchFinancialReports("600000", { pageSize: 1 });
  assert.equal(announcements[0].sourceType, "AGGREGATED_DISCLOSURE");
  assert.equal(financial[0].netProfit, 100);
  assert.equal(financial[0].publishedAt, "2026-06-29T16:00:00.000Z");
});

test("RSS parser returns normalized news records with publisher identity", async () => {
  const server = await serverFor({ "/feed": { contentType: "application/rss+xml", body: `<rss><channel><item><title><![CDATA[A股新闻]]></title><link>https://example.test/n1</link><pubDate>Thu, 01 Jan 2026 10:00:00 GMT</pubDate><description>市场消息</description></item></channel></rss>` } });
  const port = server.address()?.port;
  const adapter = new RssNewsAdapter({ feeds: [`http://127.0.0.1:${port}/feed`], fetchImpl: async () => fetch(`http://127.0.0.1:${port}/feed`) });
  const news = await adapter.fetchNews();
  assert.equal(news[0].title, "A股新闻");
  assert.equal(news[0].sourceType, "PUBLIC_NEWS_RSS");
  assert.equal(news[0].sourceId, "rss-news:127.0.0.1");
  assert.equal(news[0].metadata.feedHost, "127.0.0.1");
  assert.throws(() => new RssNewsAdapter({ feeds: [] }), RealSourceError);
  await new Promise((resolve) => server.close(resolve));
});

test("Eastmoney China-local timestamps normalize to explicit UTC instants", () => {
  assert.equal(normalizeEastmoneyDate("2026-10-22 16:41:09:419"), "2026-10-22T08:41:09.419Z");
  assert.equal(normalizeEastmoneyDate("2026-10-23"), "2026-10-22T16:00:00.000Z");
});

test("Eastmoney financial security codes distinguish Shanghai, Shenzhen and Beijing", () => {
  assert.equal(eastmoneyExchangeSuffix("600000"), "SH");
  assert.equal(eastmoneyExchangeSuffix("000001"), "SZ");
  assert.equal(eastmoneyExchangeSuffix("430047"), "BJ");
  assert.equal(eastmoneyExchangeSuffix("920001"), "BJ");
});

test("universe pagination requests all pages until the source total is covered", async (t) => {
  const requests = [];
  const server = await serverFor({ "/quote": { body: JSON.stringify({ data: { total: 2, diff: [{ f12: "600000", f14: "A", f2: 10, f3: 1, f4: 0, f5: 1, f6: 1, f15: 10, f16: 9, f17: 9, f18: 9, f20: 1, f21: 1, f22: 1, f23: 1, f100: "银行", f124: 1792740858 }] } }) } });
  t.after(() => server.close());
  const fetchImpl = async (url, options) => { requests.push(String(url)); return fetch(url.replace("http://127.0.0.1", `http://127.0.0.1:${server.address().port}`), options); };
  const adapter = new EastmoneyAshareAdapter({ pageSize: 1, maxPages: 5, quoteUrl: "http://127.0.0.1/quote", fetchImpl });
  const rows = await adapter.fetchUniverse();
  assert.equal(rows.length, 1);
  assert.equal(requests.length, 2);
  assert.equal(rows[0].industry, "银行");
  assert.ok(requests.every((url) => new URL(url).searchParams.get("fields").split(",").includes("f100")));
  assert.ok(requests.every((url) => new URL(url).searchParams.get("fs") === EASTMONEY_A_SHARE_FILTER));
  assert.match(EASTMONEY_A_SHARE_FILTER, /m:1\+t:23/u);
  assert.match(EASTMONEY_A_SHARE_FILTER, /m:0\+t:81\+s:2048/u);
});

test("industry normalization fails closed for missing or placeholder classifications", () => {
  assert.equal(normalizeIndustry(" 软件开发 "), "软件开发");
  assert.equal(normalizeIndustry("--"), "UNKNOWN");
  assert.equal(normalizeIndustry(null), "UNKNOWN");
});

test("market snapshot records collection time after paginated fetch completion", async () => {
  const sourceTimestamp = 1792740858;
  const collectedAt = new Date((sourceTimestamp + 5) * 1000);
  const fetchImpl = async () => new Response(JSON.stringify({ data: { total: 1, diff: [{ f12: "600000", f14: "A", f2: 10, f3: 1, f4: 0, f5: 1, f6: 1, f15: 10, f16: 9, f17: 9, f18: 9, f20: 1, f21: 1, f22: 1, f23: 1, f124: sourceTimestamp }] } }), { status: 200 });
  const adapter = new EastmoneyAshareAdapter({ pageSize: 1, maxPages: 1, quoteUrl: "https://example.test/quote", fetchImpl, clock: () => collectedAt });
  const result = await adapter.fetchSnapshot();
  assert.equal(result.collectedAt, collectedAt.toISOString());
  assert.equal(result.fieldLineage.industry, "eastmoney_f100");
  assert.ok(new Date(result.collectedAt) >= new Date(result.asOf));
});

test("Sina finance news adapter normalizes public rolling news", async (t) => {
  const server = await serverFor({ "/sina": { body: JSON.stringify({ result: { data: [{ title: "市场快讯", url: "https://example.test/news", ctime: "1760000000", media_name: "财经资讯" }] } }) } });
  t.after(() => server.close());
  const adapter = new SinaFinanceNewsAdapter({ endpoint: `http://127.0.0.1:${server.address().port}/sina`, timeoutMs: 1000 });
  const news = await adapter.fetchNews();
  assert.equal(news[0].sourceType, "PUBLIC_FINANCE_NEWS");
  assert.equal(news[0].title, "市场快讯");
  assert.equal(news[0].canonicalUrl, "https://example.test/news");
});

test("Eastmoney title search normalizes keyword news and explicit China-local time", async () => {
  let searchParam;
  const fetchImpl = async (url) => {
    const requestUrl = new URL(url);
    searchParam = JSON.parse(requestUrl.searchParams.get("param"));
    const callback = requestUrl.searchParams.get("cb");
    return new Response(`${callback}(${JSON.stringify({ code: 0, hitsTotal: 1, result: { cmsArticleWebOld: [{ date: "2026-11-17 10:17:39", code: "article-1", title: "<em>兴业银行</em>发布三季报", content: "营收增长", mediaName: "证券媒体", url: "http://finance.eastmoney.com/a/1.html" }] } })})`, { status: 200 });
  };
  const news = await new EastmoneyNewsSearchAdapter({ maxPages: 1, fetchImpl }).fetchNews({ keyword: "兴业银行" });
  assert.equal(searchParam.param.cmsArticleWebOld.searchScope, "title");
  assert.equal(news[0].title, "兴业银行发布三季报");
  assert.equal(news[0].canonicalUrl, "https://finance.eastmoney.com/a/1.html");
  assert.equal(news[0].publishedAt, "2026-11-17T02:17:39.000Z");
  assert.equal(news[0].metadata.publisherName, "证券媒体");
});

test("Eastmoney news search rejects invalid JSONP and non-Eastmoney article hosts", async () => {
  const invalidJsonp = new EastmoneyNewsSearchAdapter({ maxPages: 1, fetchImpl: async () => new Response("not-jsonp", { status: 200 }) });
  await assert.rejects(() => invalidJsonp.fetchNews({ keyword: "浦发银行" }), /invalid JSONP/u);
  const foreignHost = new EastmoneyNewsSearchAdapter({ maxPages: 1, fetchImpl: async (url) => {
    const callback = new URL(url).searchParams.get("cb");
    return new Response(`${callback}(${JSON.stringify({ code: 0, hitsTotal: 1, result: { cmsArticleWebOld: [{ date: "2026-11-17 10:00:00", title: "浦发银行公告", url: "https://example.test/a" }] } })})`, { status: 200 });
  } });
  await assert.rejects(() => foreignHost.fetchNews({ keyword: "浦发银行" }), /host is not allowed/u);
});

test("Sina finance news adapter paginates within a limit and deduplicates canonical URLs", async () => {
  const requests = [];
  const item = (docid, url) => ({ title: `新闻${docid}`, url, ctime: "1760000000", docid, media_name: "财经媒体" });
  const fetchImpl = async (url) => {
    const requestUrl = new URL(url);
    const page = Number(requestUrl.searchParams.get("page"));
    requests.push(page);
    const data = page === 1 ? [item("1", "https://example.test/1"), item("2", "https://example.test/2")] : page === 2 ? [item("2", "https://example.test/2"), item("3", "https://example.test/3")] : [];
    return new Response(JSON.stringify({ result: { data } }), { status: 200 });
  };
  const adapter = new SinaFinanceNewsAdapter({ endpoint: "https://example.test/sina", pageSize: 2, maxPages: 3, fetchImpl });
  const news = await adapter.fetchNews();
  assert.deepEqual(requests, [1, 2, 3]);
  assert.deepEqual(news.map((record) => record.canonicalUrl), ["https://example.test/1", "https://example.test/2", "https://example.test/3"]);
  assert.equal(news[2].metadata.page, 2);
});

test("Sina finance news adapter sends a company keyword and records query lineage", async () => {
  let requestedKeyword = null;
  const fetchImpl = async (url) => {
    requestedKeyword = new URL(url).searchParams.get("k");
    return new Response(JSON.stringify({ result: { data: [{ title: "浦发银行发布公告", url: "https://example.test/pf", ctime: "1760000000", media_name: "财经媒体" }] } }), { status: 200 });
  };
  const adapter = new SinaFinanceNewsAdapter({ endpoint: "https://example.test/sina", pageSize: 20, maxPages: 1, fetchImpl });
  const news = await adapter.fetchNews({ keyword: "浦发银行" });
  assert.equal(requestedKeyword, "浦发银行");
  assert.equal(news[0].metadata.queryKeyword, "浦发银行");
});

test("real source requests retry transient network failures", async (t) => {
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    if (calls < 3) throw new TypeError("temporary socket failure");
    return new Response(JSON.stringify({ result: { data: [] } }), { status: 200 });
  };
  const adapter = new SinaFinanceNewsAdapter({ endpoint: "https://example.test/news", timeoutMs: 1000, fetchImpl });
  assert.deepEqual(await adapter.fetchNews(), []);
  assert.equal(calls, 3);
});
