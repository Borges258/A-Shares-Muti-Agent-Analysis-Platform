import test from "node:test";
import assert from "node:assert/strict";
import { RealSourceError } from "../data/real_sources.js";
import { SinaAshareMarketAdapter, normalizeSinaMarketTimestamp, parseSinaQuoteTimestamps } from "../data/sina_market_adapter.js";

const rows = [
  { symbol: "sh600000", code: "600000", name: "浦发银行", trade: "10.20", pricechange: "0.10", changepercent: "0.99", settlement: "10.10", open: "10.11", high: "10.30", low: "10.00", volume: 100, amount: 1000, per: "8.1", pb: "0.8", mktcap: "100", nmc: "80" },
  { symbol: "sz000001", code: "000001", name: "平安银行", trade: "11.70", pricechange: "-0.16", changepercent: "-1.35", settlement: "11.86", open: "11.80", high: "11.86", low: "11.70", volume: 200, amount: 2000, per: "7.2", pb: "0.7", mktcap: "200", nmc: "180" },
  { symbol: "bj430017", code: "430017", name: "星昊医药", trade: "0", pricechange: "0", changepercent: "0", settlement: "0", open: "0", high: "0", low: "0", volume: 0, amount: 0, per: 0, pb: 0, mktcap: 0, nmc: 0 }
];

function quoteBody(symbols) {
  return symbols.map((symbol) => `var hq_str_${symbol}="名称,1,2026-11-12,15:00:00,00";`).join("\n");
}

test("Sina market adapter paginates, adds full timestamps and normalizes A-share rows", async () => {
  const requests = [];
  const fetchImpl = async (url) => {
    const value = String(url);
    requests.push(value);
    if (value.startsWith("https://example.test/count")) return new Response(JSON.stringify("3"), { status: 200 });
    if (value.startsWith("https://example.test/list")) {
      const page = Number(new URL(value).searchParams.get("page"));
      return new Response(JSON.stringify(page === 1 ? rows.slice(0, 2) : rows.slice(2)), { status: 200 });
    }
    const symbols = value.slice("https://example.test/quote?list=".length).split(",");
    return new Response(quoteBody(symbols), { status: 200 });
  };
  const adapter = new SinaAshareMarketAdapter({ pageSize: 2, maxPages: 2, pageConcurrency: 2, quoteBatchSize: 2, quoteConcurrency: 2, countUrl: "https://example.test/count", listUrl: "https://example.test/list", quoteUrl: "https://example.test/quote?list=", clock: () => new Date("2026-11-12T08:00:00Z"), fetchImpl });
  const snapshot = await adapter.fetchSnapshot();
  assert.equal(snapshot.dataHealthy, true);
  assert.equal(snapshot.rows.length, 3);
  assert.equal(snapshot.rows[0].marketTimestamp, "2026-11-12T07:00:00.000Z");
  assert.equal(snapshot.rows[0].lastPrice, 10.2);
  assert.equal(snapshot.rows[2].market, "BJ");
  assert.equal(requests.filter((url) => url.startsWith("https://example.test/list")).length, 2);
  assert.equal(requests.filter((url) => url.startsWith("https://example.test/quote")).length, 2);
});

test("Sina market adapter fails closed on count and timestamp coverage mismatch", async () => {
  const countMismatch = new SinaAshareMarketAdapter({ pageSize: 2, maxPages: 2, countUrl: "https://example.test/count", listUrl: "https://example.test/list", quoteUrl: "https://example.test/quote?list=", fetchImpl: async (url) => String(url).startsWith("https://example.test/count") ? new Response(JSON.stringify("2")) : new Response(JSON.stringify(rows.slice(0, 1))) });
  await assert.rejects(() => countMismatch.fetchUniverse(), /count mismatch/u);
  const timestampMismatch = new SinaAshareMarketAdapter({ pageSize: 2, maxPages: 2, countUrl: "https://example.test/count", listUrl: "https://example.test/list", quoteUrl: "https://example.test/quote?list=", fetchImpl: async (url) => {
    const value = String(url);
    if (value.startsWith("https://example.test/count")) return new Response(JSON.stringify("1"));
    if (value.startsWith("https://example.test/list")) return new Response(JSON.stringify(rows.slice(0, 1)));
    return new Response("var hq_str_sh600000=\"\";");
  } });
  await assert.rejects(() => timestampMismatch.fetchUniverse(), /timestamp coverage mismatch/u);
});

test("Sina timestamp parser requires an explicit China-local date and time", () => {
  assert.equal(normalizeSinaMarketTimestamp("2026-11-12", "15:00:00"), "2026-11-12T07:00:00.000Z");
  assert.equal(parseSinaQuoteTimestamps(quoteBody(["sh600000"])).get("sh600000"), "2026-11-12T07:00:00.000Z");
  assert.throws(() => normalizeSinaMarketTimestamp("", "15:00:00"), RealSourceError);
});
