import { createAgentReport } from "./contracts.js";
import { VERIFICATION_SCOPE } from "../data/evidence.js";

const RISK_TERMS = ["处罚", "立案", "诉讼", "风险提示", "终止", "退市", "减持", "亏损", "异常"];
const EVENT_TERMS = ["业绩", "回购", "增持", "中标", "合同", "并购", "重组", "分红", "股权激励"];
const EVENT_CONTEXT_PATTERNS = Object.freeze({
  回购: /(?:回购.{0,24}(?:股份|股票|股本|注销|方案|进展)|(?:股份|股票|股本).{0,24}回购)/u,
  增持: /(?:增持.{0,24}(?:股份|股票|股权)|(?:股东|董监高|管理层).{0,30}增持)/u,
  合同: /(?:重大合同|合同金额|签订.{0,20}合同|合同.{0,20}(?:签订|生效|履行))/u,
  并购: /(?:并购|收购.{0,30}(?:股份|股权|资产))/u,
  分红: /(?:分红|现金红利|利润分配)/u
});
const RISK_CONTEXT_PATTERNS = Object.freeze({
  终止: /(?:终止.{0,30}(?:上市|重组|交易|合同|项目|审核|发行|收购|筹划)|(?:上市|重组|交易|合同|项目|审核|发行|收购|筹划).{0,30}终止)/u,
  减持: /(?:减持.{0,24}(?:股份|股票|股权)|(?:股东|董监高|管理层).{0,30}减持)/u
});

function contextSupportsTerm(term, text, kind) {
  const pattern = (kind === "event" ? EVENT_CONTEXT_PATTERNS : RISK_CONTEXT_PATTERNS)[term];
  return pattern ? pattern.test(text) : text.includes(term);
}

class DisclosureAnalysisAgent {
  constructor({ clock = () => new Date(), maxItems = 50, contentVerificationStore = null } = {}) {
    this.agentId = "DISCLOSURE_ANALYSIS_AGENT";
    this.clock = clock;
    this.maxItems = maxItems;
    this.contentVerificationStore = contentVerificationStore;
  }

  analyze({ symbol, evidence, disclosureContentReports }) {
    const records = evidence
      .filter((record) => record.symbol === symbol && record.sourceType === "AGGREGATED_DISCLOSURE")
      .sort((left, right) => new Date(right.publishedAt) - new Date(left.publishedAt))
      .slice(0, this.maxItems);
    const saved = disclosureContentReports ?? this.contentVerificationStore?.read?.() ?? [];
    const contentReports = Array.isArray(saved) ? saved.filter((report) => report.status === "MATCHED") : [];
    const reportByAggregatedId = new Map();
    for (const report of contentReports) {
      for (const evidenceId of report.linkedAggregatedEvidenceIds ?? []) {
        const current = reportByAggregatedId.get(evidenceId);
        if (!current || new Date(report.verifiedAt ?? 0) >= new Date(current.verifiedAt ?? 0)) reportByAggregatedId.set(evidenceId, report);
      }
    }
    const entries = records.map((record) => {
      const report = reportByAggregatedId.get(record.evidenceId) ?? null;
      return { record, report, searchableText: report ? report.mentions?.keyExcerpts?.map((excerpt) => excerpt.text).join(" ") ?? "" : record.content, basis: report ? "OFFICIAL_PDF_BODY" : "TITLE_ONLY" };
    });
    const flagged = (terms, kind) => entries.map((entry) => {
      const excerpts = entry.report?.mentions?.keyExcerpts?.filter((excerpt) => terms.some((term) => contextSupportsTerm(term, excerpt.text, kind))).slice(0, 3) ?? [];
      const matchedTerms = terms.filter((term) => entry.report ? excerpts.some((excerpt) => contextSupportsTerm(term, excerpt.text, kind)) : contextSupportsTerm(term, entry.searchableText, kind));
      return matchedTerms.length > 0 ? { evidenceId: entry.record.evidenceId, officialEvidenceId: entry.report?.officialEvidenceId ?? null, title: entry.record.metadata?.title ?? entry.record.content, matchedTerms, basis: entry.basis, excerpts } : null;
    }).filter(Boolean);
    const bodyVerifiedCount = entries.filter((entry) => entry.report).length;
    const pendingCount = entries.filter((entry) => !entry.report && entry.record.status !== "VERIFIED").length;
    const limitedCount = entries.filter((entry) => !entry.report && entry.record.status === "VERIFIED" && ![VERIFICATION_SCOPE.GENERAL, VERIFICATION_SCOPE.FULL_CONTENT, VERIFICATION_SCOPE.OFFICIAL_DISCLOSURE_CONTENT].includes(entry.record.verification?.verificationScope)).length;
    const bodyEvidenceIds = [...new Set(entries.map((entry) => entry.report?.officialEvidenceId).filter(Boolean))];
    return createAgentReport({
      agentId: this.agentId,
      symbol,
      status: records.length === 0 ? "NO_DATA" : pendingCount > 0 ? "PENDING_VERIFICATION" : limitedCount > 0 ? "LIMITED_VERIFICATION" : "READY",
      asOf: records[0]?.publishedAt ?? this.clock(),
      evidenceIds: [...records.map((record) => record.evidenceId), ...bodyEvidenceIds],
      facts: { announcementCount: records.length, bodyVerifiedCount, titleOnlyCount: records.length - bodyVerifiedCount, riskFlags: flagged(RISK_TERMS, "risk"), eventFlags: flagged(EVENT_TERMS, "event") },
      warnings: records.length === 0
        ? ["no_disclosure_evidence"]
        : [
            ...(pendingCount > 0 ? [`${pendingCount}_disclosures_pending_verification`] : []),
            ...(limitedCount > 0 ? [`${limitedCount}_disclosures_verified_by_listing_only`] : []),
            ...(records.length - bodyVerifiedCount > 0 ? [`${records.length - bodyVerifiedCount}_disclosures_without_body_verification`] : [])
          ],
      uncertainty: ["body terms and excerpts are extracted mentions, not automatic positive or negative conclusions", "title-only items require original PDF body verification"],
      clock: this.clock
    });
  }
}

export { DisclosureAnalysisAgent, EVENT_CONTEXT_PATTERNS, RISK_CONTEXT_PATTERNS, contextSupportsTerm };
