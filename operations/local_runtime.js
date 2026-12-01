import path from "node:path";
import { loadRuntimeConfig } from "../config/runtime_config.js";
import { JsonFileStore } from "../storage/json_file_store.js";
import { AuditLog } from "../governance/audit_log.js";
import { EvidenceRegistry } from "../data/evidence.js";
import { OpportunityRegistry } from "../discovery/opportunity.js";
import { StrategyRegistry } from "../research/strategy_registry.js";
import { PaperBroker } from "../execution/paper_broker.js";
import { PaperTradingEngine } from "./paper_trading_engine.js";
import { EastmoneyAshareAdapter, EastmoneyNewsSearchAdapter, RssNewsAdapter, SinaFinanceNewsAdapter } from "../data/real_sources.js";
import { RealDataIngestionService } from "../data/ingestion_service.js";
import { MultiAgentCoordinator } from "../agents/coordinator.js";
import { ExchangeDisclosureAdapter } from "../data/exchange_disclosure_adapter.js";
import { CninfoDisclosureAdapter } from "../data/cninfo_disclosure_adapter.js";
import { OfficialDocumentArchive } from "../data/official_document_archive.js";
import { ResearchCycle } from "./research_cycle.js";
import { RuntimeMonitor } from "../monitoring/runtime_monitor.js";
import { ExitManager } from "../execution/exit_manager.js";
import { TradeReviewRegistry } from "../monitoring/trade_review.js";
import { IncidentManager } from "./incident_manager.js";
import { SourceHealthRegistry } from "../monitoring/source_health.js";
import { SinaAshareMarketAdapter } from "../data/sina_market_adapter.js";
import { OfficialDocumentTextExtractor } from "../data/official_document_text.js";
import { FinancialReportReconciler } from "../data/financial_reconciler.js";
import { FinancialReconciliationBatch } from "../data/financial_reconciliation_batch.js";
import { OfficialDisclosureContentVerifier } from "../data/disclosure_content_verifier.js";
import { DisclosureContentVerificationBatch } from "../data/disclosure_content_batch.js";
import { NewsOfficialEventVerifier } from "../data/news_event_verifier.js";
import { ModelRouter } from "../agents/model_router.js";
import { dataFetchPolicy } from "../data/network_policy.js";
import { LlmBudget } from "../agents/llm_budget.js";

