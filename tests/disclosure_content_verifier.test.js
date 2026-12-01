import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { OfficialDisclosureContentVerifier, disclosureTitleIdentityVariants, extractDisclosureMentions } from "../data/disclosure_content_verifier.js";
import { EvidenceRegistry, VERIFICATION_SCOPE } from "../data/evidence.js";
import { AuditLog } from "../governance/audit_log.js";

class MemoryStore {
  constructor(value = []) { this.value = structuredClone(value); }
  read() { return structuredClone(this.value); }
  write(value) { this.value = structuredClone(value); }
}

function fixture({ text = "上海浦东发展银行股份有限公司 证券代码：600000 关于回购股份进展公告 公司已累计回购人民币1.25亿元，占总股本0.30%。2026年10月20日，本次回购仍在实施期限内。公司将严格按照相关法律法规履行信息披露义务，敬请投资者注意投资风险。", officialTitle = "关于回购股份进展公告", companyName = "上海浦东发展银行股份有限公司" } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "quant-disclosure-content-"));
  const clock = () => new Date("2026-10-21T00:00:00Z");
  const evidence = new EvidenceRegistry(clock);
  const aggregated = evidence.ingest({ sourceId: "eastmoney", sourceType: "AGGREGATED_DISCLOSURE", canonicalUrl: "https://example.test/a", publishedAt: "2026-10-20T00:00:00Z", collectedAt: "2026-10-20T01:00:00Z", content: "浦发银行:关于回购股份进展公告", symbol: "600000", metadata: { title: "浦发银行:关于回购股份进展公告" } });
  const official = evidence.ingest({ sourceId: "sse", sourceType: "EXCHANGE_DISCLOSURE", canonicalUrl: "https://www.sse.com.cn/a.pdf", publishedAt: "2026-10-20T00:00:00Z", collectedAt: "2026-10-20T01:00:00Z", content: officialTitle, symbol: "600000", metadata: { title: officialTitle, companyName } });
  const textPath = path.join(root, "report.txt");
  fs.writeFileSync(textPath, text, "utf8");
  const extractionEntry = { sourceEvidenceId: official.evidenceId, documentSha256: "a".repeat(64), textSha256: createHash("sha256").update(text).digest("hex"), relativePath: "report.txt", status: "COMPLETE", extractionScope: "TEXT_LAYER_ONLY", pageCount: 1, pagesWithText: 1 };
  const store = new MemoryStore();
  const audit = new AuditLog(clock);
  const verifier = new OfficialDisclosureContentVerifier({ projectRoot: root, evidenceRegistry: evidence, store, auditLog: audit, clock });
  return { evidence, official, aggregated, extractionEntry, store, audit, verifier };
}

test("official disclosure body identity, coverage, and hash must pass before content verification", () => {
  const subject = fixture();
  const report = subject.verifier.verify({ officialEvidenceId: subject.official.evidenceId, extractionEntry: subject.extractionEntry });
  assert.equal(report.status, "MATCHED");
  assert.equal(report.evidenceUpdated, true);
  assert.deepEqual(report.linkedAggregatedEvidenceIds, [subject.aggregated.evidenceId]);
  assert.ok(report.mentions.eventTerms.includes("回购"));
  assert.ok(report.mentions.monetaryAmounts.includes("人民币1.25亿元"));
  assert.equal(subject.evidence.get(subject.official.evidenceId).verification.verificationScope, VERIFICATION_SCOPE.OFFICIAL_DISCLOSURE_CONTENT);
  assert.equal(subject.store.read().length, 1);
  assert.equal(subject.audit.query({ eventType: "OFFICIAL_DISCLOSURE_CONTENT_VERIFIED" }).length, 1);
});

test("title identity failure remains incomplete and does not upgrade evidence", () => {
  const subject = fixture({ text: "上海浦东发展银行股份有限公司 证券代码：600000 关于董事会会议的公告。本文仅记录董事会会议事项，不包含其他公告。" });
  const report = subject.verifier.verify({ officialEvidenceId: subject.official.evidenceId, extractionEntry: subject.extractionEntry });
  assert.equal(report.status, "INCOMPLETE");
  assert.equal(report.gates.titleIdentity, false);
  assert.equal(report.evidenceUpdated, false);
  assert.equal(subject.evidence.get(subject.official.evidenceId).status, "PENDING");
});

test("semantic extraction reports bounded mentions rather than conclusions", () => {
  const mentions = extractDisclosureMentions("公司收到监管处罚，涉及金额人民币100万元。2026年10月20日，公司称相关诉讼尚未终结，影响仍存在不确定性。");
  assert.deepEqual(mentions.riskTerms, ["处罚", "诉讼"]);
  assert.deepEqual(mentions.monetaryAmounts, ["人民币100万元"]);
  assert.equal(mentions.keyExcerpts.length, 2);
});

test("long sections retain context around every matched term", () => {
  const mentions = extractDisclosureMentions(`${"普通说明".repeat(80)}。公司决定终止重大资产重组项目并提示相关风险。`);
  const excerpt = mentions.keyExcerpts.find((entry) => entry.matchedTerms.includes("终止"));
  assert.ok(excerpt.text.includes("终止重大资产重组项目"));
});

test("title identity accepts a known issuer abbreviation before an exact announcement title", () => {
  assert.deepEqual(disclosureTitleIdentityVariants("兴业银行第十一届董事会第十七次会议决议公告", "兴业银行"), ["兴业银行第十一届董事会第十七次会议决议公告", "第十一届董事会第十七次会议决议公告"]);
  const subject = fixture({ officialTitle: "浦发银行第八届董事会第十七次会议决议公告", companyName: "浦发银行", text: "上海浦东发展银行股份有限公司 证券代码：600000 第八届董事会第十七次会议决议公告 本公司董事会审议通过相关议案，并保证公告内容真实、准确、完整，不存在重大遗漏。会议召集、召开及表决程序符合有关法律法规和公司章程的规定，相关决议合法有效，公司将依法持续履行信息披露义务。" });
  const report = subject.verifier.verify({ officialEvidenceId: subject.official.evidenceId, extractionEntry: subject.extractionEntry });
  assert.equal(report.status, "MATCHED");
});

test("title identity treats abbreviated and formal quarterly report names as equivalent", () => {
  assert.ok(disclosureTitleIdentityVariants("2026年三季度报告", "昆仑万维").includes("2026年第三季度报告"));
  const subject = fixture({ officialTitle: "2026年三季度报告", text: "上海浦东发展银行股份有限公司 证券代码：600000 2026年第三季度报告 本公司董事会及全体董事保证本报告内容真实、准确、完整，不存在虚假记载、误导性陈述或者重大遗漏。报告载明公司主要财务数据、经营情况及风险事项，并依法履行信息披露义务。" });
  const report = subject.verifier.verify({ officialEvidenceId: subject.official.evidenceId, extractionEntry: subject.extractionEntry });
  assert.equal(report.status, "MATCHED");
});
