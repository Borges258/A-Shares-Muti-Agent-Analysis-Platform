function normalizeIssuerEventTitle(value) {
  return typeof value === "string" ? value.replace(/[\s\p{P}\p{S}]+/gu, "").toLowerCase() : "";
}

function recordTitle(record) {
  return record?.metadata?.title ?? record?.title ?? record?.content ?? "";
}

function deriveStructuredIssuerEventKey(record) {
  const title = recordTitle(record);
  const symbol = record?.symbol ?? record?.metadata?.linkedSymbols?.[0]?.symbol ?? "UNKNOWN";
  const year = title.match(/20\d{2}/u)?.[0] ?? new Date(record?.publishedAt).getUTCFullYear();
  if (!Number.isSafeInteger(Number(year))) return null;
  if (/业绩说明会/u.test(title)) return `${symbol}:${year}:EARNINGS_BRIEFING:${/三季度|三季/u.test(title) ? "Q3" : /半年度|半年/u.test(title) ? "H1" : /第一季度|一季/u.test(title) ? "Q1" : /年度|年报/u.test(title) ? "FY" : "PERIOD_UNKNOWN"}`;
  if (/三季报|前三季度|第三季度/u.test(title) && /营收|净利|业绩|资产质量|净息差|报告/u.test(title)) return `${symbol}:${year}:Q3_RESULTS`;
  if (/半年报|半年度|上半年|中期报告/u.test(title) && /营收|净利|业绩|资产质量|净息差|报告/u.test(title)) return `${symbol}:${year}:H1_RESULTS`;
  if (/一季报|第一季度/u.test(title) && /营收|净利|业绩|资产质量|净息差|报告/u.test(title)) return `${symbol}:${year}:Q1_RESULTS`;
  if (/年度报告|年报/u.test(title) && /营收|净利|业绩|资产质量|净息差|报告/u.test(title)) return `${symbol}:${year}:FY_RESULTS`;
  if (/被罚|罚款|处罚|监管措施/u.test(title)) return `${symbol}:${year}:REGULATORY_PENALTY`;
  return null;
}

function deriveIssuerEventKey(record) {
  return deriveStructuredIssuerEventKey(record) ?? normalizeIssuerEventTitle(recordTitle(record));
}

export { deriveIssuerEventKey, deriveStructuredIssuerEventKey, normalizeIssuerEventTitle, recordTitle };
