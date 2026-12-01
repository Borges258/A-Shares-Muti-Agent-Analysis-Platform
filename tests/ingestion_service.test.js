import test from "node:test";
import assert from "node:assert/strict";
import { EvidenceRegistry, EVIDENCE_STATUS } from "../data/evidence.js";
import { RealDataIngestionService, ingestRecord } from "../data/ingestion_service.js";
import { SourceHealthRegistry } from "../monitoring/source_health.js";

const clock = () => new Date("2026-01-01T00:00:00Z");

test("ingestion service persists real-source-shaped records as pending evidence", async () => {
  const evidence = new EvidenceRegistry(clock);
  const adapter = {
    sourceId: "fixture-real-shape",
    async fetchUniverse() { return [{ symbol: "600000" }]; },
    async fetchSnapshot() { return { asOf: "2026-01-01T00:00:00Z", collectedAt: "2026-01-01T00:00:01Z", dataHealthy: true, rows: [{ symbol: "600000" }] }; },
    async fetchAnnouncements() { return [{ sourceId: "fixture-real-shape", sourceType: "AGGREGATED_DISCLOSURE", canonicalUrl: "https://example.test/a", publishedAt: "2026-01-01T00:00:00Z", collectedAt: "2026-01-01T00:00:01Z", content: "公告", symbol: "600000" }]; },
    async fetchFinancialReports() { return [{ sourceId: "fixture-real-shape", sourceType: "FINANCIAL_REPORT", canonicalUrl: "https://example.test/f", publishedAt: "2026-01-01T00:00:00Z", collectedAt: "2026-01-01T00:00:01Z", content: "财报", symbol: "600000" }]; }
  };
  const service = new RealDataIngestionService({ marketAdapter: adapter, evidenceRegistry: evidence });
  const result = await service.collectSymbol("600000");
  assert.equal(result.status, "COMPLETE");
  assert.equal(result.records.length, 2);
  assert.equal(evidence.get(result.records[0].evidence.evidenceId).status, EVIDENCE_STATUS.PENDING);
});

test("source failure is reported without fabricating evidence", async () => {
  const evidence = new EvidenceRegistry(clock);
  const adapter = { sourceId: "broken", async fetchUniverse() { throw new Error("network down"); }, async fetchAnnouncements() { throw new Error("network down"); } };
  const service = new RealDataIngestionService({ marketAdapter: adapter, evidenceRegistry: evidence });
  const result = await service.collectSymbol("600000", { financialReports: false });
  assert.equal(result.status, "FAILED");
  assert.equal(result.records.length, 0);
  assert.equal(result.failures[0].stage, "source");
});

test("official disclosures are ingested and used to verify matching aggregated titles", async () => {
  const evidence = new EvidenceRegistry(clock);
  const marketAdapter = {
    sourceId: "aggregator",
    async fetchUniverse() { return []; },
    async fetchAnnouncements() { return [{ sourceId: "aggregator", sourceType: "AGGREGATED_DISCLOSURE", canonicalUrl: "https://example.test/a", publishedAt: "2026-01-01T00:00:00Z", collectedAt: "2026-01-01T00:01:00Z", content: "公司A:重大合同公告", title: "公司A:重大合同公告", symbol: "600000" }]; }
  };
  const officialDisclosureAdapter = { async fetchAnnouncements() { return [{ sourceId: "sse", sourceType: "EXCHANGE_DISCLOSURE", canonicalUrl: "https://www.sse.com.cn/a.pdf", publishedAt: "2026-01-01T00:00:00Z", collectedAt: "2026-01-01T00:01:00Z", content: "重大合同公告", title: "重大合同公告", symbol: "600000" }]; } };
  const service = new RealDataIngestionService({ marketAdapter, officialDisclosureAdapter, evidenceRegistry: evidence });
  const result = await service.collectSymbol("600000", { financialReports: false });
  assert.equal(result.verification.verifiedOfficialIds.length, 1);
  assert.equal(result.verification.verifiedAggregatedIds.length, 1);
});

