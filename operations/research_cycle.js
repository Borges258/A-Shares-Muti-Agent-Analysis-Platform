import { createHash, randomUUID } from "node:crypto";
import { partitionSnapshotRows, scanSnapshot } from "../discovery/market_scanner.js";
import { createDefaultOpportunityDetector } from "../discovery/default_detector.js";
import { researchAdmission } from "../decision/research_admission.js";

class ResearchCycleError extends Error {
  constructor(message) {
    super(message);
    this.name = "ResearchCycleError";
  }
}

function discoveryKey(snapshotAsOf, candidate) {
  return createHash("sha256").update(JSON.stringify({ snapshotAsOf, symbol: candidate.symbol, opportunityType: candidate.opportunityType, discoveryReason: candidate.discoveryReason })).digest("hex");
}

function marketEvidenceInput(snapshot, row, candidate) {
  const publishedAt = row.marketTimestamp ?? snapshot.asOf;
  const collectedAt = new Date(Math.max(new Date(snapshot.collectedAt).valueOf(), new Date(publishedAt).valueOf())).toISOString();
  return {
    sourceId: snapshot.sourceId ?? "market-snapshot",
    sourceType: "MARKET_SNAPSHOT",
    canonicalUrl: `urn:a-share-market-snapshot:${encodeURIComponent(snapshot.sourceId ?? "unknown")}:${encodeURIComponent(snapshot.asOf)}:${row.symbol}`,
    publishedAt,
    collectedAt,
    content: JSON.stringify({ symbol: row.symbol, name: row.name, market: row.market, industry: row.industry, industrySource: snapshot.fieldLineage?.industry ?? null, lastPrice: row.lastPrice, changePercent: row.changePercent, turnover: row.turnover, volume: row.volume, pe: row.pe, pb: row.pb, marketTimestamp: row.marketTimestamp, opportunityType: candidate.opportunityType }),
    symbol: row.symbol,
    metadata: { snapshotAsOf: snapshot.asOf, industry: row.industry, industrySource: snapshot.fieldLineage?.industry ?? null, candidateMetrics: candidate.metrics, dataHealthy: snapshot.dataHealthy }
  };
}

function boundedFailureDetails(report, coveredStatuses, limit = 10) {
  return (report?.results ?? [])
    .filter((result) => !coveredStatuses.includes(result.status))
    .slice(0, limit)
    .map((result) => {
      const matchingAttempt = result.attempts?.findLast?.((attempt) => attempt.status === result.status);
      const lastFailedAttempt = result.attempts?.findLast?.((attempt) => attempt.status === "FAILED" && attempt.message);
      const fallbackReason = result.status === "MISMATCH" ? "financial_fields_mismatch" : result.status === "INCOMPLETE" ? "financial_fields_incomplete" : null;
      return {
        status: result.status,
        financialEvidenceId: result.financialEvidenceId ?? null,
        officialEvidenceId: result.officialEvidenceId ?? null,
        title: result.title ?? null,
        reason: result.reason ?? matchingAttempt?.message ?? fallbackReason,
        attemptFailure: lastFailedAttempt?.message ?? null
      };
    });
}

function conciseVerificationReport(report, coveredStatuses) {
  if (!report) return null;
  return {
    batchId: report.batchId ?? null,
    status: report.status,
    filters: report.filters ?? null,
    summary: report.summary ?? null,
    failures: boundedFailureDetails(report, coveredStatuses)
  };
}

function summarizeCycleVerifications(verifications) {
  const configured = verifications.filter((entry) => entry.financial !== null || entry.disclosures !== null || entry.newsEvents !== null);
  const statuses = configured.flatMap((entry) => [entry.financial?.status, entry.disclosures?.status, entry.newsEvents?.status]).filter(Boolean);
  const incomplete = statuses.filter((status) => ["PARTIAL", "FAILED"].includes(status)).length;
  return {
    candidateCount: verifications.length,
    configuredCandidateCount: configured.length,
    completeCount: statuses.filter((status) => status === "COMPLETE").length,
    emptyCount: statuses.filter((status) => status === "EMPTY").length,
    incompleteCount: incomplete,
    status: configured.length === 0 ? "NOT_CONFIGURED" : incomplete === 0 ? "COMPLETE" : incomplete < statuses.length ? "PARTIAL" : "FAILED"
  };
}

