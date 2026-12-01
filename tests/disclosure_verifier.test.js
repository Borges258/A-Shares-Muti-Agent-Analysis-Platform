import test from "node:test";
import assert from "node:assert/strict";
import { EvidenceRegistry } from "../data/evidence.js";
import { VERIFICATION_SCOPE } from "../data/evidence.js";
import { normalizeDisclosureTitle, verifyDisclosureEvidence } from "../data/disclosure_verifier.js";

test("disclosure verifier cross-checks exact issuer/title matches against official listings", () => {
  const registry = new EvidenceRegistry(() => new Date("2026-10-25T00:00:00Z"));
  const aggregated = registry.ingest({ sourceId: "eastmoney", sourceType: "AGGREGATED_DISCLOSURE", canonicalUrl: "https://example.test/a", publishedAt: "2026-10-20T00:00:00Z", collectedAt: "2026-10-20T01:00:00Z", content: "浦发银行:上海浦东发展银行股份有限公司关联交易公告", symbol: "600000", metadata: { title: "浦发银行:上海浦东发展银行股份有限公司关联交易公告" } });
  const official = registry.ingest({ sourceId: "sse", sourceType: "EXCHANGE_DISCLOSURE", canonicalUrl: "https://www.sse.com.cn/a.pdf", publishedAt: "2026-10-20T00:00:00Z", collectedAt: "2026-10-20T01:00:00Z", content: "上海浦东发展银行股份有限公司关联交易公告", symbol: "600000", metadata: { title: "上海浦东发展银行股份有限公司关联交易公告" } });
  const result = verifyDisclosureEvidence(registry, "600000");
  assert.equal(registry.get(official.evidenceId).status, "VERIFIED");
  assert.equal(registry.get(aggregated.evidenceId).status, "VERIFIED");
  assert.equal(registry.get(official.evidenceId).verification.verificationScope, VERIFICATION_SCOPE.OFFICIAL_LISTING);
  assert.equal(registry.get(aggregated.evidenceId).verification.verificationScope, VERIFICATION_SCOPE.DISCLOSURE_LISTING_MATCH);
  assert.deepEqual(result.verifiedAggregatedIds, [aggregated.evidenceId]);
  assert.equal(normalizeDisclosureTitle("浦发银行：关联交易公告"), "关联交易公告");
});

test("financial summary existence is verified by matching official report year and type", () => {
  const registry = new EvidenceRegistry(() => new Date("2026-10-25T00:00:00Z"));
  const financial = registry.ingest({ sourceId: "eastmoney", sourceType: "FINANCIAL_REPORT", canonicalUrl: "https://example.test/f", publishedAt: "2026-08-01T00:00:00Z", collectedAt: "2026-08-01T01:00:00Z", content: "公司 2026中报", symbol: "600000", metadata: { reportDate: "2026-06-30", reportType: "中报" } });
  registry.ingest({ sourceId: "sse", sourceType: "EXCHANGE_DISCLOSURE", canonicalUrl: "https://www.sse.com.cn/report.pdf", publishedAt: "2026-08-01T00:00:00Z", collectedAt: "2026-08-01T01:00:00Z", content: "上海浦东发展银行股份有限公司2026年半年度报告", symbol: "600000", metadata: { title: "上海浦东发展银行股份有限公司2026年半年度报告" } });
  const result = verifyDisclosureEvidence(registry, "600000");
  assert.deepEqual(result.verifiedFinancialIds, [financial.evidenceId]);
  assert.equal(registry.get(financial.evidenceId).status, "VERIFIED");
  assert.equal(registry.get(financial.evidenceId).verification.verificationScope, VERIFICATION_SCOPE.FINANCIAL_REPORT_EXISTENCE);
});

test("listing verification cannot downgrade completed PDF numeric reconciliation", () => {
  const registry = new EvidenceRegistry(() => new Date("2026-10-25T00:00:00Z"));
  const financial = registry.ingest({ sourceId: "eastmoney", sourceType: "FINANCIAL_REPORT", canonicalUrl: "https://example.test/f", publishedAt: "2026-08-01T00:00:00Z", collectedAt: "2026-08-01T01:00:00Z", content: "公司 2026中报", symbol: "600000", metadata: { reportDate: "2026-06-30", reportType: "中报" } });
  const official = registry.ingest({ sourceId: "sse", sourceType: "EXCHANGE_DISCLOSURE", canonicalUrl: "https://www.sse.com.cn/report.pdf", publishedAt: "2026-08-01T00:00:00Z", collectedAt: "2026-08-01T01:00:00Z", content: "上海浦东发展银行股份有限公司2026年半年度报告", symbol: "600000", metadata: { title: "上海浦东发展银行股份有限公司2026年半年度报告" } });
  registry.verify(financial.evidenceId, { status: "VERIFIED", verifierRole: "PDF_RECONCILER", verificationNote: "all numeric fields matched", verificationScope: VERIFICATION_SCOPE.FINANCIAL_NUMERIC_FIELDS, independentEvidenceIds: [official.evidenceId] });
  verifyDisclosureEvidence(registry, "600000");
  assert.equal(registry.get(financial.evidenceId).verification.verificationScope, VERIFICATION_SCOPE.FINANCIAL_NUMERIC_FIELDS);
  assert.equal(registry.get(financial.evidenceId).verification.verifierRole, "PDF_RECONCILER");
});