test("multiple official disclosure sources remain independently available when one fails", async () => {
  const evidence = new EvidenceRegistry(clock);
  const marketAdapter = { sourceId: "aggregator", async fetchUniverse() { return []; }, async fetchAnnouncements() { return []; } };
  const officialDisclosureAdapters = [
    { sourceId: "sse", async fetchAnnouncements() { throw new Error("SSE temporarily unavailable"); } },
    { sourceId: "cninfo", async fetchAnnouncements() { return [{ sourceId: "cninfo", sourceType: "EXCHANGE_DISCLOSURE", canonicalUrl: "https://static.cninfo.com.cn/report.pdf", publishedAt: "2026-01-01T00:00:00Z", collectedAt: "2026-01-01T00:01:00Z", content: "公司2026年年度报告", title: "公司2026年年度报告", symbol: "600000" }]; } }
  ];
  const service = new RealDataIngestionService({ marketAdapter, officialDisclosureAdapters, evidenceRegistry: evidence });
  const result = await service.collectSymbol("600000", { announcements: false, financialReports: false });
  assert.equal(result.status, "PARTIAL");
  assert.equal(result.records.length, 1);
  assert.equal(result.records[0].source.sourceId, "cninfo");
  assert.equal(result.failures[0].stage, "source");
  assert.equal(evidence.list({ sourceType: "EXCHANGE_DISCLOSURE" }).length, 1);
});

test("official exchange adapters can report health under the actual exchange source", async () => {
  const observations = [];
  const records = [{ sourceId: "bse", sourceType: "EXCHANGE_DISCLOSURE", canonicalUrl: "https://www.bse.cn/a.pdf", publishedAt: "2026-01-01T00:00:00Z", collectedAt: "2026-01-01T00:01:00Z", content: "北交所公司公告", title: "北交所公司公告", symbol: "920001" }];
  const adapter = { sourceId: "official-exchange-disclosure", sourceIdForSymbol: () => "bse", async fetchAnnouncements() { return records; } };
  const evidence = new EvidenceRegistry(() => new Date("2026-01-01T00:02:00Z"));
  const service = new RealDataIngestionService({ marketAdapter: { fetchUniverse: async () => [] }, evidenceRegistry: evidence, officialDisclosureAdapters: [adapter], sourceHealth: { record: (observation) => observations.push(observation) } });
  const result = await service.collectOfficialDisclosures("920001", { sourceIds: ["bse"] });
  assert.equal(result.status, "COMPLETE");
  assert.equal(result.sources[0].sourceId, "bse");
  assert.equal(observations[0].sourceId, "bse");
  assert.equal(observations[0].operation, "targeted_official_disclosure");
});

test("targeted official disclosure refresh narrows dates, sources, and health observations", async () => {
  const evidence = new EvidenceRegistry(clock);
  const sourceHealth = new SourceHealthRegistry({ clock });
  const marketAdapter = { sourceId: "market", async fetchUniverse() { return []; } };
  let sseCalls = 0;
  const officialDisclosureAdapters = [
    { sourceId: "sse", async fetchAnnouncements() { sseCalls += 1; return []; } },
    { sourceId: "cninfo", async fetchAnnouncements(symbol, options) {
      assert.equal(symbol, "601166");
      assert.deepEqual(options, { startDate: "2026-04-23", endDate: "2026-05-07" });
      return [{ sourceId: "cninfo", sourceType: "EXCHANGE_DISCLOSURE", canonicalUrl: "https://static.cninfo.com.cn/q1.pdf", publishedAt: "2026-04-29T00:00:00Z", collectedAt: "2026-05-01T00:00:00Z", content: "兴业银行2026年第一季度报告", title: "兴业银行2026年第一季度报告", symbol: "601166" }];
    } }
  ];
  const service = new RealDataIngestionService({ marketAdapter, officialDisclosureAdapters, evidenceRegistry: evidence, sourceHealth });
  const result = await service.collectOfficialDisclosures("601166", { startDate: "2026-04-23", endDate: "2026-05-07", sourceIds: ["cninfo"] });
  assert.equal(result.status, "COMPLETE");
  assert.equal(result.records.length, 1);
  assert.equal(result.sources[0].sourceId, "cninfo");
  assert.equal(sseCalls, 0);
  assert.equal(sourceHealth.report().sources.find((source) => source.operation === "targeted_official_disclosure").successCount, 1);
});