function skippedCycleVerificationSummary() {
  return { candidateCount: 0, configuredCandidateCount: 0, completeCount: 0, emptyCount: 0, incompleteCount: 0, status: "SKIPPED" };
}

class ResearchCycle {
  constructor({ ingestion, marketSnapshotStore, evidenceRegistry, multiAgent, engine, auditLog, cycleStore, sourceHealth = null, financialReconciliationBatch = null, disclosureContentVerificationBatch = null, newsEventVerifier = null, clock = () => new Date(), maxDataAgeMs = 5 * 60 * 1000, researchMaxMarketAgeMs = 3 * 24 * 60 * 60 * 1000, maxMarketFutureSkewMs = 30 * 1000, maxCandidates = 10, detailCandidateLimit = 5, financialVerificationLimit = 2, disclosureVerificationLimit = 2, detector = createDefaultOpportunityDetector() } = {}) {
    const required = { ingestion, marketSnapshotStore, evidenceRegistry, multiAgent, engine, auditLog, cycleStore };
    for (const [name, value] of Object.entries(required)) if (!value) throw new ResearchCycleError(`${name} is required`);
    if (![maxDataAgeMs, researchMaxMarketAgeMs, maxCandidates, detailCandidateLimit, financialVerificationLimit, disclosureVerificationLimit].every((value) => Number.isSafeInteger(value) && value > 0) || !Number.isSafeInteger(maxMarketFutureSkewMs) || maxMarketFutureSkewMs < 0) throw new ResearchCycleError("Research cycle limits must be positive integers and future skew must be non-negative");
    this.ingestion = ingestion;
    this.marketSnapshotStore = marketSnapshotStore;
    this.evidenceRegistry = evidenceRegistry;
    this.multiAgent = multiAgent;
    this.engine = engine;
    this.auditLog = auditLog;
    this.cycleStore = cycleStore;
    if (sourceHealth && typeof sourceHealth.report !== "function") throw new ResearchCycleError("sourceHealth must provide report");
    if (financialReconciliationBatch && typeof financialReconciliationBatch.run !== "function") throw new ResearchCycleError("financialReconciliationBatch must provide run");
    if (disclosureContentVerificationBatch && typeof disclosureContentVerificationBatch.run !== "function") throw new ResearchCycleError("disclosureContentVerificationBatch must provide run");
    if (newsEventVerifier && typeof newsEventVerifier.verifySymbol !== "function") throw new ResearchCycleError("newsEventVerifier must provide verifySymbol");
    this.sourceHealth = sourceHealth;
    this.financialReconciliationBatch = financialReconciliationBatch;
    this.disclosureContentVerificationBatch = disclosureContentVerificationBatch;
    this.newsEventVerifier = newsEventVerifier;
    this.clock = clock;
    this.maxDataAgeMs = maxDataAgeMs;
    this.researchMaxMarketAgeMs = researchMaxMarketAgeMs;
    this.maxMarketFutureSkewMs = maxMarketFutureSkewMs;
    this.maxCandidates = maxCandidates;
    this.detailCandidateLimit = detailCandidateLimit;
    this.financialVerificationLimit = financialVerificationLimit;
    this.disclosureVerificationLimit = disclosureVerificationLimit;
    this.detector = detector;
  }

