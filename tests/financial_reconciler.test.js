import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { EvidenceRegistry, VERIFICATION_SCOPE } from "../data/evidence.js";
import { FinancialReportReconciler } from "../data/financial_reconciler.js";
import { reconcileDerivedDebtRatio, reconcileField, reconcileRoe } from "../data/financial_reconciler.js";
import { AuditLog } from "../governance/audit_log.js";

class MemoryStore {
  constructor(value = []) { this.value = structuredClone(value); }
  read() { return structuredClone(this.value); }
  write(value) { this.value = structuredClone(value); }
}

const clock = () => new Date("2026-11-12T00:00:00Z");

function fixture({ revenue = 161582000000 } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "quant-reconcile-"));
  const evidence = new EvidenceRegistry(clock);
  const official = evidence.ingest({ sourceId: "cninfo", sourceType: "EXCHANGE_DISCLOSURE", canonicalUrl: "https://static.cninfo.com.cn/report.pdf", publishedAt: "2026-10-30T00:00:00Z", collectedAt: "2026-11-01T00:00:00Z", content: "兴业银行2026年第三季度报告", symbol: "601166", metadata: { title: "兴业银行2026年第三季度报告" } });
  const financial = evidence.ingest({ sourceId: "eastmoney", sourceType: "FINANCIAL_REPORT", canonicalUrl: "https://example.test/finance", publishedAt: "2026-10-30T00:00:00Z", collectedAt: "2026-11-01T00:00:00Z", content: "兴业银行2026三季报", symbol: "601166", metadata: { reportDate: "2026-09-30", reportType: "三季报", operatingRevenue: revenue, netProfit: 60691000000, revenueGrowth: 0.215835369711, netProfitGrowth: -3.791829811518, roe: 7.07, debtRatio: 91.3395465716, operatingCashFlow: -327214000000 } });
  evidence.verify(financial.evidenceId, { status: "VERIFIED", verifierRole: "EXISTENCE", verificationNote: "listing match only", verificationScope: VERIFICATION_SCOPE.FINANCIAL_REPORT_EXISTENCE, independentEvidenceIds: [official.evidenceId] });
  const text = "单位：人民币百万元 营业收入 51,405 1.24 161,582 0.22 归属于母公司股东的净利润 19,560 (1.92) 60,691 (3.79) 加权平均净资产收益率 2.26 7.07 资产负债率 91.34 经营活动产生的现金流量净额 (327,214)";
  const textPath = path.join(root, "report.txt");
  fs.writeFileSync(textPath, text, "utf8");
  const extractionEntry = { sourceEvidenceId: official.evidenceId, documentSha256: "b".repeat(64), textSha256: createHash("sha256").update(text).digest("hex"), relativePath: "report.txt", status: "COMPLETE", extractionScope: "TEXT_LAYER_ONLY" };
  const store = new MemoryStore();
  const audit = new AuditLog(clock);
  const reconciler = new FinancialReportReconciler({ projectRoot: root, evidenceRegistry: evidence, store, auditLog: audit, clock });
  return { evidence, official, financial, extractionEntry, reconciler, store, audit };
}

test("all seven financial fields must match before evidence receives numeric verification", () => {
  const subject = fixture();
  const report = subject.reconciler.reconcile({ financialEvidenceId: subject.financial.evidenceId, officialEvidenceId: subject.official.evidenceId, extractionEntry: subject.extractionEntry });
  assert.equal(report.status, "MATCHED");
  assert.equal(report.matchedCount, 7);
  assert.equal(report.evidenceUpdated, true);
  assert.ok(report.fields.every((field) => field.status === "MATCHED"));
  assert.equal(subject.evidence.get(subject.financial.evidenceId).verification.verificationScope, VERIFICATION_SCOPE.FINANCIAL_NUMERIC_FIELDS);
  assert.equal(subject.store.read().length, 1);
  assert.equal(subject.audit.query({ eventType: "FINANCIAL_REPORT_RECONCILED" }).length, 1);
});

test("a numeric mismatch remains auditable and cannot upgrade financial evidence", () => {
  const subject = fixture({ revenue: 999000000000 });
  const report = subject.reconciler.reconcile({ financialEvidenceId: subject.financial.evidenceId, officialEvidenceId: subject.official.evidenceId, extractionEntry: subject.extractionEntry });
  assert.equal(report.status, "MISMATCH");
  assert.equal(report.evidenceUpdated, false);
  assert.equal(report.fields.find((field) => field.field === "operatingRevenue").status, "MISMATCH");
  assert.equal(subject.evidence.get(subject.financial.evidenceId).verification.verificationScope, VERIFICATION_SCOPE.FINANCIAL_REPORT_EXISTENCE);
});

