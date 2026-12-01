import { analyzeFinancialSeries } from "../decision/financial_analysis.js";
import { VERIFICATION_SCOPE } from "../data/evidence.js";
import { createAgentReport } from "./contracts.js";

class FundamentalAnalysisAgent {
  constructor({ clock = () => new Date() } = {}) {
    this.agentId = "FUNDAMENTAL_ANALYSIS_AGENT";
    this.clock = clock;
  }

  analyze({ symbol, evidence }) {
    const reports = evidence
      .filter((record) => record.symbol === symbol && record.sourceType === "FINANCIAL_REPORT")
      .map((record) => ({ ...record.metadata, symbol, evidenceId: record.evidenceId, publishedAt: record.publishedAt }));
    if (reports.length === 0) {
      return createAgentReport({ agentId: this.agentId, symbol, status: "NO_DATA", asOf: this.clock(), warnings: ["no_financial_report_evidence"], clock: this.clock });
    }
    const analysis = analyzeFinancialSeries(reports);
    const sourceRecords = evidence.filter((record) => analysis.evidenceIds.includes(record.evidenceId));
    const latestEvidenceId = analysis.evidenceIds.at(-1);
    const latestRecord = sourceRecords.find((record) => record.evidenceId === latestEvidenceId);
    const historicalRecords = sourceRecords.filter((record) => record.evidenceId !== latestEvidenceId);
    const latestPending = latestRecord?.status !== "VERIFIED";
    const latestNumericUnverified = latestRecord?.status === "VERIFIED" && latestRecord.verification?.verificationScope !== VERIFICATION_SCOPE.FINANCIAL_NUMERIC_FIELDS;
    const historicalPendingCount = historicalRecords.filter((record) => record.status !== "VERIFIED").length;
    const historicalNumericUnverifiedCount = historicalRecords.filter((record) => record.status === "VERIFIED" && record.verification?.verificationScope !== VERIFICATION_SCOPE.FINANCIAL_NUMERIC_FIELDS).length;
    const status = latestPending ? "PENDING_VERIFICATION" : latestNumericUnverified ? "LIMITED_VERIFICATION" : analysis.status;
    return createAgentReport({
      agentId: this.agentId,
      symbol,
      status,
      asOf: analysis.latestNoticeDate ?? analysis.latestReportDate,
      evidenceIds: analysis.evidenceIds,
      facts: analysis,
      warnings: [
        ...analysis.warnings,
        ...(latestPending ? ["latest_financial_report_pending_verification"] : []),
        ...(latestNumericUnverified ? ["latest_financial_report_without_pdf_numeric_reconciliation"] : []),
        ...(historicalPendingCount > 0 ? [`${historicalPendingCount}_historical_financial_reports_pending_verification`] : []),
        ...(historicalNumericUnverifiedCount > 0 ? [`${historicalNumericUnverifiedCount}_historical_financial_reports_without_pdf_numeric_reconciliation`] : [])
      ],
      uncertainty: ["financial fields are provided by an aggregated public data service", "report existence verification does not verify numeric fields", "cross-report period comparability requires accounting review"],
      clock: this.clock
    });
  }
}

export { FundamentalAnalysisAgent };
