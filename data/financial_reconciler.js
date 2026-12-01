import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { EVIDENCE_STATUS, VERIFICATION_SCOPE } from "./evidence.js";
import { normalizeDisclosureTitle } from "./disclosure_verifier.js";

const RECONCILIATION_VERSION = "1.3.0";
const CURRENCY_SCALES = Object.freeze({ 元: 1, 千元: 1000, 万元: 10000, 百万元: 1000000, 亿元: 100000000 });
const FIELD_RULES = Object.freeze({
  operatingRevenue: { kind: "currency", labels: ["营业收入"] },
  netProfit: {
    kind: "currency",
    labels: ["归属于母公司股东的净利润", "归属于上市公司股东的净利润", "归属于本行股东的净利润"],
    fragmentedLabels: [
      { prefix: "归属于母公司股东的净", suffix: "利润", label: "归属于母公司股东的净利润" },
      { prefix: "归属于母公司股东的净利", suffix: "润", label: "归属于母公司股东的净利润" },
      { prefix: "归属于上市公司股东的净", suffix: "利润", label: "归属于上市公司股东的净利润" },
      { prefix: "归属于上市公司股东的净利", suffix: "润", label: "归属于上市公司股东的净利润" },
      { prefix: "归属于上市公司股东的", suffix: "净利润", label: "归属于上市公司股东的净利润" },
      { prefix: "归属于上市公司股东", suffix: "的净利润", label: "归属于上市公司股东的净利润" },
      { prefix: "归属于上市公", suffix: "润", label: "归属于上市公司股东的净利润" },
      { prefix: "归属于本行股东的净", suffix: "利润", label: "归属于本行股东的净利润" }
    ]
  },
  revenueGrowth: { kind: "ratio", directional: true, labels: ["营业收入"] },
  netProfitGrowth: {
    kind: "ratio",
    directional: true,
    labels: ["归属于母公司股东的净利润", "归属于上市公司股东的净利润", "归属于本行股东的净利润"],
    fragmentedLabels: [
      { prefix: "归属于母公司股东的净", suffix: "利润", label: "归属于母公司股东的净利润" },
      { prefix: "归属于母公司股东的净利", suffix: "润", label: "归属于母公司股东的净利润" },
      { prefix: "归属于上市公司股东的净", suffix: "利润", label: "归属于上市公司股东的净利润" },
      { prefix: "归属于上市公司股东的净利", suffix: "润", label: "归属于上市公司股东的净利润" },
      { prefix: "归属于上市公司股东的", suffix: "净利润", label: "归属于上市公司股东的净利润" },
      { prefix: "归属于上市公司股东", suffix: "的净利润", label: "归属于上市公司股东的净利润" },
      { prefix: "归属于上市公", suffix: "润", label: "归属于上市公司股东的净利润" },
      { prefix: "归属于本行股东的净", suffix: "利润", label: "归属于本行股东的净利润" }
    ]
  },
  roe: {
    kind: "ratio",
    labels: ["加权平均净资产收益率"],
    fragmentedLabels: [
      { prefix: "加权平均净资产收益", suffix: "率", label: "加权平均净资产收益率" },
      { prefix: "加权平均净资", suffix: "产收益率", label: "加权平均净资产收益率" }
    ]
  },
  debtRatio: { kind: "ratio", labels: ["资产负债率"] },
  operatingCashFlow: { kind: "currency", labels: ["经营活动产生的现金流量净额", "经营活动产生的现金净流出", "经营活动产生的现金净额"] },
  totalAssets: { kind: "currency", labels: ["总资产", "资产总计"] },
  totalLiabilities: { kind: "currency", labels: ["总负债", "负债合计"] }
});
const REQUIRED_FIELDS = Object.freeze(["operatingRevenue", "netProfit", "revenueGrowth", "netProfitGrowth", "roe", "debtRatio", "operatingCashFlow"]);

class FinancialReconciliationError extends Error {
  constructor(message) {
    super(message);
    this.name = "FinancialReconciliationError";
  }
}

