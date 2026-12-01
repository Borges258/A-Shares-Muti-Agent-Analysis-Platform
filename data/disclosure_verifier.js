import { VERIFICATION_SCOPE } from "./evidence.js";

const STRONG_VERIFICATION_SCOPES = new Set([VERIFICATION_SCOPE.GENERAL, VERIFICATION_SCOPE.FULL_CONTENT, VERIFICATION_SCOPE.OFFICIAL_DISCLOSURE_CONTENT, VERIFICATION_SCOPE.FINANCIAL_NUMERIC_FIELDS]);

function hasStrongVerification(record) {
  return record?.status === "VERIFIED" && STRONG_VERIFICATION_SCOPES.has(record.verification?.verificationScope);
}

function normalizeDisclosureTitle(value) {
  const text = typeof value === "string" ? value.trim() : "";
  const withoutIssuerPrefix = text.includes(":") || text.includes("：") ? text.split(/[:：]/u).slice(1).join("") : text;
  return withoutIssuerPrefix.replace(/[\s\p{P}\p{S}]+/gu, "").toLowerCase();
}

function verifyDisclosureEvidence(evidenceRegistry, symbol) {
  const official = evidenceRegistry.list({ symbol, sourceType: "EXCHANGE_DISCLOSURE" });
  const aggregated = evidenceRegistry.list({ symbol, sourceType: "AGGREGATED_DISCLOSURE" });
  const verifiedOfficialIds = [];
  const verifiedAggregatedIds = [];
  const verifiedFinancialIds = [];
  for (const record of official) {
    if (hasStrongVerification(record)) {
      verifiedOfficialIds.push(record.evidenceId);
      continue;
    }
    const verified = evidenceRegistry.verify(record.evidenceId, {
      status: "VERIFIED",
      verifierRole: "OFFICIAL_EXCHANGE_SOURCE_ADAPTER",
      verificationScope: VERIFICATION_SCOPE.OFFICIAL_LISTING,
      verificationNote: "The disclosure title, issuer code, publication time, and PDF link were returned by an official exchange endpoint. PDF content was not semantically verified."
    });
    verifiedOfficialIds.push(verified.evidenceId);
  }
  for (const record of aggregated) {
    const normalized = normalizeDisclosureTitle(record.metadata?.title ?? record.content);
    const match = official.find((candidate) => normalizeDisclosureTitle(candidate.metadata?.title ?? candidate.content) === normalized);
    if (!match) continue;
    if (hasStrongVerification(record)) {
      verifiedAggregatedIds.push(record.evidenceId);
      continue;
    }
    const verified = evidenceRegistry.verify(record.evidenceId, {
      status: "VERIFIED",
      verifierRole: "DISCLOSURE_CROSS_VERIFIER",
      verificationScope: VERIFICATION_SCOPE.DISCLOSURE_LISTING_MATCH,
      verificationNote: "Aggregated disclosure title and issuer code exactly matched an official exchange disclosure listing. PDF content was not semantically verified.",
      independentEvidenceIds: [match.evidenceId]
    });
    verifiedAggregatedIds.push(verified.evidenceId);
  }
  const financial = evidenceRegistry.list({ symbol, sourceType: "FINANCIAL_REPORT" });
  const reportTypeTerms = { 年报: ["年度报告"], 一季报: ["第一季度报告", "一季度报告"], 中报: ["半年度报告", "中期报告"], 三季报: ["第三季度报告", "三季度报告"] };
  for (const record of financial) {
    const year = String(record.metadata?.reportDate ?? "").slice(0, 4);
    const terms = reportTypeTerms[record.metadata?.reportType] ?? [];
    const match = official.find((candidate) => {
      const title = normalizeDisclosureTitle(candidate.metadata?.title ?? candidate.content);
      return year && title.includes(year) && terms.some((term) => title.includes(normalizeDisclosureTitle(term)));
    });
    if (!match) continue;
    if (hasStrongVerification(record)) {
      verifiedFinancialIds.push(record.evidenceId);
      continue;
    }
    const verified = evidenceRegistry.verify(record.evidenceId, {
      status: "VERIFIED",
      verifierRole: "FINANCIAL_REPORT_CROSS_VERIFIER",
      verificationScope: VERIFICATION_SCOPE.FINANCIAL_REPORT_EXISTENCE,
      verificationNote: "Aggregated financial summary matched the issuer, reporting year, and report type of an official exchange disclosure listing. Numeric summary fields were not reconciled against the PDF body.",
      independentEvidenceIds: [match.evidenceId]
    });
    verifiedFinancialIds.push(verified.evidenceId);
  }
  return { officialCount: official.length, aggregatedCount: aggregated.length, financialCount: financial.length, verifiedOfficialIds, verifiedAggregatedIds, verifiedFinancialIds };
}

export { STRONG_VERIFICATION_SCOPES, hasStrongVerification, normalizeDisclosureTitle, verifyDisclosureEvidence };