function createLocalRuntime({ projectRoot = process.cwd(), env = process.env, clock = () => new Date() } = {}) {
  const config = loadRuntimeConfig({ projectRoot, env });
  const fetchImpl = dataFetchPolicy(config.dataNetworkEnabled);
  const auditStore = new JsonFileStore(config.auditFile, { defaultValue: [] });
  const brokerStore = new JsonFileStore(config.brokerFile, { defaultValue: { orders: [], positions: [] } });
  const evidenceStore = new JsonFileStore(config.evidenceFile, { defaultValue: [] });
  const opportunityStore = new JsonFileStore(config.opportunityFile, { defaultValue: [] });
  const strategyStore = new JsonFileStore(config.strategyFile, { defaultValue: [] });
  const marketSnapshotStore = new JsonFileStore(config.marketSnapshotFile, { defaultValue: null });
  const analysisStore = new JsonFileStore(config.analysisFile, { defaultValue: [] });
  const researchCycleStore = new JsonFileStore(config.researchCycleFile, { defaultValue: [] });
  const monitoringStore = new JsonFileStore(config.monitoringFile, { defaultValue: [] });
  const sourceHealthStore = new JsonFileStore(config.sourceHealthFile, { defaultValue: { version: 1, sources: {}, observations: [] } });
  const exitPlanStore = new JsonFileStore(config.exitPlanFile, { defaultValue: [] });
  const tradeReviewStore = new JsonFileStore(config.tradeReviewFile, { defaultValue: { snapshots: [], reviews: [] } });
  const incidentStore = new JsonFileStore(config.incidentFile, { defaultValue: [] });
  const officialDocumentManifestStore = new JsonFileStore(config.officialDocumentManifestFile, { defaultValue: [] });
  const officialDocumentExtractionStore = new JsonFileStore(config.officialDocumentExtractionFile, { defaultValue: [] });
  const financialReconciliationStore = new JsonFileStore(config.financialReconciliationFile, { defaultValue: [] });
  const financialReconciliationBatchStore = new JsonFileStore(config.financialReconciliationBatchFile, { defaultValue: [] });
  const disclosureContentVerificationStore = new JsonFileStore(config.disclosureContentVerificationFile, { defaultValue: [] });
  const newsEventVerificationStore = new JsonFileStore(config.newsEventVerificationFile, { defaultValue: [] });
  const audit = new AuditLog(clock, { store: auditStore });
  const broker = new PaperBroker({ clock, mode: config.mode, store: brokerStore });
  const evidence = new EvidenceRegistry(clock, { store: evidenceStore });
  const opportunities = new OpportunityRegistry(clock, { store: opportunityStore });
  const strategies = new StrategyRegistry(clock, { store: strategyStore });
  const engine = new PaperTradingEngine({ clock, opportunityRegistry: opportunities, broker, auditLog: audit });
  const marketAdapter = new EastmoneyAshareAdapter({ timeoutMs: config.realSourceTimeoutMs, clock, fetchImpl });
  const fallbackMarketAdapter = new SinaAshareMarketAdapter({ timeoutMs: config.realSourceTimeoutMs, clock, fetchImpl });
  const marketAdapters = [marketAdapter, fallbackMarketAdapter];
  const officialDisclosureAdapter = new ExchangeDisclosureAdapter({ timeoutMs: config.realSourceTimeoutMs, clock, fetchImpl });
  const cninfoDisclosureAdapter = new CninfoDisclosureAdapter({ timeoutMs: config.realSourceTimeoutMs, clock, fetchImpl, companyNameResolver: async (symbol) => {
    const stored = marketSnapshotStore.read();
    const storedRow = stored?.rows?.find((row) => row.symbol === symbol);
    if (storedRow?.name) return storedRow.name;
    const liveRow = (await marketAdapter.fetchUniverse()).find((row) => row.symbol === symbol);
    return liveRow?.name ?? null;
  } });
  const newsAdapters = [new SinaFinanceNewsAdapter({ timeoutMs: config.realSourceTimeoutMs, fetchImpl }), new EastmoneyNewsSearchAdapter({ timeoutMs: config.realSourceTimeoutMs, fetchImpl })];
  if (config.newsFeeds.length > 0) newsAdapters.push(new RssNewsAdapter({ feeds: config.newsFeeds, timeoutMs: config.realSourceTimeoutMs, fetchImpl }));
  const sourceHealth = new SourceHealthRegistry({ store: sourceHealthStore, clock, historyLimit: config.sourceHealthHistoryLimit, failureThreshold: config.sourceHealthFailureThreshold, emptyThreshold: config.sourceHealthEmptyThreshold, latencyWarningMs: config.sourceHealthLatencyWarningMs });
  const ingestion = new RealDataIngestionService({ marketAdapter, marketAdapters, officialDisclosureAdapter, officialDisclosureAdapters: [officialDisclosureAdapter, cninfoDisclosureAdapter], evidenceRegistry: evidence, newsAdapters, snapshotStore: marketSnapshotStore, sourceHealth });
  const modelRouter = new ModelRouter({ config: config.llm, budget: new LlmBudget({ store: new JsonFileStore(config.llmBudgetFile, { defaultValue: { version: 1, days: {} } }),
    maxCalls: config.llm.maxDailyCalls, maxReservedTokens: config.llm.maxDailyReservedTokens, unlimited: config.llm.unlimited, clock }) });
  const multiAgent = new MultiAgentCoordinator({ clock, reportStore: analysisStore, disclosureContentVerificationStore, modelRouter });
  const officialDocumentArchive = new OfficialDocumentArchive({ projectRoot: config.projectRoot, directory: config.officialDocumentDirectory, manifestStore: officialDocumentManifestStore, timeoutMs: config.realSourceTimeoutMs, maxBytes: config.officialDocumentMaxBytes, clock, fetchImpl });
  const officialDocumentText = new OfficialDocumentTextExtractor({ projectRoot: config.projectRoot, directory: config.officialDocumentTextDirectory, temporaryDirectory: config.pdfTemporaryDirectory, manifestStore: officialDocumentExtractionStore, pythonExecutable: config.pdfPythonExecutable, scriptPath: path.join(config.projectRoot, "scripts", "extract_pdf_text.py"), timeoutMs: config.pdfExtractionTimeoutMs, maxTextBytes: config.officialDocumentTextMaxBytes, clock });
  const financialReconciler = new FinancialReportReconciler({ projectRoot: config.projectRoot, evidenceRegistry: evidence, store: financialReconciliationStore, auditLog: audit, clock });
  const disclosureContentVerifier = new OfficialDisclosureContentVerifier({ projectRoot: config.projectRoot, evidenceRegistry: evidence, store: disclosureContentVerificationStore, auditLog: audit, clock });
  const disclosureContentVerificationBatch = new DisclosureContentVerificationBatch({ evidenceRegistry: evidence, officialDocumentArchive, officialDocumentText, disclosureContentVerifier, officialEvidenceRefresher: (officialEvidence, window) => ingestion.collectOfficialDisclosures(officialEvidence.symbol, { ...window, sourceIds: ["cninfo"] }), archiveManifestStore: officialDocumentManifestStore, auditLog: audit, clock });
  const newsEventVerifier = new NewsOfficialEventVerifier({ evidenceRegistry: evidence, store: newsEventVerificationStore, auditLog: audit, clock });
  const financialReconciliationBatch = new FinancialReconciliationBatch({ evidenceRegistry: evidence, officialDocumentArchive, officialDocumentText, financialReconciler, officialEvidenceRefresher: (financialEvidence, window) => ingestion.collectOfficialDisclosures(financialEvidence.symbol, { ...window, sourceIds: ["cninfo"] }), archiveManifestStore: officialDocumentManifestStore, reconciliationStore: financialReconciliationStore, batchStore: financialReconciliationBatchStore, auditLog: audit, clock });
  const researchCycle = new ResearchCycle({ ingestion, marketSnapshotStore, evidenceRegistry: evidence, multiAgent, engine, auditLog: audit, cycleStore: researchCycleStore, sourceHealth, financialReconciliationBatch, disclosureContentVerificationBatch, newsEventVerifier, clock, maxDataAgeMs: config.maxDataAgeMs, researchMaxMarketAgeMs: config.researchMaxMarketAgeMs, maxMarketFutureSkewMs: config.researchMaxFutureSkewMs, maxCandidates: config.researchMaxCandidates, detailCandidateLimit: config.researchDetailCandidateLimit, financialVerificationLimit: config.researchFinancialVerificationLimit, disclosureVerificationLimit: config.researchDisclosureVerificationLimit });
  const runtimeMonitor = new RuntimeMonitor({ broker, auditLog: audit, sourceHealth, store: monitoringStore, clock });
  const exitManager = new ExitManager({ auditLog: audit, store: exitPlanStore, clock });
  const tradeReviews = new TradeReviewRegistry({ auditLog: audit, store: tradeReviewStore, clock });
  const incidents = new IncidentManager({ auditLog: audit, store: incidentStore, clock });
  return Object.freeze({ config, audit, broker, evidence, opportunities, strategies, engine, marketAdapter, fallbackMarketAdapter, marketAdapters, officialDisclosureAdapter, cninfoDisclosureAdapter, officialDocumentArchive, officialDocumentText, financialReconciler, financialReconciliationBatch, disclosureContentVerifier, disclosureContentVerificationBatch, newsEventVerifier, newsAdapters, ingestion, marketSnapshotStore, analysisStore, researchCycleStore, monitoringStore, sourceHealthStore, exitPlanStore, tradeReviewStore, incidentStore, officialDocumentManifestStore, officialDocumentExtractionStore, financialReconciliationStore, financialReconciliationBatchStore, disclosureContentVerificationStore, newsEventVerificationStore, sourceHealth, multiAgent, researchCycle, runtimeMonitor, exitManager, tradeReviews, incidents });
}

function localStorePath(projectRoot, relativePath) {
  return path.resolve(projectRoot, relativePath);
}

export { createLocalRuntime, localStorePath };
