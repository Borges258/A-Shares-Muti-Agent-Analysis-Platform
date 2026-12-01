import test from "node:test";
import assert from "node:assert/strict";
import { DisclosureAnalysisAgent } from "../agents/disclosure_agent.js";
import { VERIFICATION_SCOPE } from "../data/evidence.js";

class MemoryStore {
  constructor(value = []) { this.value = structuredClone(value); }
  read() { return structuredClone(this.value); }
}

function disclosure(evidenceId, title, verificationScope = VERIFICATION_SCOPE.DISCLOSURE_LISTING_MATCH) {
  return { evidenceId, symbol: "600000", sourceType: "AGGREGATED_DISCLOSURE", status: "VERIFIED", verification: { verificationScope }, publishedAt: "2026-10-20T00:00:00Z", content: title, metadata: { title } };
}

test("disclosure agent uses verified PDF body excerpts and labels their basis", () => {
  const evidence = [disclosure("a1", "浦发银行:关于回购股份进展公告")];
  const contentVerificationStore = new MemoryStore([{
    status: "MATCHED",
    officialEvidenceId: "o1",
    linkedAggregatedEvidenceIds: ["a1"],
    mentions: {
      eventTerms: ["回购"],
      riskTerms: ["风险提示"],
      keyExcerpts: [
        { text: "公司已累计回购公司股份，支付金额人民币1.25亿元。", matchedTerms: ["回购"], contextHash: "h1" },
        { text: "风险提示：敬请投资者注意投资风险。", matchedTerms: ["风险提示"], contextHash: "h2" }
      ]
    }
  }]);
  const report = new DisclosureAnalysisAgent({ contentVerificationStore }).analyze({ symbol: "600000", evidence });
  assert.equal(report.status, "READY");
  assert.equal(report.facts.bodyVerifiedCount, 1);
  assert.equal(report.facts.titleOnlyCount, 0);
  assert.equal(report.facts.eventFlags[0].basis, "OFFICIAL_PDF_BODY");
  assert.equal(report.facts.riskFlags[0].officialEvidenceId, "o1");
  assert.ok(report.evidenceIds.includes("o1"));
});

test("listing-only disclosure stays limited and exposes title-only basis", () => {
  const evidence = [disclosure("a1", "浦发银行:关于回购股份进展公告")];
  const report = new DisclosureAnalysisAgent({ contentVerificationStore: new MemoryStore() }).analyze({ symbol: "600000", evidence });
  assert.equal(report.status, "LIMITED_VERIFICATION");
  assert.equal(report.facts.bodyVerifiedCount, 0);
  assert.equal(report.facts.eventFlags[0].basis, "TITLE_ONLY");
  assert.ok(report.warnings.includes("1_disclosures_without_body_verification"));
});

test("bank repo accounting terms are not classified as a corporate share buyback", () => {
  const evidence = [disclosure("a1", "浦发银行:2026年第三季度报告")];
  const contentVerificationStore = new MemoryStore([{
    status: "MATCHED",
    verifiedAt: "2026-10-21T00:00:00Z",
    officialEvidenceId: "o1",
    linkedAggregatedEvidenceIds: ["a1"],
    mentions: {
      eventTerms: ["回购"],
      riskTerms: ["终止"],
      keyExcerpts: [
        { text: "卖出回购金融资产款223,120百万元，卖出回购债券减少。", matchedTerms: ["回购"], contextHash: "h1" },
        { text: "终止确认金融资产产生的利得。", matchedTerms: ["终止"], contextHash: "h2" }
      ]
    }
  }]);
  const report = new DisclosureAnalysisAgent({ contentVerificationStore }).analyze({ symbol: "600000", evidence });
  assert.deepEqual(report.facts.eventFlags, []);
  assert.deepEqual(report.facts.riskFlags, []);
});
