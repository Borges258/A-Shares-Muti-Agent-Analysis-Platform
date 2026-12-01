import test from "node:test";
import assert from "node:assert/strict";
import { EvidenceRegistry, VERIFICATION_SCOPE } from "../data/evidence.js";
import { NewsOfficialEventVerifier } from "../data/news_event_verifier.js";
import { AuditLog } from "../governance/audit_log.js";

class MemoryStore {
  constructor(value = []) { this.value = structuredClone(value); }
  read() { return structuredClone(this.value); }
  write(value) { this.value = structuredClone(value); }
}

const clock = () => new Date("2026-10-31T00:00:00Z");

test("news verifier confirms structured event existence without making news trade-usable", () => {
  const evidence = new EvidenceRegistry(clock);
  const official = evidence.ingest({ sourceId: "cninfo", sourceType: "EXCHANGE_DISCLOSURE", canonicalUrl: "https://static.cninfo.com.cn/q3.pdf", publishedAt: "2026-10-29T00:00:00Z", collectedAt: "2026-10-30T00:00:00Z", content: "兴业银行2026年第三季度报告", symbol: "601166", metadata: { title: "兴业银行2026年第三季度报告" } });
  evidence.verify(official.evidenceId, { status: "VERIFIED", verifierRole: "PDF", verificationNote: "body verified", verificationScope: VERIFICATION_SCOPE.OFFICIAL_DISCLOSURE_CONTENT });
  const news = evidence.ingest({ sourceId: "eastmoney-news", sourceType: "PUBLIC_FINANCE_NEWS", canonicalUrl: "https://finance.eastmoney.com/a.html", publishedAt: "2026-10-29T08:00:00Z", collectedAt: "2026-10-29T09:00:00Z", content: "兴业银行发布2026年三季报：营收增速转正", symbol: "601166", metadata: { title: "兴业银行发布2026年三季报：营收增速转正", linkedSymbols: [{ symbol: "601166", linkStrength: "HIGH" }] } });
  const store = new MemoryStore();
  const audit = new AuditLog(clock);
  const report = new NewsOfficialEventVerifier({ evidenceRegistry: evidence, store, auditLog: audit, clock }).verifySymbol("601166");
  assert.equal(report.summary.matched, 1);
  const verified = evidence.get(news.evidenceId);
  assert.equal(verified.verification.verificationScope, VERIFICATION_SCOPE.NEWS_OFFICIAL_EVENT_MATCH);
  assert.deepEqual(verified.verification.independentEvidenceIds, [official.evidenceId]);
  assert.equal(evidence.isUsable(news.evidenceId), false);
  assert.equal(store.read().length, 1);
  assert.equal(audit.query({ eventType: "NEWS_OFFICIAL_EVENT_VERIFICATION_COMPLETED" }).length, 1);
});

test("news verifier leaves unstructured or unmatched claims pending", () => {
  const evidence = new EvidenceRegistry(clock);
  const news = evidence.ingest({ sourceId: "eastmoney-news", sourceType: "PUBLIC_FINANCE_NEWS", canonicalUrl: "https://finance.eastmoney.com/b.html", publishedAt: "2026-10-29T08:00:00Z", collectedAt: "2026-10-29T09:00:00Z", content: "兴业银行未来利润有望大增", symbol: "601166", metadata: { title: "兴业银行未来利润有望大增" } });
  const report = new NewsOfficialEventVerifier({ evidenceRegistry: evidence, store: new MemoryStore(), auditLog: new AuditLog(clock), clock }).verifySymbol("601166");
  assert.equal(report.summary.selected, 0);
  assert.equal(evidence.get(news.evidenceId).status, "PENDING");
});