test("targeted news query only persists exact issuer links and reports source coverage", async () => {
  const evidence = new EvidenceRegistry(clock);
  const marketAdapter = { sourceId: "market", async fetchUniverse() { return []; } };
  const newsAdapter = {
    sourceId: "targeted-news",
    supportsKeywordSearch: true,
    async fetchNews({ keyword }) {
      assert.equal(keyword, "浦发银行");
      return [
        { sourceId: "targeted-news", sourceType: "PUBLIC_FINANCE_NEWS", canonicalUrl: "https://example.test/linked", publishedAt: "2025-12-31T23:00:00Z", collectedAt: "2026-01-01T00:00:00Z", title: "浦发银行发布业绩", content: "浦发银行发布业绩" },
        { sourceId: "targeted-news", sourceType: "PUBLIC_FINANCE_NEWS", canonicalUrl: "https://example.test/unlinked", publishedAt: "2025-12-31T23:00:00Z", collectedAt: "2026-01-01T00:00:00Z", title: "银行板块动态", content: "行业新闻" }
      ];
    }
  };
  const service = new RealDataIngestionService({ marketAdapter, evidenceRegistry: evidence, newsAdapters: [newsAdapter] });
  const result = await service.collectSymbolNews("600000", { companyName: "浦发银行" });
  assert.equal(result.status, "COMPLETE");
  assert.equal(result.records.length, 1);
  assert.equal(result.records[0].evidence.symbol, "600000");
  assert.deepEqual(result.sources[0], { sourceId: "targeted-news", queryKeyword: "浦发银行", fetchedCount: 2, ingestedCount: 1, unlinkedCount: 1, incidentalCount: 0, rejectedExistingCount: 0, evidenceFailureCount: 0, status: "COMPLETE" });
});

test("targeted news collection isolates incidental issuer mentions", async () => {
  const evidence = new EvidenceRegistry(clock);
  const marketAdapter = { sourceId: "market", async fetchUniverse() { return []; } };
  const newsAdapter = { sourceId: "search-news", supportsKeywordSearch: true, async fetchNews() { return [
    { sourceId: "search-news", sourceType: "PUBLIC_FINANCE_NEWS", canonicalUrl: "https://example.test/direct", publishedAt: "2026-01-01T00:00:00Z", collectedAt: "2026-01-01T00:01:00Z", title: "浦发银行发布业绩报告", content: "浦发银行发布业绩报告" },
    { sourceId: "search-news", sourceType: "PUBLIC_FINANCE_NEWS", canonicalUrl: "https://example.test/mention", publishedAt: "2026-01-01T00:00:00Z", collectedAt: "2026-01-01T00:01:00Z", title: "银行板块资金流向", content: "招商银行、浦发银行等居前" }
  ]; } };
  const result = await new RealDataIngestionService({ marketAdapter, evidenceRegistry: evidence, newsAdapters: [newsAdapter] }).collectSymbolNews("600000", { companyName: "浦发银行" });
  assert.equal(result.records.length, 1);
  assert.equal(result.sources[0].incidentalCount, 1);
  assert.equal(result.records[0].evidence.metadata.linkedSymbols[0].linkStrength, "HIGH");
});

test("targeted-only news adapters are skipped during general collection", async () => {
  const evidence = new EvidenceRegistry(clock);
  const marketAdapter = { sourceId: "market", async fetchUniverse() { return []; } };
  let calls = 0;
  const targetedOnly = { sourceId: "targeted-only", supportsKeywordSearch: true, supportsGeneralNews: false, async fetchNews() { calls += 1; return []; } };
  const result = await new RealDataIngestionService({ marketAdapter, evidenceRegistry: evidence, newsAdapters: [targetedOnly] }).collectNews({ universe: [] });
  assert.equal(calls, 0);
  assert.deepEqual(result.sources, []);
  assert.equal(result.status, "COMPLETE");
});

