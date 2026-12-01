import fs from "node:fs";
import path from "node:path";
import { managedLlmConfig } from "./model_settings.js";
import { loadCollectionConfig } from "./collection_config.js";
import { loadBusinessConfig } from "./business_config.js";
import { loadQuoteConfig } from "./quote_config.js";
import { readProductSettings } from "../storage/product_store.js";

class RuntimeConfigError extends Error {
  constructor(message) {
    super(message);
    this.name = "RuntimeConfigError";
  }
}

function parseEnvFile(filePath) {
  if (!fs.existsSync(filePath)) return {};
  const values = {};
  for (const line of fs.readFileSync(filePath, "utf8").split(/\r?\n/u)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const separator = trimmed.indexOf("=");
    if (separator <= 0) continue;
    const key = trimmed.slice(0, separator).trim();
    let value = trimmed.slice(separator + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    values[key] = value;
  }
  return values;
}

function resolveProjectPath(projectRoot, configuredPath) {
  const root = path.resolve(projectRoot);
  const resolved = path.resolve(root, configuredPath);
  const relative = path.relative(root, resolved);
  if (relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new RuntimeConfigError(`Configured storage path must stay inside the project directory: ${configuredPath}`);
  }
  return resolved;
}

function loadRuntimeConfig({ projectRoot = process.cwd(), env = process.env, envFilePath } = {}) {
  const root = path.resolve(projectRoot);
  const filePath = envFilePath ? path.resolve(envFilePath) : path.join(root, ".env");
  const fileValues = parseEnvFile(filePath);
  const value = (key, fallback) => env[key] ?? fileValues[key] ?? fallback;
  const mode = value("APP_MODE", "paper");
  const dataNetwork = value("DATA_NETWORK_ENABLED", "false");
  if (!["true", "false"].includes(dataNetwork)) throw new RuntimeConfigError("DATA_NETWORK_ENABLED must be true or false");
  if (mode !== "paper") {
    throw new RuntimeConfigError("Only APP_MODE=paper is supported until live trading is explicitly authorized");
  }
  const storageDirectory = resolveProjectPath(root, value("STORAGE_DIR", "var/data"));
  const storageRelativePath = path.relative(root, storageDirectory);
  const defaultStoragePath = (fileName) => path.join(storageRelativePath, fileName);
  const productDatabaseFile = resolveProjectPath(root, value("PRODUCT_DATABASE_FILE", defaultStoragePath("product.sqlite")));
  const productSettings = readProductSettings(productDatabaseFile, "services");
  const serviceValues = { ...fileValues, ...env, ...(productSettings ? {
    QUOTE_NETWORK_ENABLED: String(productSettings.quoteNetworkEnabled), COLLECTION_NETWORK_ENABLED: String(productSettings.collectionNetworkEnabled),
    BUSINESS_SCHEDULE_ENABLED: String(productSettings.enabled), BUSINESS_SYMBOLS: productSettings.symbols.join(","),
    BUSINESS_AUTO_LLM: String(productSettings.autoLlm), BUSINESS_AUTO_SEARCH: String(productSettings.autoSearch),
    BUSINESS_MARKET_INTERVAL_MIN: String(productSettings.marketIntervalMin), BUSINESS_NEWS_INTERVAL_MIN: String(productSettings.newsIntervalMin),
    BUSINESS_FINANCIAL_INTERVAL_MIN: String(productSettings.financialIntervalMin)
  } : {}) };
  const llmSettingsFile = resolveProjectPath(root, value("LLM_SETTINGS_FILE", defaultStoragePath("model-settings.json")));
  const llmSecretKeyFile = resolveProjectPath(root, value("LLM_SECRET_KEY_FILE", defaultStoragePath("model-vault.key")));
  const config = Object.freeze({
    projectRoot: root,
    envFilePath: filePath,
    mode,
    dataNetworkEnabled: dataNetwork === "true",
    llm: managedLlmConfig({ values: { ...fileValues, ...env }, filePath: llmSettingsFile, keyFilePath: llmSecretKeyFile }),
    llmSettingsFile,
    llmSecretKeyFile,
    llmDiagnosticsBudgetFile: resolveProjectPath(root, value("LLM_DIAGNOSTICS_BUDGET_FILE", defaultStoragePath("model-diagnostics-budget.json"))),
    collection: loadCollectionConfig(serviceValues),
    business: loadBusinessConfig(serviceValues),
    quotes: loadQuoteConfig(serviceValues),
    quoteCacheFile: resolveProjectPath(root, value("QUOTE_CACHE_FILE", defaultStoragePath("quote-cache.json"))),
    indexCacheFile: resolveProjectPath(root, value("INDEX_CACHE_FILE", defaultStoragePath("index-cache.json"))),
    businessStateFile: resolveProjectPath(root, value("BUSINESS_STATE_FILE", defaultStoragePath("business-schedule.json"))),
    businessRunsFile: resolveProjectPath(root, value("BUSINESS_RUNS_FILE", defaultStoragePath("business-runs.json"))),
    forecastsFile: resolveProjectPath(root, value("FORECASTS_FILE", defaultStoragePath("forecasts.json"))),
    collaborationsFile: resolveProjectPath(root, value("COLLABORATIONS_FILE", defaultStoragePath("collaborations.json"))),
    collectionCacheFile: resolveProjectPath(root, value("COLLECTION_CACHE_FILE", defaultStoragePath("collection-cache.json"))),
    interpretationCacheFile: resolveProjectPath(root, value("INTERPRETATION_CACHE_FILE", defaultStoragePath("interpretations.json"))),
    searchBudgetFile: resolveProjectPath(root, value("SEARCH_BUDGET_FILE", defaultStoragePath("search-budget.json"))),
    storageDirectory,
    productDatabaseFile,
    auditFile: resolveProjectPath(root, value("AUDIT_FILE", defaultStoragePath("audit.json"))),
    brokerFile: resolveProjectPath(root, value("BROKER_FILE", defaultStoragePath("paper-broker.json"))),
    evidenceFile: resolveProjectPath(root, value("EVIDENCE_FILE", defaultStoragePath("evidence.json"))),
    opportunityFile: resolveProjectPath(root, value("OPPORTUNITY_FILE", defaultStoragePath("opportunities.json"))),
    strategyFile: resolveProjectPath(root, value("STRATEGY_FILE", defaultStoragePath("strategies.json"))),
    marketSnapshotFile: resolveProjectPath(root, value("MARKET_SNAPSHOT_FILE", defaultStoragePath("market-snapshot.json"))),
    analysisFile: resolveProjectPath(root, value("ANALYSIS_FILE", defaultStoragePath("agent-analysis.json"))),
    barsFile: resolveProjectPath(root, value("BARS_FILE", defaultStoragePath("bars.json"))),
    llmBudgetFile: resolveProjectPath(root, value("LLM_BUDGET_FILE", defaultStoragePath("llm-budget.json"))),
    workflowReportFile: resolveProjectPath(root, value("WORKFLOW_REPORT_FILE", defaultStoragePath("workflow-report.json"))),
    workflowHtmlFile: resolveProjectPath(root, value("WORKFLOW_HTML_FILE", defaultStoragePath("workflow-report.html"))),
    barsFile: resolveProjectPath(root, value("BARS_FILE", defaultStoragePath("bars.json"))),
    workflowReportFile: resolveProjectPath(root, value("WORKFLOW_REPORT_FILE", defaultStoragePath("workflow-report.json"))),
    workflowHtmlFile: resolveProjectPath(root, value("WORKFLOW_HTML_FILE", defaultStoragePath("workflow-report.html"))),
    researchCycleFile: resolveProjectPath(root, value("RESEARCH_CYCLE_FILE", defaultStoragePath("research-cycles.json"))),
    monitoringFile: resolveProjectPath(root, value("MONITORING_FILE", defaultStoragePath("monitoring-reports.json"))),
    sourceHealthFile: resolveProjectPath(root, value("SOURCE_HEALTH_FILE", defaultStoragePath("source-health.json"))),
    exitPlanFile: resolveProjectPath(root, value("EXIT_PLAN_FILE", defaultStoragePath("exit-plans.json"))),
    tradeReviewFile: resolveProjectPath(root, value("TRADE_REVIEW_FILE", defaultStoragePath("trade-reviews.json"))),
    incidentFile: resolveProjectPath(root, value("INCIDENT_FILE", defaultStoragePath("incidents.json"))),
    officialDocumentDirectory: resolveProjectPath(root, value("OFFICIAL_DOCUMENT_DIR", defaultStoragePath("official-documents"))),
    officialDocumentManifestFile: resolveProjectPath(root, value("OFFICIAL_DOCUMENT_MANIFEST_FILE", defaultStoragePath("official-document-manifest.json"))),
    officialDocumentTextDirectory: resolveProjectPath(root, value("OFFICIAL_DOCUMENT_TEXT_DIR", defaultStoragePath("official-document-text"))),
    officialDocumentExtractionFile: resolveProjectPath(root, value("OFFICIAL_DOCUMENT_EXTRACTION_FILE", defaultStoragePath("official-document-extractions.json"))),
    financialReconciliationFile: resolveProjectPath(root, value("FINANCIAL_RECONCILIATION_FILE", defaultStoragePath("financial-reconciliations.json"))),
    financialReconciliationBatchFile: resolveProjectPath(root, value("FINANCIAL_RECONCILIATION_BATCH_FILE", defaultStoragePath("financial-reconciliation-batches.json"))),
    disclosureContentVerificationFile: resolveProjectPath(root, value("DISCLOSURE_CONTENT_VERIFICATION_FILE", defaultStoragePath("disclosure-content-verifications.json"))),
    newsEventVerificationFile: resolveProjectPath(root, value("NEWS_EVENT_VERIFICATION_FILE", defaultStoragePath("news-event-verifications.json"))),
    pdfTemporaryDirectory: resolveProjectPath(root, value("PDF_TEMP_DIR", "tmp/pdfs")),
    pdfPythonExecutable: value("PDF_PYTHON_EXECUTABLE", "python"),
    pdfExtractionTimeoutMs: Number(value("PDF_EXTRACTION_TIMEOUT_MS", "120000")),
    officialDocumentTextMaxBytes: Number(value("OFFICIAL_DOCUMENT_TEXT_MAX_BYTES", "52428800")),
    officialDocumentMaxBytes: Number(value("OFFICIAL_DOCUMENT_MAX_BYTES", "26214400")),
    officialDocumentBatchSize: Number(value("OFFICIAL_DOCUMENT_BATCH_SIZE", "10")),
    financialReconciliationBatchSize: Number(value("FINANCIAL_RECONCILIATION_BATCH_SIZE", "20")),
    researchMaxCandidates: Number(value("RESEARCH_MAX_CANDIDATES", "10")),
    researchDetailCandidateLimit: Number(value("RESEARCH_DETAIL_CANDIDATE_LIMIT", "5")),
    researchFinancialVerificationLimit: Number(value("RESEARCH_FINANCIAL_VERIFICATION_LIMIT", "2")),
    researchDisclosureVerificationLimit: Number(value("RESEARCH_DISCLOSURE_VERIFICATION_LIMIT", "2")),
    researchMaxMarketAgeMs: Number(value("RESEARCH_MAX_MARKET_AGE_MS", "259200000")),
    researchMaxFutureSkewMs: Number(value("RESEARCH_MAX_FUTURE_SKEW_MS", "30000")),
    realSourceTimeoutMs: Number(value("REAL_SOURCE_TIMEOUT_MS", "15000")),
    sourceHealthHistoryLimit: Number(value("SOURCE_HEALTH_HISTORY_LIMIT", "1000")),
    sourceHealthFailureThreshold: Number(value("SOURCE_HEALTH_FAILURE_THRESHOLD", "3")),
    sourceHealthEmptyThreshold: Number(value("SOURCE_HEALTH_EMPTY_THRESHOLD", "3")),
    sourceHealthLatencyWarningMs: Number(value("SOURCE_HEALTH_LATENCY_WARNING_MS", "10000")),
    newsFeeds: value("NEWS_FEEDS", "").split(",").map((feed) => feed.trim()).filter(Boolean),
    maxDataAgeMs: Number(value("MAX_DATA_AGE_MS", "300000"))
  });
  if (typeof config.pdfPythonExecutable !== "string" || config.pdfPythonExecutable.trim().length === 0) throw new RuntimeConfigError("PDF_PYTHON_EXECUTABLE must not be empty");
  if (![config.maxDataAgeMs, config.realSourceTimeoutMs, config.officialDocumentMaxBytes, config.officialDocumentBatchSize, config.financialReconciliationBatchSize, config.officialDocumentTextMaxBytes, config.pdfExtractionTimeoutMs, config.researchMaxCandidates, config.researchDetailCandidateLimit, config.researchFinancialVerificationLimit, config.researchDisclosureVerificationLimit, config.researchMaxMarketAgeMs, config.sourceHealthHistoryLimit, config.sourceHealthFailureThreshold, config.sourceHealthEmptyThreshold, config.sourceHealthLatencyWarningMs].every((number) => Number.isSafeInteger(number) && number > 0) || !Number.isSafeInteger(config.researchMaxFutureSkewMs) || config.researchMaxFutureSkewMs < 0) {
    throw new RuntimeConfigError("Numeric runtime limits must be positive integers");
  }
  return config;
}

export { RuntimeConfigError, loadRuntimeConfig, parseEnvFile, resolveProjectPath };
