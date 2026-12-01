function normalizeText(value) {
  return typeof value === "string" ? value.replace(/[\s\p{P}\p{S}]+/gu, "").toLowerCase() : "";
}

const AMBIGUOUS_NAME_PREFIXES = Object.freeze({ 兴业银行: ["法国"] });
const ISSUER_ACTION_TERMS = "发布|披露|公告|表示|预计|实现|增长|下降|推出|上线|获批|完成|召开|签署|发行|分红|处罚|调查|诉讼|净利润|营收|三季报|半年报|年报|季报|助力";

function hasAmbiguousNameContext(text, name) {
  return (AMBIGUOUS_NAME_PREFIXES[name] ?? []).some((prefix) => normalizeText(text).includes(normalizeText(`${prefix}${name}`)));
}

function assessNameLink(newsItem, instrument) {
  const title = newsItem?.title ?? "";
  const content = newsItem?.content ?? "";
  const normalizedName = normalizeText(instrument?.name ?? "");
  if (normalizedName.length < 2) return null;
  const normalizedTitle = normalizeText(title);
  const normalizedContent = normalizeText(content);
  if (!normalizedTitle.includes(normalizedName) && !normalizedContent.includes(normalizedName)) return null;
  if (hasAmbiguousNameContext(`${title} ${content}`, instrument.name)) return { strength: "MENTION", location: normalizedTitle.includes(normalizedName) ? "TITLE" : "BODY", reason: "ambiguous_entity_name" };
  const escapedName = [...normalizedName].map((character) => character.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")).join("");
  const counterpartyPattern = new RegExp(`(?:获|向|从).{0,24}${escapedName}.{0,30}(?:授信|贷款|融资|金融产品|承诺|认购)|(?:获|向|从).{0,24}${escapedName}`, "u");
  if (!normalizedTitle.startsWith(normalizedName) && counterpartyPattern.test(normalizedTitle)) return { strength: "MENTION", location: "TITLE", reason: "issuer_is_counterparty_not_subject" };
  const actionPattern = new RegExp(`(?:${escapedName}.{0,24}(?:${ISSUER_ACTION_TERMS})|(?:${ISSUER_ACTION_TERMS}).{0,24}${escapedName})`, "u");
  if (normalizedTitle.startsWith(normalizedName) || actionPattern.test(normalizedTitle)) return { strength: "HIGH", location: "TITLE", reason: "issuer_subject_or_action_in_title" };
  if (actionPattern.test(normalizedContent)) return { strength: "MEDIUM", location: "BODY", reason: "issuer_action_in_body" };
  return { strength: "MENTION", location: normalizedTitle.includes(normalizedName) ? "TITLE" : "BODY", reason: "incidental_name_mention" };
}

function linkNewsToUniverse(newsItem, universe) {
  const searchable = normalizeText(`${newsItem?.title ?? ""} ${newsItem?.content ?? ""}`);
  const links = [];
  for (const instrument of universe ?? []) {
    if (!/^\d{6}$/.test(instrument?.symbol ?? "")) continue;
    const normalizedName = normalizeText(instrument.name ?? "");
    const titleCodeMatch = new RegExp(`(^|\\D)${instrument.symbol}(\\D|$)`, "u").test(newsItem?.title ?? "");
    const bodyCodeMatch = new RegExp(`(^|\\D)${instrument.symbol}(\\D|$)`, "u").test(newsItem?.content ?? "");
    const nameAssessment = normalizedName.length >= 2 && searchable.includes(normalizedName) ? assessNameLink(newsItem, instrument) : null;
    if (titleCodeMatch || bodyCodeMatch) links.push({ symbol: instrument.symbol, name: instrument.name ?? null, matchType: "EXACT_CODE", linkStrength: "HIGH", matchLocation: titleCodeMatch ? "TITLE" : "BODY", linkReason: "exact_security_code" });
    else if (nameAssessment) links.push({ symbol: instrument.symbol, name: instrument.name ?? null, matchType: "EXACT_NAME", linkStrength: nameAssessment.strength, matchLocation: nameAssessment.location, linkReason: nameAssessment.reason });
  }
  return links;
}

export { AMBIGUOUS_NAME_PREFIXES, assessNameLink, hasAmbiguousNameContext, linkNewsToUniverse, normalizeText };