test("recollection rejects evidence that no longer passes issuer relevance", async () => {
  const evidence = new EvidenceRegistry(clock);
  const stale = evidence.ingest({ sourceId: "search-news", sourceType: "PUBLIC_FINANCE_NEWS", canonicalUrl: "https://example.test/counterparty", publishedAt: "2026-01-01T00:00:00Z", collectedAt: "2026-01-01T00:01:00Z", title: "行云科技获浦发银行贷款", content: "行云科技获浦发银行贷款", symbol: "600000", metadata: { linkedSymbols: [{ symbol: "600000" }] } });
  const marketAdapter = { sourceId: "market", async fetchUniverse() { return []; } };
  const newsAdapter = { sourceId: "search-news", supportsKeywordSearch: true, async fetchNews() { return [{ sourceId: "search-news", sourceType: "PUBLIC_FINANCE_NEWS", canonicalUrl: "https://example.test/counterparty", publishedAt: "2026-01-01T00:00:00Z", collectedAt: "2026-01-01T00:02:00Z", title: "行云科技获浦发银行贷款", content: "行云科技获浦发银行贷款" }]; } };
  const result = await new RealDataIngestionService({ marketAdapter, evidenceRegistry: evidence, newsAdapters: [newsAdapter] }).collectSymbolNews("600000", { companyName: "浦发银行" });
  assert.equal(result.records.length, 0);
  assert.equal(result.sources[0].rejectedExistingCount, 1);
  assert.equal(evidence.get(stale.evidenceId).status, "REJECTED");
});

test("ingestion preserves upstream raw fields for financial evidence lineage", () => {
  const evidence = new EvidenceRegistry(clock);
  const source = { sourceId: "aggregator", sourceType: "FINANCIAL_REPORT", canonicalUrl: "https://example.test/report", publishedAt: "2025-12-31T23:00:00Z", collectedAt: "2026-01-01T00:00:00Z", content: "财报", symbol: "600000", reportDate: "2025-12-31", operatingRevenue: 10, netProfit: 2, raw: { REPORT_DATE: "2025-12-31", TOTALOPERATEREVE: 10 } };
  const stored = ingestRecord(evidence, source);
  assert.deepEqual(stored.metadata.raw, source.raw);
  assert.equal(stored.metadata.operatingRevenue, 10);
});

test("ingestion records source success, failure and operation-specific coverage", async () => {
  const evidence = new EvidenceRegistry(clock);
  const sourceHealth = new SourceHealthRegistry({ clock, failureThreshold: 1 });
  const marketAdapter = {
    sourceId: "market-source",
    async fetchUniverse() { return [{ symbol: "600000", price: 10 }]; },
    async fetchSnapshot() { return { asOf: "2026-01-01T00:00:00Z", collectedAt: "2026-01-01T00:00:00Z", dataHealthy: true, rows: [{ symbol: "600000", price: 10 }] }; },
    async fetchAnnouncements() { throw new Error("announcement unavailable"); }
  };
  const service = new RealDataIngestionService({ marketAdapter, evidenceRegistry: evidence, sourceHealth });
  await service.collectUniverseSnapshot();
  await service.collectSymbol("600000", { financialReports: false, officialDisclosures: false });
  const report = sourceHealth.report();
  assert.equal(report.sourceCount, 2);
  assert.equal(report.sources.find((source) => source.operation === "market_snapshot").successCount, 1);
  assert.equal(report.sources.find((source) => source.operation === "announcement").failureCount, 1);
});

test("market snapshot falls back explicitly while retaining primary failure health", async () => {
  const evidence = new EvidenceRegistry(clock);
  const sourceHealth = new SourceHealthRegistry({ clock, failureThreshold: 1 });
  const primary = { sourceId: "primary-market", async fetchUniverse() { return []; }, async fetchSnapshot() { throw new Error("primary unavailable"); } };
  const backup = { sourceId: "backup-market", async fetchUniverse() { return []; }, async fetchSnapshot() { return { sourceId: "backup-market", asOf: "2026-01-01T00:00:00Z", collectedAt: "2026-01-01T00:00:01Z", dataHealthy: true, rows: [{ symbol: "600000", marketTimestamp: "2026-01-01T00:00:00Z" }] }; } };
  const service = new RealDataIngestionService({ marketAdapter: primary, marketAdapters: [primary, backup], evidenceRegistry: evidence, sourceHealth });
  const result = await service.collectUniverseSnapshot();
  assert.equal(result.status, "COMPLETE");
  assert.equal(result.selectedSourceId, "backup-market");
  assert.equal(result.fallbackUsed, true);
  assert.deepEqual(result.attemptedSources, ["primary-market", "backup-market"]);
  assert.equal(result.failures[0].sourceId, "primary-market");
  const health = sourceHealth.report();
  assert.equal(health.sources.find((source) => source.sourceId === "primary-market").state, "FAILED");
  assert.equal(health.sources.find((source) => source.sourceId === "backup-market").state, "HEALTHY");
  assert.equal(sourceHealth.runtimeDataSnapshot().criticalHealthy, true);
});
