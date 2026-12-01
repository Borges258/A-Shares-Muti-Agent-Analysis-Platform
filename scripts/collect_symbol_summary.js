function summarizeIds(ids, sampleSize) {
  const values = Array.isArray(ids) ? ids : [];
  return { count: values.length, sample: values.slice(0, sampleSize) };
}

function summarizeVerification(verification, { sampleSize = 10 } = {}) {
  if (verification === null || verification === undefined) return null;
  if (!Number.isInteger(sampleSize) || sampleSize < 0) throw new TypeError("sampleSize must be a non-negative integer");
  return {
    officialCount: verification.officialCount ?? 0,
    aggregatedCount: verification.aggregatedCount ?? 0,
    financialCount: verification.financialCount ?? 0,
    verifiedOfficial: summarizeIds(verification.verifiedOfficialIds, sampleSize),
    verifiedAggregated: summarizeIds(verification.verifiedAggregatedIds, sampleSize),
    verifiedFinancial: summarizeIds(verification.verifiedFinancialIds, sampleSize)
  };
}

export { summarizeVerification };