test("reconciler recognizes bank issuer profit labels and balance-sheet total labels", () => {
  const text = [
    "货币单位：人民币百万元",
    "营业收入 32,483 103,100",
    "归属于本行股东的净利润 13,490 39,186",
    "资产总计 5,952,354 5,925,777",
    "负债合计 5,395,653 5,374,593"
  ].join(" ");
  const profit = reconcileField(text, "netProfit", 39_186_000_000);
  const profitGrowth = reconcileField(`${text} 归属于本行股东的净利润 13,490 0.2% 39,186 2.2%`, "netProfitGrowth", 2.209238634289);
  const debtRatio = reconcileDerivedDebtRatio(text, 90.6473808513, { LIABILITY: 5_395_653_000_000, TOTAL_ASSETS_PK: 5_952_354_000_000 });
  assert.equal(profit.status, "MATCHED");
  assert.equal(profitGrowth.status, "MATCHED");
  assert.equal(debtRatio.status, "MATCHED");
});

test("reconciler retains a distant statement unit instead of selecting a rounded narrative value", () => {
  const filler = "项目说明 ".repeat(180);
  const text = `单位：元 ${filler} 1.归属于母公司股东的净利润（净亏损以“-”号填列） 427,931,473.73 203,783,889.44`;
  const result = reconcileField(text, "netProfit", 427_931_473.73);
  assert.equal(result.status, "MATCHED");
  assert.equal(result.matchedValue, 427_931_473.73);
  assert.equal(result.unit, "元");
});

test("reconciler reads values embedded inside wrapped financial-summary labels", () => {
  const bank = "单位：人民币百万元 归属于母公司股东的净 41,131 43,141 (4.66) 43,049 利润";
  const listedCompany = "单位：元 归属于上市公司股东的 1,128,330.51 -60.48% 5,910,762.02 2,246.41% 净利润（元）";
  const splitPossessive = "单位：元 归属于上市公司股东 238,535,350.45 276.24% 352,012,775.83 97.52% 的净利润（元）";
  const splitAfterNet = "单位：元 归属于上市公司股东的净 -25,377,297.45 -170.99 68,339,720.24 29.68 利润";
  const splitInsideProfit = "单位：元 归属于上市公司股东的净利 78,451,479.70 143,515,633.20 -45.34% 润（元）";
  const splitCompanyAndProfit = "单位：元 归属于上市公 219,282,557.88 188,553,020.00 189,479,971.47 2,511,571,644.24 32,865,590.54 98,620,321.45 司股东的净利 15.73% 2,446.71% 润（元）";

  assert.equal(reconcileField(bank, "netProfitGrowth", -4.659140956399).status, "MATCHED");
  assert.equal(reconcileField(listedCompany, "netProfit", 5_910_762.02).status, "MATCHED");
  assert.equal(reconcileField(listedCompany, "netProfitGrowth", 2246.41017599892).status, "MATCHED");
  assert.equal(reconcileField(splitPossessive, "netProfitGrowth", 97.516033203616).status, "MATCHED");
  assert.equal(reconcileField(splitAfterNet, "netProfit", 68_339_720.24).status, "MATCHED");
  assert.equal(reconcileField(splitAfterNet, "netProfitGrowth", 29.675446027705).status, "MATCHED");
  assert.equal(reconcileField(splitInsideProfit, "netProfitGrowth", -45.335934524518).status, "MATCHED");
  assert.equal(reconcileField(splitCompanyAndProfit, "netProfitGrowth", 2446.70802864231).status, "MATCHED");
});

test("reconciler reads ROE when the label is split around the value columns", () => {
  const text = "加权平均净资产收益 4.38% 3.06% 6.66% 2.95% 率";
  const result = reconcileField(text, "roe", 6.66);
  assert.equal(result.status, "MATCHED");
  assert.equal(result.matchedValue, 6.66);
  const splitInsideAsset = reconcileField("加权平均净资 1.59% 0.30% 1.57% 0.02% 19.92% 0.30% 0.80% 19.12% 产收益率", "roe", 19.92);
  assert.equal(splitInsideAsset.status, "MATCHED");
});

test("reconciler normalizes explicitly annualized official ROE to the cumulative report period", () => {
  const text = "加权平均净资产收益率（%） 8.63 8.36 9.96 9.86 注：加权平均净资产收益率按照监管要求确定和计算，以年化形式列示。";
  const result = reconcileRoe(text, 7.47, { reportType: "三季报" });
  assert.equal(result.status, "MATCHED");
  assert.equal(result.officialMatchedValue, 9.96);
  assert.ok(Math.abs(result.matchedValue - 7.47) < 1e-12);
  assert.equal(result.normalization.kind, "OFFICIAL_ANNUALIZED_ROE_TO_CUMULATIVE_PERIOD");
  assert.equal(result.normalization.factor, 0.75);
});

test("reconciler does not treat a bare report year as a ratio candidate", () => {
  const result = reconcileField("归属于上市公司股东的净利润 报告年度 2026 年", "netProfitGrowth", 2246.41);
  assert.equal(result.status, "UNRESOLVED");
  assert.equal(result.candidateCount, 0);
});