  async run({ offline = false, useLlm = false, refreshMarket = true, collectNews = true, collectDetails = true, verifyDetails = true, barsBySymbol = {}, strategies = [] } = {}) {
    if (offline) { refreshMarket = false; collectNews = false; collectDetails = false; verifyDetails = false; }
    const cycleId = randomUUID();
    const startedAt = this.clock().toISOString();
    this.auditLog.append({ eventType: "RESEARCH_CYCLE_STARTED", actorRole: "RESEARCH_ORCHESTRATOR", entityType: "RESEARCH_CYCLE", entityId: cycleId, payload: { refreshMarket, collectNews, collectDetails, verifyDetails } });
    const failures = [];
    let sourceSnapshot;
    try { sourceSnapshot = refreshMarket ? await this.ingestion.collectUniverseSnapshot() : this.marketSnapshotStore.read(); }
    catch (error) { sourceSnapshot = { status: "FAILED", failures: [{ sourceId: "market-snapshot", message: error.message }] }; }
    let snapshot;
    let excludedRows = [];
    try {
      if (!sourceSnapshot || sourceSnapshot.status === "FAILED") {
        const sourceFailures = (sourceSnapshot?.failures ?? [])
          .slice(0, 5)
          .map((failure) => `${failure.sourceId ?? "unknown-source"}: ${failure.message ?? "unknown failure"}`);
        const detail = sourceFailures.length > 0 ? `: ${sourceFailures.join("; ")}` : "";
        throw new ResearchCycleError(`Market snapshot collection failed${detail}`);
      }
      const partitioned = partitionSnapshotRows(sourceSnapshot, { now: this.clock(), maxAgeMs: this.researchMaxMarketAgeMs, maxFutureSkewMs: this.maxMarketFutureSkewMs });
      snapshot = partitioned.snapshot;
      excludedRows = partitioned.excluded;
      if (snapshot.rows.length === 0) throw new ResearchCycleError("No scannable market rows remain after data-quality isolation");
    } catch (error) {
      failures.push({ stage: "market_snapshot", message: error.message });
      return this.#finish({ cycleId, startedAt, status: "BLOCKED", snapshotAsOf: sourceSnapshot?.asOf ?? null, dataQuality: { sourceRowCount: sourceSnapshot?.rows?.length ?? 0, eligibleRowCount: 0, excludedRowCount: sourceSnapshot?.rows?.length ?? 0, excludedSample: [] }, failures, candidates: [], opportunities: [], analyses: [], news: null, verification: { summary: summarizeCycleVerifications([]), candidates: [] } });
    }
    const rawSnapshotAgeMs = this.clock().valueOf() - new Date(snapshot.asOf).valueOf();
    const snapshotAgeMs = Math.max(0, rawSnapshotAgeMs);
    const futureClockSkewMs = Math.max(0, -rawSnapshotAgeMs);
    const researchOnly = snapshotAgeMs > this.maxDataAgeMs;
    const dataQuality = { sourceRowCount: sourceSnapshot.rows.length, eligibleRowCount: snapshot.rows.length, excludedRowCount: excludedRows.length, excludedSample: excludedRows.slice(0, 20), snapshotAgeMs, futureClockSkewMs, maxFutureClockSkewMs: this.maxMarketFutureSkewMs, researchOnly };
    let news = null;
    if (collectNews) {
      try { news = await this.ingestion.collectNews({ universe: snapshot.rows }); }
      catch (error) { news = { status: "FAILED", records: [], failures: [{ message: error.message }], sources: [] }; }
      for (const failure of news.failures) failures.push({ stage: "news", ...failure });
    }
    const candidates = scanSnapshot(snapshot, { now: this.clock(), maxAgeMs: this.researchMaxMarketAgeMs, maxFutureSkewMs: this.maxMarketFutureSkewMs, detector: this.detector })
      .sort((left, right) => right.priorityScore - left.priorityScore || left.symbol.localeCompare(right.symbol))
      .slice(0, this.maxCandidates);
    const opportunities = [];
    const analyses = [];
    const verifications = [];
    const llmSymbols = new Set();
    for (const [index, candidate] of candidates.entries()) {
      const row = snapshot.rows.find((item) => item.symbol === candidate.symbol);
      try {
        const marketEvidence = this.evidenceRegistry.ingest(marketEvidenceInput(snapshot, row, candidate));
        let detailResult = null;
        let targetedNews = null;
        let verification = null;
        if (collectDetails && index < this.detailCandidateLimit) {
          detailResult = await this.ingestion.collectSymbol(candidate.symbol);
          for (const failure of detailResult.failures) failures.push({ stage: "symbol_detail", symbol: candidate.symbol, kind: failure.kind, message: failure.message });
          if (collectNews && typeof this.ingestion.collectSymbolNews === "function") {
            targetedNews = await this.ingestion.collectSymbolNews(candidate.symbol, { companyName: row.name });
            for (const failure of targetedNews.failures) failures.push({ stage: "symbol_news", symbol: candidate.symbol, ...failure });
          }
          if (verifyDetails) {
            verification = await this.#verifyCandidate({ cycleId, symbol: candidate.symbol, failures });
            verifications.push({ symbol: candidate.symbol, opportunityType: candidate.opportunityType, ...verification });
          }
        }
        const input = { symbol: candidate.symbol, snapshot, evidence: this.evidenceRegistry.list(), barsBySymbol, strategies };
        const shouldUseLlm = useLlm && !llmSymbols.has(candidate.symbol);
        if (shouldUseLlm) llmSymbols.add(candidate.symbol);
        const analysis = shouldUseLlm ? await this.multiAgent.analyzeSymbolWithLlm(input) : this.multiAgent.analyzeSymbol(input);
        analyses.push({ symbol: candidate.symbol, analysisId: analysis.analysisId, status: analysis.status, blockers: analysis.blockers,
          ...(analysis.reports ? { admission: researchAdmission(analysis) } : {}), llmStatus: analysis.llmResearch?.status ?? "NOT_REQUESTED" });
        const opportunity = this.engine.discoverOpportunity({
          symbol: candidate.symbol,
          opportunityType: candidate.opportunityType,
          discoveryReason: candidate.discoveryReason,
          discoveryKey: discoveryKey(snapshot.asOf, candidate),
          evidenceIds: [...new Set([marketEvidence.evidenceId, ...analysis.evidenceIds])],
          candidateStrategies: candidate.candidateStrategies,
          risks: [...new Set([...candidate.risks, ...analysis.blockers, ...(researchOnly ? ["market_data_not_realtime_research_only"] : [])])],
          researchOnly
        });
        opportunities.push({ opportunityId: opportunity.opportunityId, symbol: opportunity.symbol, state: opportunity.state, discoveryKey: opportunity.discoveryKey, analysisId: analysis.analysisId, detailStatus: detailResult?.status ?? "SKIPPED", verification, targetedNews: targetedNews ? { status: targetedNews.status, keyword: targetedNews.keyword, ingestedCount: targetedNews.records.length, sources: targetedNews.sources } : null });
      } catch (error) {
        failures.push({ stage: "candidate", symbol: candidate.symbol, opportunityType: candidate.opportunityType, message: error.message });
      }
    }
    const status = failures.length === 0 ? "COMPLETE" : opportunities.length > 0 ? "PARTIAL" : "FAILED";
    const verificationSummary = collectDetails && verifyDetails ? summarizeCycleVerifications(verifications) : skippedCycleVerificationSummary();
    return this.#finish({ cycleId, startedAt, status, snapshotAsOf: snapshot.asOf, dataQuality, failures, candidates, opportunities, analyses, news: news ? { status: news.status, ingestedCount: news.records.length, failureCount: news.failures.length, sources: news.sources } : null, verification: { summary: verificationSummary, candidates: verifications } });
  }

