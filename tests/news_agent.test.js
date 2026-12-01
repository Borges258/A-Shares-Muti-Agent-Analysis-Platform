import test from "node:test";
import assert from "node:assert/strict";
import { NewsAnalysisAgent, clusterNewsRecords, deriveNewsEventKey, normalizeHeadline } from "../agents/news_agent.js";

const clock = () => new Date("2026-01-03T00:00:00Z");

test("news story clustering groups reposts but retains all source evidence", () => {
  const records = [
    { evidenceId: "e1", sourceId: "publisher-a", sourceType: "PUBLIC_NEWS_RSS", symbol: "600000", status: "PENDING", publishedAt: "2026-01-01T08:00:00Z", content: "浦发银行增长公告", metadata: { title: "浦发银行：增长公告", publisherName: "publisher-a" } },
    { evidenceId: "e2", sourceId: "publisher-b", sourceType: "PUBLIC_NEWS_RSS", symbol: "600000", status: "PENDING", publishedAt: "2026-01-02T08:00:00Z", content: "浦发银行增长公告（转载）", metadata: { title: "浦发银行 增长公告", publisherName: "publisher-b" } },
    { evidenceId: "e3", sourceId: "publisher-c", sourceType: "PUBLIC_NEWS_RSS", symbol: "600000", status: "PENDING", publishedAt: "2026-01-03T08:01:00Z", content: "浦发银行增长公告", metadata: { title: "浦发银行增长公告", publisherName: "publisher-c" } }
  ];
  const clusters = clusterNewsRecords(records);
  assert.equal(clusters.length, 2);
  assert.equal(clusters[1].duplicateEvidenceCount, 1);
  assert.deepEqual(clusters[1].evidenceIds.sort(), ["e1", "e2"]);
  assert.equal(clusters[1].sourceDiversity, 2);
  assert.equal(normalizeHeadline("浦发银行：增长公告"), normalizeHeadline("浦发银行 增长公告"));
});

test("news agent reports story count separately from evidence and does not claim source independence", () => {
  const records = [
    { evidenceId: "e1", sourceId: "publisher-a", sourceType: "PUBLIC_NEWS_RSS", symbol: "600000", status: "PENDING", publishedAt: "2026-01-02T08:00:00Z", content: "浦发银行增长公告", metadata: { title: "浦发银行增长公告", publisherName: "publisher-a" } },
    { evidenceId: "e2", sourceId: "publisher-b", sourceType: "PUBLIC_NEWS_RSS", symbol: "600000", status: "PENDING", publishedAt: "2026-01-02T09:00:00Z", content: "浦发银行增长公告", metadata: { title: "浦发银行增长公告", publisherName: "publisher-b" } }
  ];
  const report = new NewsAnalysisAgent({ clock }).analyze({ symbol: "600000", evidence: records });
  assert.equal(report.facts.linkedNewsCount, 1);
  assert.equal(report.facts.linkedEvidenceCount, 2);
  assert.equal(report.facts.duplicateEvidenceCount, 1);
  assert.equal(report.facts.uniquePublisherCount, 2);
  assert.equal(report.facts.sourceDiversityVerified, false);
  assert.equal(report.tradeAuthorization, false);
});

test("news clustering merges differently worded reports about the same reporting event", () => {
  const records = [
    { evidenceId: "e1", sourceId: "eastmoney-news", sourceType: "PUBLIC_FINANCE_NEWS", symbol: "601166", status: "PENDING", publishedAt: "2026-10-29T08:00:00Z", content: "兴业银行发布2026年三季报", metadata: { title: "兴业银行发布2026年三季报：营收增速转正", publisherName: "媒体A", linkedSymbols: [{ symbol: "601166", linkStrength: "HIGH" }] } },
    { evidenceId: "e2", sourceId: "eastmoney-news", sourceType: "PUBLIC_FINANCE_NEWS", symbol: "601166", status: "PENDING", publishedAt: "2026-10-29T10:00:00Z", content: "兴业银行前三季度归母净利润", metadata: { title: "兴业银行前三季度归母净利润606亿元", publisherName: "媒体B", linkedSymbols: [{ symbol: "601166", linkStrength: "HIGH" }] } }
  ];
  assert.equal(deriveNewsEventKey(records[0]), "601166:2026:Q3_RESULTS");
  assert.equal(clusterNewsRecords(records).length, 1);
  const report = new NewsAnalysisAgent({ clock: () => new Date("2026-10-30T00:00:00Z") }).analyze({ symbol: "601166", evidence: records });
  assert.equal(report.facts.linkedNewsCount, 1);
  assert.equal(report.facts.linkedEvidenceCount, 2);
  assert.equal(report.facts.highRelevanceEvidenceCount, 2);
});

test("relevance-rejected news never reaches agent analysis", () => {
  const rejected = { evidenceId: "e1", sourceId: "eastmoney-news", sourceType: "PUBLIC_FINANCE_NEWS", symbol: "601166", status: "REJECTED", publishedAt: "2026-10-29T08:00:00Z", content: "其他公司获兴业银行贷款", metadata: { title: "其他公司获兴业银行贷款", linkedSymbols: [{ symbol: "601166", linkStrength: "MENTION" }] } };
  const report = new NewsAnalysisAgent({ clock }).analyze({ symbol: "601166", evidence: [rejected] });
  assert.equal(report.status, "NO_DATA");
  assert.equal(report.facts.linkedEvidenceCount, 0);
});

test("official-event-matched news is limited verification, not fully ready", () => {
  const record = { evidenceId: "e1", sourceId: "eastmoney-news", sourceType: "PUBLIC_FINANCE_NEWS", symbol: "601166", status: "VERIFIED", publishedAt: "2026-10-29T08:00:00Z", content: "兴业银行发布2026年三季报", verification: { verificationScope: "NEWS_OFFICIAL_EVENT_MATCH", independentEvidenceIds: ["official-1"] }, metadata: { title: "兴业银行发布2026年三季报：营收增速转正", linkedSymbols: [{ symbol: "601166", linkStrength: "HIGH" }] } };
  const report = new NewsAnalysisAgent({ clock: () => new Date("2026-10-30T00:00:00Z") }).analyze({ symbol: "601166", evidence: [record] });
  assert.equal(report.status, "LIMITED_VERIFICATION");
  assert.equal(report.facts.officialEventMatchedEvidenceCount, 1);
  assert.equal(report.tradeAuthorization, false);
});
