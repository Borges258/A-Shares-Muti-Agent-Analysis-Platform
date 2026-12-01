import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { EVIDENCE_STATUS, VERIFICATION_SCOPE } from "./evidence.js";
import { normalizeDisclosureTitle } from "./disclosure_verifier.js";

const DISCLOSURE_CONTENT_VERSION = "1.3.0";
const EVENT_TERMS = Object.freeze(["业绩", "回购", "增持", "中标", "合同", "并购", "重组", "分红", "股权激励", "担保", "关联交易", "融资", "债券"]);
const RISK_TERMS = Object.freeze(["处罚", "立案", "诉讼", "仲裁", "风险提示", "终止", "退市", "减持", "亏损", "异常", "违约", "逾期", "监管措施"]);

class DisclosureContentVerificationError extends Error {
  constructor(message) {
    super(message);
    this.name = "DisclosureContentVerificationError";
  }
}

function normalizeBodyText(value) {
  return String(value ?? "").replace(/\u0000/gu, "").replace(/[\t\f\v]+/gu, " ").replace(/\r\n?/gu, "\n").replace(/[ ]{2,}/gu, " ").replace(/\n{3,}/gu, "\n\n").trim();
}

function compactForIdentity(value) {
  return normalizeBodyText(value).replace(/[\s\p{P}\p{S}]+/gu, "").toLowerCase();
}

function disclosureTitleIdentityVariants(title, companyName) {
  const normalizedTitle = normalizeDisclosureTitle(title);
  const normalizedCompanyName = compactForIdentity(companyName);
  const baseVariants = [normalizedTitle];
  if (normalizedCompanyName.length >= 2 && normalizedTitle.startsWith(normalizedCompanyName)) {
    const withoutIssuer = normalizedTitle.slice(normalizedCompanyName.length);
    if (withoutIssuer.length >= 4) baseVariants.push(withoutIssuer);
  }
  const variants = [...baseVariants];
  const reportAliases = [
    ["一季度报告", "第一季度报告"],
    ["三季度报告", "第三季度报告"],
    ["中期报告", "半年度报告"],
    ["年报", "年度报告"]
  ];
  for (const variant of baseVariants) {
    for (const [shortForm, formalForm] of reportAliases) {
      if (variant.includes(shortForm)) variants.push(variant.replace(shortForm, formalForm));
      if (variant.includes(formalForm)) variants.push(variant.replace(formalForm, shortForm));
    }
  }
  return [...new Set(variants.filter((value) => value.length >= 4))];
}

function boundedUniqueMatches(text, pattern, limit = 20) {
  return [...new Set([...text.matchAll(pattern)].map((match) => match[0].trim()))].slice(0, limit);
}

function extractKeyExcerpts(text, terms, limit = 12) {
  const segments = text.split(/(?<=[。！？；])|\n+/u).map((value) => value.trim()).filter((value) => value.length >= 8);
  const selected = [];
  for (const segment of segments) {
    const matchedTerms = terms.filter((term) => segment.includes(term));
    if (matchedTerms.length === 0 && !/\d[\d,.]*\s*(?:亿元|万元|元|%|％)/u.test(segment)) continue;
    const anchors = matchedTerms.length > 0 ? matchedTerms : [null];
    for (const anchor of anchors) {
      const anchorIndex = anchor ? segment.indexOf(anchor) : 0;
      const start = Math.max(0, anchorIndex - 100);
      const excerpt = segment.slice(start, start + 240);
      const visibleTerms = terms.filter((term) => excerpt.includes(term));
      const hash = createHash("sha256").update(excerpt).digest("hex");
      if (selected.some((entry) => entry.contextHash === hash)) continue;
      selected.push({ text: excerpt, matchedTerms: visibleTerms, contextHash: hash });
      if (selected.length >= limit) return selected;
    }
  }
  return selected;
}

