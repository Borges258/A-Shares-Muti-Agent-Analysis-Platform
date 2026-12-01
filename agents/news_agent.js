import { createHash } from "node:crypto";
import { createAgentReport } from "./contracts.js";
import { deriveIssuerEventKey, normalizeIssuerEventTitle } from "../data/issuer_event_key.js";

const RISK_TERMS = ["下跌", "风险", "调查", "处罚", "亏损", "违约", "终止", "减持"];
const CATALYST_TERMS = ["上涨", "增长", "突破", "中标", "回购", "增持", "政策支持", "订单"];

function normalizeHeadline(value) {
  return normalizeIssuerEventTitle(value);
}

function deriveNewsEventKey(record) {
  return deriveIssuerEventKey(record);
}

function clusterNewsRecords(records, { duplicateWindowMs = 48 * 60 * 60 * 1000 } = {}) {
  const sorted = [...records].sort((left, right) => new Date(left.publishedAt) - new Date(right.publishedAt));
  const clusters = [];
  for (const record of sorted) {
    const title = record.metadata?.title ?? record.title ?? record.content;
    const headline = normalizeHeadline(title);
    const eventKey = deriveNewsEventKey(record);
    const publishedAt = new Date(record.publishedAt).valueOf();
    let cluster = clusters.find((candidate) => candidate.eventKey === eventKey && Math.abs(publishedAt - candidate.firstPublishedAt) <= duplicateWindowMs);
    if (!cluster) {
      const clusterId = createHash("sha256").update(`${headline}\u0000${record.publishedAt}`).digest("hex").slice(0, 24);
      cluster = { clusterId, eventKey, headline, title, firstPublishedAt: publishedAt, latestPublishedAt: publishedAt, records: [] };
      clusters.push(cluster);
    }
    cluster.records.push(record);
    cluster.latestPublishedAt = Math.max(cluster.latestPublishedAt, publishedAt);
  }
  return clusters.map((cluster) => {
    const sourceIds = [...new Set(cluster.records.map((record) => record.sourceId))];
    const publishers = [...new Set(cluster.records.map((record) => record.metadata?.publisherName ?? record.metadata?.feedHost ?? record.sourceId))];
    return {
      clusterId: cluster.clusterId,
      title: cluster.title,
      latestPublishedAt: new Date(cluster.latestPublishedAt).toISOString(),
      evidenceIds: cluster.records.map((record) => record.evidenceId),
      sourceIds,
      publishers,
      duplicateEvidenceCount: Math.max(0, cluster.records.length - 1),
      sourceDiversity: sourceIds.length,
      independentVerificationCount: cluster.records.filter((record) => record.status === "VERIFIED" && record.verification?.independentEvidenceIds?.length > 0).length
    };
  }).sort((left, right) => new Date(right.latestPublishedAt) - new Date(left.latestPublishedAt));
}

class NewsAnalysisAgent {
  constructor({ clock = () => new Date(), maxAgeMs = 72 * 60 * 60 * 1000, maxItems = 50 } = {}) {
    this.agentId = "NEWS_ANALYSIS_AGENT";
    this.clock = clock;
    this.maxAgeMs = maxAgeMs;
    this.maxItems = maxItems;
  }

  analyze({ symbol, evidence }) {
    const records = evidence
      .filter((record) => ["PUBLIC_FINANCE_NEWS", "PUBLIC_NEWS_RSS"].includes(record.sourceType))
      .filter((record) => record.status !== "REJECTED")
      .filter((record) => record.symbol === symbol || record.metadata?.linkedSymbols?.some((link) => link.symbol === symbol))
      .sort((left, right) => new Date(right.publishedAt) - new Date(left.publishedAt))
      .slice(0, this.maxItems);
    const latestAt = records[0]?.publishedAt ?? null;
    const stale = latestAt ? this.clock() - new Date(latestAt) > this.maxAgeMs : false;
    const clusters = clusterNewsRecords(records);
    const officialEventMatchedCount = records.filter((record) => record.status === "VERIFIED" && record.verification?.verificationScope === "NEWS_OFFICIAL_EVENT_MATCH").length;
    const linkStrengths = records.map((record) => record.metadata?.linkedSymbols?.find((link) => link.symbol === symbol)?.linkStrength ?? "LEGACY");
    const flags = (terms) => clusters.filter((cluster) => terms.some((term) => cluster.title.includes(term))).map((cluster) => ({ clusterId: cluster.clusterId, evidenceIds: cluster.evidenceIds, title: cluster.title, matchedTerms: terms.filter((term) => cluster.title.includes(term)) }));
    return createAgentReport({
      agentId: this.agentId,
      symbol,
      status: records.length === 0 ? "NO_DATA" : stale ? "STALE" : officialEventMatchedCount > 0 ? "LIMITED_VERIFICATION" : "PENDING_VERIFICATION",
      asOf: latestAt ?? this.clock(),
      evidenceIds: records.map((record) => record.evidenceId),
      facts: {
        linkedNewsCount: clusters.length,
        linkedEvidenceCount: records.length,
        duplicateEvidenceCount: records.length - clusters.length,
        uniqueSourceCount: new Set(records.map((record) => record.sourceId)).size,
        uniquePublisherCount: new Set(records.map((record) => record.metadata?.publisherName ?? record.metadata?.feedHost ?? record.sourceId)).size,
        highRelevanceEvidenceCount: linkStrengths.filter((strength) => strength === "HIGH").length,
        mediumRelevanceEvidenceCount: linkStrengths.filter((strength) => strength === "MEDIUM").length,
        legacyRelevanceEvidenceCount: linkStrengths.filter((strength) => strength === "LEGACY").length,
        officialEventMatchedEvidenceCount: officialEventMatchedCount,
        sourceDiversityVerified: false,
        storyClusters: clusters,
        catalystFlags: flags(CATALYST_TERMS),
        riskFlags: flags(RISK_TERMS)
      },
      warnings: records.length === 0 ? ["no_exactly_linked_news"] : stale ? ["linked_news_is_stale"] : officialEventMatchedCount > 0 ? [`${officialEventMatchedCount}_news_records_match_official_event_existence_only`] : [`${clusters.length}_unique_news_stories_from_${records.length}_evidence_records`],
      uncertainty: ["official event matching does not verify every media claim, number, opinion, or causal interpretation", "same headline clustering reduces repost duplication but does not prove source independence", "keyword flags are not sentiment or causal analysis"],
      clock: this.clock
    });
  }
}

export { NewsAnalysisAgent, clusterNewsRecords, deriveNewsEventKey, normalizeHeadline };