function normalizeFinancialText(value) {
  return String(value ?? "").replace(/\s+/gu, " ").replace(/[，]/gu, ",").replace(/[％]/gu, "%").trim();
}

function parseNumericToken(token) {
  const normalized = token.replace(/,/gu, "");
  const negative = normalized.startsWith("-") || (normalized.startsWith("(") && normalized.endsWith(")"));
  const numeric = Number(normalized.replace(/[()]/gu, ""));
  return Number.isFinite(numeric) ? (negative ? -Math.abs(numeric) : numeric) : null;
}

function nearestDeclaredUnit(text, labelIndex) {
  const prefix = text.slice(Math.max(0, labelIndex - 6000), labelIndex);
  const matches = [...prefix.matchAll(/单位\s*(?:[:：]|为)?\s*(?:人民币)?\s*(亿元|百万元|万元|千元|元)/gu)];
  return matches.at(-1)?.[1] ?? null;
}

function flexibleLabelPattern(label) {
  const escaped = [...label].map((character) => character.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&"));
  return new RegExp(escaped.join("\\s*"), "gu");
}

function fieldLabelContexts(text, rule) {
  const contexts = [];
  const seen = new Set();
  for (const label of rule.labels) {
    for (const labelMatch of text.matchAll(flexibleLabelPattern(label))) {
      const labelEnd = labelMatch.index + labelMatch[0].length;
      const key = `${labelMatch.index}:${labelEnd}:${label}`;
      if (seen.has(key)) continue;
      seen.add(key);
      contexts.push({ label, labelIndex: labelMatch.index, contextStart: labelEnd });
    }
  }
  for (const fragmented of rule.fragmentedLabels ?? []) {
    for (const prefixMatch of text.matchAll(flexibleLabelPattern(fragmented.prefix))) {
      const prefixEnd = prefixMatch.index + prefixMatch[0].length;
      const tail = text.slice(prefixEnd, prefixEnd + 180);
      const suffixMatch = [...tail.matchAll(flexibleLabelPattern(fragmented.suffix))][0];
      if (!suffixMatch || suffixMatch.index > 140) continue;
      const gap = tail.slice(0, suffixMatch.index);
      const expectedMiddle = fragmented.label.slice(fragmented.prefix.length, fragmented.label.length - fragmented.suffix.length).replace(/[^\p{Script=Han}]/gu, "");
      const actualMiddle = (gap.match(/\p{Script=Han}/gu) ?? []).join("");
      if (!/\d/u.test(gap) || actualMiddle !== expectedMiddle) continue;
      const labelEnd = prefixEnd + suffixMatch.index + suffixMatch[0].length;
      const key = `${prefixMatch.index}:${labelEnd}:${fragmented.label}`;
      if (seen.has(key)) continue;
      seen.add(key);
      contexts.push({ label: fragmented.label, labelIndex: prefixMatch.index, contextStart: prefixEnd, fragmented: true });
    }
  }
  return contexts;
}

function isReportYearToken(token, followingText) {
  const normalized = token.replace(/[,()]/gu, "").replace(/^-+/u, "");
  if (!/^\d{4}$/u.test(normalized) || /%/u.test(followingText.slice(0, 2))) return false;
  const value = Number(normalized);
  return value >= 1900 && value <= 2100;
}

function candidateTolerance(expected, rule, scale, token) {
  const normalized = token.replace(/[,()]/gu, "").replace(/^-+/u, "");
  const decimalPlaces = normalized.includes(".") ? normalized.split(".")[1].length : 0;
  const displayResolution = (scale ?? 1) * (10 ** -decimalPlaces);
  return Math.max(displayResolution / 2, rule.kind === "currency" ? 1 : 0.000001, Math.abs(expected) * 1e-12);
}

function reconcileField(text, field, expected) {
  const rule = FIELD_RULES[field];
  if (!Number.isFinite(expected)) return { field, status: "UNRESOLVED", expected: expected ?? null, reason: "expected_value_missing", candidates: [] };
  const candidates = [];
  let labelFound = false;
  for (const labelContext of fieldLabelContexts(text, rule)) {
    const { label, labelIndex, contextStart } = labelContext;
    labelFound = true;
    const inheritedUnit = rule.kind === "currency" ? nearestDeclaredUnit(text, labelIndex) : null;
    const context = text.slice(contextStart, contextStart + 360);
    const numberPattern = /(\(?-?\d[\d,]*(?:\.\d+)?\)?)\s*(亿元|百万元|万元|千元|元)?/gu;
    for (const match of context.matchAll(numberPattern)) {
      if (rule.kind === "ratio" && isReportYearToken(match[1], context.slice(match.index + match[0].length))) continue;
      let parsed = parseNumericToken(match[1]);
      if (!Number.isFinite(parsed)) continue;
      const directionContext = context.slice(Math.max(0, match.index - 16), match.index);
      if (rule.directional && /下降|减少|下滑/u.test(directionContext)) parsed = -Math.abs(parsed);
      if (label.includes("净流出")) parsed = -Math.abs(parsed);
      const unit = rule.kind === "currency" ? (match[2] ?? inheritedUnit) : "%";
      if (rule.kind === "currency" && !unit) continue;
      const scale = rule.kind === "currency" ? CURRENCY_SCALES[unit] : 1;
      const value = parsed * scale;
      const difference = Math.abs(value - expected);
      const tolerance = candidateTolerance(expected, rule, scale, match[1]);
      candidates.push({ label, token: match[1], unit, scale, value, difference, tolerance, matched: difference <= tolerance, offset: contextStart + match.index, fragmentedLabel: labelContext.fragmented === true });
    }
  }
  const matched = candidates.filter((candidate) => candidate.matched).sort((left, right) => left.difference - right.difference || left.tolerance - right.tolerance || left.offset - right.offset)[0] ?? null;
  if (matched) {
    const snippetStart = Math.max(0, matched.offset - 80);
    const snippet = text.slice(snippetStart, matched.offset + 160);
    return { field, status: "MATCHED", expected, matchedValue: matched.value, difference: matched.difference, tolerance: matched.tolerance, label: matched.label, token: matched.token, unit: matched.unit, contextHash: createHash("sha256").update(snippet).digest("hex"), contextSnippet: snippet, candidateCount: candidates.length };
  }
  const nearest = candidates.sort((left, right) => left.difference - right.difference)[0] ?? null;
  return { field, status: labelFound && candidates.length > 0 ? "MISMATCH" : "UNRESOLVED", expected, reason: !labelFound ? "label_not_found" : candidates.length === 0 ? "no_unit_qualified_numeric_candidate" : "no_candidate_within_tolerance", nearestCandidate: nearest ? { value: nearest.value, difference: nearest.difference, tolerance: nearest.tolerance, label: nearest.label, token: nearest.token, unit: nearest.unit } : null, candidateCount: candidates.length };
}

function reportPeriodMonths(metadata = {}) {
  return { 一季报: 3, 中报: 6, 三季报: 9, 年报: 12 }[metadata.reportType] ?? null;
}

function reconcileRoe(text, expected, metadata = {}) {
  const direct = reconcileField(text, "roe", expected);
  if (direct.status === "MATCHED" || !Number.isFinite(expected)) return direct;
  const months = reportPeriodMonths(metadata);
  const explicitlyAnnualized = /加权平均净资产收益率.{0,260}以年化形式列示/u.test(text);
  if (!months || months >= 12 || !explicitlyAnnualized) return direct;
  const officialAnnualizedExpected = expected * 12 / months;
  const annualized = reconcileField(text, "roe", officialAnnualizedExpected);
  if (annualized.status !== "MATCHED") return direct;
  const factor = months / 12;
  const normalizedValue = annualized.matchedValue * factor;
  return {
    ...annualized,
    expected,
    matchedValue: normalizedValue,
    officialMatchedValue: annualized.matchedValue,
    difference: Math.abs(normalizedValue - expected),
    tolerance: annualized.tolerance * factor,
    normalization: {
      kind: "OFFICIAL_ANNUALIZED_ROE_TO_CUMULATIVE_PERIOD",
      periodMonths: months,
      factor,
      sourceStatement: "以年化形式列示"
    }
  };
}

function reconcileDerivedDebtRatio(text, expected, raw = {}) {
  if (![expected, raw?.LIABILITY, raw?.TOTAL_ASSETS_PK].every(Number.isFinite)) return { field: "debtRatio", status: "UNRESOLVED", expected: expected ?? null, reason: "official_ratio_label_and_aggregated_components_missing", candidates: [] };
  const liabilities = reconcileField(text, "totalLiabilities", raw.LIABILITY);
  const assets = reconcileField(text, "totalAssets", raw.TOTAL_ASSETS_PK);
  if (liabilities.status !== "MATCHED" || assets.status !== "MATCHED") {
    return { field: "debtRatio", status: liabilities.status === "MISMATCH" || assets.status === "MISMATCH" ? "MISMATCH" : "UNRESOLVED", expected, reason: "debt_ratio_components_not_reconciled", components: { liabilities, assets } };
  }
  const matchedValue = liabilities.matchedValue / assets.matchedValue * 100;
  const difference = Math.abs(matchedValue - expected);
  const tolerance = 0.005;
  return { field: "debtRatio", status: difference <= tolerance ? "MATCHED" : "MISMATCH", expected, matchedValue, difference, tolerance, derivation: "official_total_liabilities_divided_by_official_total_assets", components: { liabilities: liabilities.matchedValue, assets: assets.matchedValue } };
}

function officialReportMatchesFinancial(financialEvidence, officialEvidence) {
  if (financialEvidence?.symbol !== officialEvidence?.symbol || officialEvidence?.sourceType !== "EXCHANGE_DISCLOSURE") return false;
  const year = String(financialEvidence.metadata?.reportDate ?? "").slice(0, 4);
  const terms = { 年报: ["年度报告"], 一季报: ["第一季度报告", "一季度报告"], 中报: ["半年度报告", "中期报告"], 三季报: ["第三季度报告", "三季度报告"] }[financialEvidence.metadata?.reportType] ?? [];
  const title = normalizeDisclosureTitle(officialEvidence.metadata?.title ?? officialEvidence.content);
  if (/披露提示|提示性公告/u.test(title)) return false;
  return Boolean(year && title.includes(year) && terms.some((term) => title.includes(normalizeDisclosureTitle(term))));
}

class FinancialReportReconciler {
  constructor({ projectRoot, evidenceRegistry, store, auditLog, clock = () => new Date() } = {}) {
    if (!projectRoot || !evidenceRegistry || !store || !auditLog || typeof auditLog.append !== "function") throw new FinancialReconciliationError("projectRoot, evidenceRegistry, store, and auditLog are required");
    this.projectRoot = path.resolve(projectRoot);
    this.evidenceRegistry = evidenceRegistry;
    this.store = store;
    this.auditLog = auditLog;
    this.clock = clock;
    if (!Array.isArray(store.read())) throw new FinancialReconciliationError("Financial reconciliation store must contain an array");
  }

  reconcile({ financialEvidenceId, officialEvidenceId, extractionEntry }) {
    const financialEvidence = this.evidenceRegistry.get(financialEvidenceId);
    const officialEvidence = this.evidenceRegistry.get(officialEvidenceId);
    if (!financialEvidence || financialEvidence.sourceType !== "FINANCIAL_REPORT") throw new FinancialReconciliationError("A financial report evidence record is required");
    if (!officialEvidence || !officialReportMatchesFinancial(financialEvidence, officialEvidence)) throw new FinancialReconciliationError("Official evidence does not match the financial report year, type, and symbol");
    if (extractionEntry?.sourceEvidenceId !== officialEvidenceId || extractionEntry?.status !== "COMPLETE" || extractionEntry?.extractionScope !== "TEXT_LAYER_ONLY") throw new FinancialReconciliationError("A complete text-layer extraction for the official evidence is required");
    const textPath = path.resolve(this.projectRoot, extractionEntry.relativePath ?? "");
    const relative = path.relative(this.projectRoot, textPath);
    if (relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative) || !fs.existsSync(textPath)) throw new FinancialReconciliationError("Extracted official text must exist inside the project directory");
    const rawText = fs.readFileSync(textPath, "utf8");
    const textHash = createHash("sha256").update(rawText).digest("hex");
    if (textHash !== extractionEntry.textSha256) throw new FinancialReconciliationError("Extracted official text hash does not match its manifest");
    const text = normalizeFinancialText(rawText);
    const fields = REQUIRED_FIELDS.map((field) => {
      const direct = field === "roe"
        ? reconcileRoe(text, financialEvidence.metadata?.[field], financialEvidence.metadata)
        : reconcileField(text, field, financialEvidence.metadata?.[field]);
      return field === "debtRatio" && direct.status !== "MATCHED" ? reconcileDerivedDebtRatio(text, financialEvidence.metadata?.debtRatio, financialEvidence.metadata?.raw) : direct;
    });
    const mismatchCount = fields.filter((field) => field.status === "MISMATCH").length;
    const unresolvedCount = fields.filter((field) => field.status === "UNRESOLVED").length;
    const matchedCount = fields.filter((field) => field.status === "MATCHED").length;
    const status = mismatchCount > 0 ? "MISMATCH" : unresolvedCount > 0 ? "INCOMPLETE" : "MATCHED";
    const report = {
      reconciliationId: randomUUID(),
      reconciliationVersion: RECONCILIATION_VERSION,
      financialEvidenceId,
      officialEvidenceId,
      documentSha256: extractionEntry.documentSha256,
      textSha256: extractionEntry.textSha256,
      status,
      requiredFields: [...REQUIRED_FIELDS],
      matchedCount,
      mismatchCount,
      unresolvedCount,
      fields,
      evidenceUpdated: false,
      reconciledAt: this.clock().toISOString()
    };
    this.#persist(report);
    if (status === "MATCHED") {
      this.evidenceRegistry.verify(financialEvidenceId, {
        status: EVIDENCE_STATUS.VERIFIED,
        verifierRole: "OFFICIAL_PDF_NUMERIC_RECONCILER",
        verificationScope: VERIFICATION_SCOPE.FINANCIAL_NUMERIC_FIELDS,
        verificationNote: `All required financial fields matched official PDF ${extractionEntry.documentSha256} using reconciliation ${RECONCILIATION_VERSION}.`,
        independentEvidenceIds: [officialEvidenceId]
      });
      report.evidenceUpdated = true;
      this.#persist(report);
    }
    this.auditLog.append({
      eventType: "FINANCIAL_REPORT_RECONCILED",
      actorRole: "DATA_VERIFICATION_SYSTEM",
      entityType: "FINANCIAL_EVIDENCE",
      entityId: financialEvidenceId,
      payload: { reconciliationId: report.reconciliationId, reconciliationVersion: report.reconciliationVersion, officialEvidenceId, documentSha256: report.documentSha256, textSha256: report.textSha256, status: report.status, matchedCount, mismatchCount, unresolvedCount, evidenceUpdated: report.evidenceUpdated }
    });
    return structuredClone(report);
  }

  #persist(report) {
    const history = this.store.read();
    const updated = history.filter((entry) => !(entry.financialEvidenceId === report.financialEvidenceId && entry.documentSha256 === report.documentSha256 && entry.reconciliationVersion === report.reconciliationVersion));
    this.store.write([...updated, report]);
  }
}

export { CURRENCY_SCALES, FIELD_RULES, FinancialReconciliationError, FinancialReportReconciler, RECONCILIATION_VERSION, REQUIRED_FIELDS, normalizeFinancialText, officialReportMatchesFinancial, parseNumericToken, reconcileDerivedDebtRatio, reconcileField, reconcileRoe, reportPeriodMonths };