  async #verifyCandidate({ cycleId, symbol, failures }) {
    let financial = null;
    let disclosures = null;
    let newsEvents = null;
    if (this.financialReconciliationBatch) {
      try {
        const report = await this.financialReconciliationBatch.run({ symbols: [symbol], limit: this.financialVerificationLimit, maxDocuments: this.financialVerificationLimit });
        financial = conciseVerificationReport(report, ["MATCHED", "ALREADY_MATCHED"]);
        if (["PARTIAL", "FAILED"].includes(report.status)) failures.push({ stage: "financial_verification", symbol, status: report.status, message: financial.failures[0]?.reason ?? "Financial reconciliation coverage is incomplete" });
      } catch (error) {
        financial = { batchId: null, status: "FAILED", filters: { limit: this.financialVerificationLimit, maxDocuments: this.financialVerificationLimit }, summary: null, failures: [{ status: "FAILED", reason: error.message }] };
        failures.push({ stage: "financial_verification", symbol, status: "FAILED", message: error.message });
      }
    }
    if (this.disclosureContentVerificationBatch) {
      try {
        const report = await this.disclosureContentVerificationBatch.run({ symbol, limit: this.disclosureVerificationLimit, maxDocuments: this.disclosureVerificationLimit });
        disclosures = conciseVerificationReport(report, ["MATCHED", "ALREADY_MATCHED"]);
        if (["PARTIAL", "FAILED"].includes(report.status)) failures.push({ stage: "disclosure_content_verification", symbol, status: report.status, message: disclosures.failures[0]?.reason ?? "Disclosure content verification coverage is incomplete" });
      } catch (error) {
        disclosures = { batchId: null, status: "FAILED", filters: { limit: this.disclosureVerificationLimit, maxDocuments: this.disclosureVerificationLimit }, summary: null, failures: [{ status: "FAILED", reason: error.message }] };
        failures.push({ stage: "disclosure_content_verification", symbol, status: "FAILED", message: error.message });
      }
    }
    if (this.newsEventVerifier) {
      try {
        const report = this.newsEventVerifier.verifySymbol(symbol);
        newsEvents = { verificationId: report.verificationId, status: report.status, summary: report.summary, failures: [] };
      } catch (error) {
        newsEvents = { verificationId: null, status: "FAILED", summary: null, failures: [{ status: "FAILED", reason: error.message }] };
        failures.push({ stage: "news_event_verification", symbol, status: "FAILED", message: error.message });
      }
    }
    this.auditLog.append({
      eventType: "RESEARCH_CANDIDATE_VERIFICATION_COMPLETED",
      actorRole: "RESEARCH_ORCHESTRATOR",
      entityType: "RESEARCH_CYCLE",
      entityId: cycleId,
      payload: { symbol, financial: financial ? { status: financial.status, summary: financial.summary, failures: financial.failures } : null, disclosures: disclosures ? { status: disclosures.status, summary: disclosures.summary, failures: disclosures.failures } : null, newsEvents: newsEvents ? { status: newsEvents.status, summary: newsEvents.summary, failures: newsEvents.failures } : null, tradeAuthorization: false }
    });
    return { financial, disclosures, newsEvents };
  }

  #finish(report) {
    const sourceReport = this.sourceHealth?.report() ?? null;
    const sourceHealth = sourceReport ? {
      state: sourceReport.state,
      sourceCount: sourceReport.sourceCount,
      healthyCount: sourceReport.healthyCount,
      degradedCount: sourceReport.degradedCount,
      failedCount: sourceReport.failedCount,
      sources: sourceReport.sources.map((source) => ({ sourceId: source.sourceId, operation: source.operation, state: source.state, successRate: source.successRate, consecutiveFailures: source.consecutiveFailures, lastObservedAt: source.lastObservedAt }))
    } : null;
    const result = Object.freeze({ ...report, completedAt: this.clock().toISOString(), sourceHealth, tradeAuthorization: false, orderSubmissionCount: 0 });
    const history = this.cycleStore.read();
    if (!Array.isArray(history)) throw new ResearchCycleError("Research cycle store must contain an array");
    this.cycleStore.write([...history, result]);
    this.auditLog.append({ eventType: "RESEARCH_CYCLE_COMPLETED", actorRole: "RESEARCH_ORCHESTRATOR", entityType: "RESEARCH_CYCLE", entityId: report.cycleId, payload: { status: report.status, candidateCount: report.candidates.length, opportunityCount: report.opportunities.length, failureCount: report.failures.length, verification: report.verification?.summary ?? null, sourceHealthState: sourceHealth?.state ?? null, tradeAuthorization: false } });
    return structuredClone(result);
  }
}

export { ResearchCycle, ResearchCycleError, boundedFailureDetails, conciseVerificationReport, discoveryKey, marketEvidenceInput, skippedCycleVerificationSummary, summarizeCycleVerifications };