function extractDisclosureMentions(text) {
  const normalized = normalizeBodyText(text);
  const eventTerms = EVENT_TERMS.filter((term) => normalized.includes(term));
  const riskTerms = RISK_TERMS.filter((term) => normalized.includes(term));
  const allTerms = [...new Set([...eventTerms, ...riskTerms])];
  return {
    eventTerms,
    riskTerms,
    monetaryAmounts: boundedUniqueMatches(normalized, /(?:人民币\s*)?\d[\d,]*(?:\.\d+)?\s*(?:万亿元|亿元|万元|元)/gu),
    percentages: boundedUniqueMatches(normalized, /-?\d+(?:\.\d+)?\s*(?:%|％|个百分点)/gu),
    dates: boundedUniqueMatches(normalized, /(?:20\d{2}年\d{1,2}月\d{1,2}日|20\d{2}[-/.]\d{1,2}[-/.]\d{1,2})/gu),
    keyExcerpts: extractKeyExcerpts(normalized, allTerms)
  };
}

function assertInsideProject(projectRoot, targetPath) {
  const relative = path.relative(projectRoot, targetPath);
  if (relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) throw new DisclosureContentVerificationError("Extracted disclosure text must stay inside the project directory");
}

class OfficialDisclosureContentVerifier {
  constructor({ projectRoot, evidenceRegistry, store, auditLog, minTextCharacters = 100, minPageCoverage = 0.8, clock = () => new Date() } = {}) {
    if (!projectRoot || !evidenceRegistry || !store || !auditLog || typeof auditLog.append !== "function") throw new DisclosureContentVerificationError("projectRoot, evidenceRegistry, store, and auditLog are required");
    if (!Number.isSafeInteger(minTextCharacters) || minTextCharacters <= 0) throw new DisclosureContentVerificationError("minTextCharacters must be a positive integer");
    if (!Number.isFinite(minPageCoverage) || minPageCoverage <= 0 || minPageCoverage > 1) throw new DisclosureContentVerificationError("minPageCoverage must be within (0, 1]");
    if (!Array.isArray(store.read())) throw new DisclosureContentVerificationError("Disclosure content verification store must contain an array");
    this.projectRoot = path.resolve(projectRoot);
    this.evidenceRegistry = evidenceRegistry;
    this.store = store;
    this.auditLog = auditLog;
    this.minTextCharacters = minTextCharacters;
    this.minPageCoverage = minPageCoverage;
    this.clock = clock;
  }

