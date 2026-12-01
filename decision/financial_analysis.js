class FinancialAnalysisError extends Error {
  constructor(message) {
    super(message);
    this.name = "FinancialAnalysisError";
  }
}

function validNumber(value) {
  return Number.isFinite(value);
}

function analyzeFinancialSeries(reports, { maxReports = 8 } = {}) {
  if (!Array.isArray(reports) || reports.length === 0) throw new FinancialAnalysisError("At least one financial report is required");
  const normalized = reports
    .filter((report) => report && report.reportDate)
    .map((report) => ({ ...report, reportTime: new Date(report.reportDate).valueOf() }))
    .filter((report) => Number.isFinite(report.reportTime))
    .sort((left, right) => left.reportTime - right.reportTime)
    .slice(-maxReports);
  if (normalized.length === 0) throw new FinancialAnalysisError("No report has a valid reportDate");
  const latest = normalized.at(-1);
  const dataQuality = {
    reportCount: normalized.length,
    hasRevenue: validNumber(latest.operatingRevenue),
    hasNetProfit: validNumber(latest.netProfit),
    hasCashFlow: validNumber(latest.operatingCashFlow),
    hasGrowthRates: validNumber(latest.revenueGrowth) && validNumber(latest.netProfitGrowth)
  };
  const warnings = [];
  if (!dataQuality.hasRevenue || !dataQuality.hasNetProfit) warnings.push("latest_report_missing_core_profit_fields");
  if (dataQuality.hasCashFlow && latest.operatingCashFlow < 0) warnings.push("latest_operating_cash_flow_negative");
  if (dataQuality.hasGrowthRates && latest.revenueGrowth < 0) warnings.push("latest_revenue_growth_negative");
  if (dataQuality.hasGrowthRates && latest.netProfitGrowth < 0) warnings.push("latest_net_profit_growth_negative");
  return {
    status: dataQuality.hasRevenue && dataQuality.hasNetProfit ? "READY" : "INCOMPLETE",
    symbol: latest.symbol ?? null,
    latestReportDate: latest.reportDate,
    latestNoticeDate: latest.noticeDate ?? latest.publishedAt ?? null,
    latestReportType: latest.reportType ?? null,
    latest: {
      operatingRevenue: latest.operatingRevenue ?? null,
      netProfit: latest.netProfit ?? null,
      revenueGrowth: latest.revenueGrowth ?? null,
      netProfitGrowth: latest.netProfitGrowth ?? null,
      roe: latest.roe ?? null,
      debtRatio: latest.debtRatio ?? null,
      operatingCashFlow: latest.operatingCashFlow ?? null
    },
    dataQuality,
    warnings,
    evidenceIds: normalized.map((report) => report.evidenceId).filter(Boolean),
    disclaimer: "Descriptive report analysis only; pending verification and not an investment recommendation."
  };
}

export { FinancialAnalysisError, analyzeFinancialSeries };