  verify({ officialEvidenceId, extractionEntry }) {
    const officialEvidence = this.evidenceRegistry.get(officialEvidenceId);
    if (!officialEvidence || officialEvidence.sourceType !== "EXCHANGE_DISCLOSURE") throw new DisclosureContentVerificationError("Official exchange disclosure evidence is required");
    if (extractionEntry?.sourceEvidenceId !== officialEvidenceId || extractionEntry?.status !== "COMPLETE" || extractionEntry?.extractionScope !== "TEXT_LAYER_ONLY") throw new DisclosureContentVerificationError("A complete text-layer extraction for the official disclosure is required");
    if (![extractionEntry.pageCount, extractionEntry.pagesWithText].every(Number.isSafeInteger) || extractionEntry.pageCount <= 0 || extractionEntry.pagesWithText < 0 || extractionEntry.pagesWithText > extractionEntry.pageCount) throw new DisclosureContentVerificationError("Extraction page coverage is invalid");
    const textPath = path.resolve(this.projectRoot, extractionEntry.relativePath ?? "");
    assertInsideProject(this.projectRoot, textPath);
    if (!fs.existsSync(textPath)) throw new DisclosureContentVerificationError("Extracted official disclosure text does not exist");
    const rawText = fs.readFileSync(textPath, "utf8");
    const textSha256 = createHash("sha256").update(rawText).digest("hex");
    if (textSha256 !== extractionEntry.textSha256) throw new DisclosureContentVerificationError("Extracted official disclosure text hash does not match its manifest");
    const text = normalizeBodyText(rawText);
    const compactText = compactForIdentity(text);
    const title = officialEvidence.metadata?.title ?? officialEvidence.content;
    const companyName = officialEvidence.metadata?.companyName ?? officialEvidence.metadata?.original?.SECURITY_NAME ?? null;
    const normalizedCompanyName = compactForIdentity(companyName);
    const titleIdentityVariants = disclosureTitleIdentityVariants(title, companyName);
    const pageCoverage = extractionEntry.pagesWithText / extractionEntry.pageCount;
    const issuerIdentity = compactText.includes(officialEvidence.symbol) || (normalizedCompanyName.length >= 2 && compactText.includes(normalizedCompanyName));
    const gates = {
      textLength: text.length >= this.minTextCharacters,
      pageCoverage: pageCoverage >= this.minPageCoverage,
      titleIdentity: issuerIdentity && titleIdentityVariants.some((variant) => compactText.includes(variant)),
      issuerIdentity
    };
    const status = Object.values(gates).every(Boolean) ? "MATCHED" : "INCOMPLETE";
    const linkedAggregatedEvidenceIds = this.evidenceRegistry.list({ symbol: officialEvidence.symbol, sourceType: "AGGREGATED_DISCLOSURE" })
      .filter((record) => normalizeDisclosureTitle(record.metadata?.title ?? record.content) === normalizeDisclosureTitle(title))
      .map((record) => record.evidenceId);
    const mentions = extractDisclosureMentions(text);
    const report = {
      verificationId: randomUUID(),
      verificationVersion: DISCLOSURE_CONTENT_VERSION,
      officialEvidenceId,
      linkedAggregatedEvidenceIds,
      symbol: officialEvidence.symbol,
      title,
      documentSha256: extractionEntry.documentSha256,
      textSha256,
      status,
      gates,
      diagnostics: { characterCount: text.length, pageCount: extractionEntry.pageCount, pagesWithText: extractionEntry.pagesWithText, pageCoverage, minTextCharacters: this.minTextCharacters, minPageCoverage: this.minPageCoverage },
      mentions,
      evidenceUpdated: false,
      verifiedAt: this.clock().toISOString()
    };
    this.#persist(report);
    if (status === "MATCHED") {
      this.evidenceRegistry.verify(officialEvidenceId, {
        status: EVIDENCE_STATUS.VERIFIED,
        verifierRole: "OFFICIAL_PDF_DISCLOSURE_CONTENT_VERIFIER",
        verificationScope: VERIFICATION_SCOPE.OFFICIAL_DISCLOSURE_CONTENT,
        verificationNote: `Official PDF body identity and text coverage passed disclosure content verification ${DISCLOSURE_CONTENT_VERSION}; extracted mentions require contextual interpretation.`
      });
      report.evidenceUpdated = true;
      this.#persist(report);
    }
    this.auditLog.append({
      eventType: "OFFICIAL_DISCLOSURE_CONTENT_VERIFIED",
      actorRole: "DATA_VERIFICATION_SYSTEM",
      entityType: "OFFICIAL_DISCLOSURE_EVIDENCE",
      entityId: officialEvidenceId,
      payload: { verificationId: report.verificationId, verificationVersion: report.verificationVersion, documentSha256: report.documentSha256, textSha256: report.textSha256, status: report.status, gates: report.gates, pageCoverage, linkedAggregatedEvidenceCount: linkedAggregatedEvidenceIds.length, evidenceUpdated: report.evidenceUpdated, eventTermCount: mentions.eventTerms.length, riskTermCount: mentions.riskTerms.length }
    });
    return structuredClone(report);
  }

  #persist(report) {
    const updated = this.store.read().filter((entry) => !(entry.officialEvidenceId === report.officialEvidenceId && entry.documentSha256 === report.documentSha256 && entry.verificationVersion === report.verificationVersion));
    this.store.write([...updated, report]);
  }
}

export { DISCLOSURE_CONTENT_VERSION, DisclosureContentVerificationError, EVENT_TERMS, OfficialDisclosureContentVerifier, RISK_TERMS, compactForIdentity, disclosureTitleIdentityVariants, extractDisclosureMentions, normalizeBodyText };
