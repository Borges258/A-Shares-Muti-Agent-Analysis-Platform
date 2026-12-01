class IngestionError extends Error {
  constructor(message) {
    super(message);
    this.name = "IngestionError";
  }
}

function ingestRecord(evidenceRegistry, record) {
  if (!record?.content || !record?.publishedAt || !record?.collectedAt || !record?.canonicalUrl) {
    throw new IngestionError("Normalized source record is missing evidence fields");
  }
  return evidenceRegistry.ingest({
    sourceId: record.sourceId,
    sourceType: record.sourceType,
    canonicalUrl: record.canonicalUrl,
    publishedAt: record.publishedAt,
    collectedAt: record.collectedAt,
    content: record.content,
    symbol: record.symbol ?? null,
    supports: record.supports ?? [],
    contradicts: record.contradicts ?? [],
    metadata: {
      title: record.title ?? null,
      companyName: record.companyName ?? null,
      announcementId: record.announcementId ?? null,
      reportDate: record.reportDate ?? null,
      noticeDate: record.noticeDate ?? record.publishedAt ?? null,
      reportType: record.reportType ?? null,
      eps: record.eps ?? null,
      operatingRevenue: record.operatingRevenue ?? null,
      netProfit: record.netProfit ?? null,
      revenueGrowth: record.revenueGrowth ?? null,
      netProfitGrowth: record.netProfitGrowth ?? null,
      roe: record.roe ?? null,
      debtRatio: record.debtRatio ?? null,
      operatingCashFlow: record.operatingCashFlow ?? null,
      raw: record.raw ?? null,
      ...(record.metadata ?? {})
    }
  });
}

function recordSourceHealth(sourceHealth, failures, observation) {
  if (!sourceHealth) return;
  try {
    sourceHealth.record(observation);
  } catch (error) {
    failures.push({ sourceId: observation.sourceId, operation: observation.operation, stage: "source_health", message: error.message });
  }
}

import { linkNewsToUniverse } from "./news_linker.js";
import { verifyDisclosureEvidence } from "./disclosure_verifier.js";

class RealDataIngestionService {
  constructor({ marketAdapter, marketAdapters = null, officialDisclosureAdapter = null, officialDisclosureAdapters = null, evidenceRegistry, newsAdapters = [], snapshotStore = null, sourceHealth = null } = {}) {
    if (!marketAdapter || typeof marketAdapter.fetchUniverse !== "function") throw new IngestionError("marketAdapter is required");
    if (!evidenceRegistry || typeof evidenceRegistry.ingest !== "function") throw new IngestionError("evidenceRegistry is required");
    this.marketAdapter = marketAdapter;
    this.marketAdapters = marketAdapters ?? [marketAdapter];
    if (!Array.isArray(this.marketAdapters) || this.marketAdapters.length === 0 || this.marketAdapters.some((adapter) => !adapter || (typeof adapter.fetchSnapshot !== "function" && typeof adapter.fetchUniverse !== "function"))) {
      throw new IngestionError("marketAdapters must contain at least one market data adapter");
    }
    this.officialDisclosureAdapters = officialDisclosureAdapters ?? (officialDisclosureAdapter ? [officialDisclosureAdapter] : []);
    this.evidenceRegistry = evidenceRegistry;
    this.newsAdapters = [...newsAdapters];
    this.snapshotStore = snapshotStore;
    this.sourceHealth = sourceHealth;
  }

  async collectSymbol(symbol, { announcements = true, financialReports = true, officialDisclosures = true } = {}) {
    const records = [];
    const failures = [];
    const collect = async (kind, sourceId, fetcher) => {
      const startedAt = Date.now();
      try {
        const sourceRecords = await fetcher();
        if (!Array.isArray(sourceRecords)) throw new IngestionError(`${sourceId} ${kind} source returned a non-array response`);
        recordSourceHealth(this.sourceHealth, failures, { sourceId, operation: kind, success: true, latencyMs: Date.now() - startedAt, recordCount: sourceRecords.length, records: sourceRecords });
        for (const sourceRecord of sourceRecords) {
          try {
            records.push({ kind, source: sourceRecord, evidence: ingestRecord(this.evidenceRegistry, sourceRecord) });
          } catch (error) {
            failures.push({ kind, symbol, stage: "evidence", message: error.message });
          }
        }
      } catch (error) {
        recordSourceHealth(this.sourceHealth, failures, { sourceId, operation: kind, success: false, latencyMs: Date.now() - startedAt, recordCount: 0, error });
        failures.push({ kind, symbol, stage: "source", message: error.message });
      }
    };
    if (announcements && typeof this.marketAdapter.fetchAnnouncements === "function") await collect("announcement", this.marketAdapter.sourceId, () => this.marketAdapter.fetchAnnouncements(symbol));
    if (financialReports && typeof this.marketAdapter.fetchFinancialReports === "function") await collect("financial_report", this.marketAdapter.sourceId, () => this.marketAdapter.fetchFinancialReports(symbol));
    if (officialDisclosures) {
      for (const adapter of this.officialDisclosureAdapters) {
        const sourceId = typeof adapter.sourceIdForSymbol === "function" ? adapter.sourceIdForSymbol(symbol) : adapter.sourceId ?? "official-disclosure";
        await collect("official_disclosure", sourceId, () => adapter.fetchAnnouncements(symbol));
      }
    }
    const verification = this.officialDisclosureAdapters.length > 0 ? verifyDisclosureEvidence(this.evidenceRegistry, symbol) : null;
    return { status: failures.length === 0 ? "COMPLETE" : records.length > 0 ? "PARTIAL" : "FAILED", symbol, records, failures, verification };
  }

  async collectOfficialDisclosures(symbol, { startDate, endDate, sourceIds = [] } = {}) {
    if (!/^\d{6}$/u.test(symbol ?? "")) throw new IngestionError("A-share symbol must be a six-digit code");
    if (!Array.isArray(sourceIds)) throw new IngestionError("sourceIds must be an array");
    const selected = this.officialDisclosureAdapters.filter((adapter) => {
      const resolvedSourceId = typeof adapter.sourceIdForSymbol === "function" ? adapter.sourceIdForSymbol(symbol) : adapter.sourceId;
      return sourceIds.length === 0 || sourceIds.includes(adapter.sourceId) || sourceIds.includes(resolvedSourceId);
    });
    const records = [];
    const failures = [];
    const sources = [];
    for (const adapter of selected) {
      const startedAt = Date.now();
      const sourceId = typeof adapter.sourceIdForSymbol === "function" ? adapter.sourceIdForSymbol(symbol) : adapter.sourceId ?? "official-disclosure";
      const source = { sourceId, fetchedCount: 0, ingestedCount: 0, status: "COMPLETE" };
      try {
        const sourceRecords = await adapter.fetchAnnouncements(symbol, { startDate, endDate });
        if (!Array.isArray(sourceRecords)) throw new IngestionError(`${source.sourceId} targeted official disclosure source returned a non-array response`);
        source.fetchedCount = sourceRecords.length;
        recordSourceHealth(this.sourceHealth, failures, { sourceId: source.sourceId, operation: "targeted_official_disclosure", success: true, latencyMs: Date.now() - startedAt, recordCount: sourceRecords.length, records: sourceRecords });
        for (const sourceRecord of sourceRecords) {
          try {
            records.push({ kind: "official_disclosure", source: sourceRecord, evidence: ingestRecord(this.evidenceRegistry, sourceRecord) });
            source.ingestedCount += 1;
          } catch (error) {
            failures.push({ sourceId: source.sourceId, kind: "official_disclosure", symbol, stage: "evidence", message: error.message });
            source.status = "PARTIAL";
          }
        }
      } catch (error) {
        recordSourceHealth(this.sourceHealth, failures, { sourceId: source.sourceId, operation: "targeted_official_disclosure", success: false, latencyMs: Date.now() - startedAt, recordCount: 0, error });
        failures.push({ sourceId: source.sourceId, kind: "official_disclosure", symbol, stage: "source", message: error.message });
        source.status = "FAILED";
      }
      sources.push(source);
    }
    const verification = selected.length > 0 ? verifyDisclosureEvidence(this.evidenceRegistry, symbol) : null;
    return { status: failures.length === 0 ? "COMPLETE" : records.length > 0 ? "PARTIAL" : "FAILED", symbol, records, failures, sources, verification };
  }

  async collectNews({ universe = [], keyword = "", requireExactLink = false, requireMaterialLink = false, adapters = this.newsAdapters } = {}) {
    const records = [];
    const failures = [];
    const sources = [];
    const selectedAdapters = keyword ? adapters : adapters.filter((adapter) => adapter.supportsGeneralNews !== false);
    for (const adapter of selectedAdapters) {
      const source = { sourceId: adapter.sourceId, queryKeyword: keyword || null, fetchedCount: 0, ingestedCount: 0, unlinkedCount: 0, incidentalCount: 0, rejectedExistingCount: 0, evidenceFailureCount: 0, status: "COMPLETE" };
      const startedAt = Date.now();
      try {
        const sourceRecords = await adapter.fetchNews({ keyword });
        if (!Array.isArray(sourceRecords)) throw new IngestionError(`${adapter.sourceId} news source returned a non-array response`);
        source.fetchedCount = sourceRecords.length;
        recordSourceHealth(this.sourceHealth, failures, { sourceId: adapter.sourceId, operation: keyword ? "targeted_news" : "general_news", success: true, latencyMs: Date.now() - startedAt, recordCount: sourceRecords.length, records: sourceRecords });
        for (const sourceRecord of sourceRecords) {
          try {
            const links = linkNewsToUniverse(sourceRecord, universe);
            if (requireExactLink && links.length === 0) {
              source.unlinkedCount += 1;
              continue;
            }
            const materialLinks = links.filter((link) => link.linkStrength !== "MENTION");
            if (requireMaterialLink && materialLinks.length === 0) {
              source.incidentalCount += 1;
              const existing = this.evidenceRegistry.list().find((record) => record.sourceId === sourceRecord.sourceId && record.canonicalUrl === sourceRecord.canonicalUrl);
              if (existing && existing.status !== "REJECTED") {
                this.evidenceRegistry.verify(existing.evidenceId, { status: "REJECTED", verifierRole: "NEWS_LINK_RELEVANCE_GATE", verificationScope: "GENERAL", verificationNote: "The item mentions the issuer only as an incidental, ambiguous, or counterparty reference and is excluded from issuer news analysis." });
                source.rejectedExistingCount += 1;
              }
              continue;
            }
            const persistedLinks = requireMaterialLink ? materialLinks : links;
            const linkedRecord = { ...sourceRecord, symbol: persistedLinks.length === 1 ? persistedLinks[0].symbol : sourceRecord.symbol ?? null, metadata: { ...(sourceRecord.metadata ?? {}), title: sourceRecord.title ?? sourceRecord.metadata?.title ?? null, linkedSymbols: persistedLinks } };
            let storedEvidence = ingestRecord(this.evidenceRegistry, linkedRecord);
            if (storedEvidence.status === "REJECTED" && storedEvidence.verification?.verifierRole === "NEWS_LINK_RELEVANCE_GATE") {
              storedEvidence = this.evidenceRegistry.verify(storedEvidence.evidenceId, { status: "PENDING", verifierRole: "NEWS_LINK_RELEVANCE_GATE", verificationScope: "GENERAL", verificationNote: "The item now passes the current issuer relevance gate and requires independent content verification." });
            }
            records.push({ kind: "news", source: linkedRecord, evidence: storedEvidence });
            source.ingestedCount += 1;
          } catch (error) {
            failures.push({ sourceId: adapter.sourceId, stage: "evidence", message: error.message });
            source.evidenceFailureCount += 1;
            source.status = "PARTIAL";
          }
        }
      } catch (error) {
        recordSourceHealth(this.sourceHealth, failures, { sourceId: adapter.sourceId, operation: keyword ? "targeted_news" : "general_news", success: false, latencyMs: Date.now() - startedAt, recordCount: 0, error });
        failures.push({ sourceId: adapter.sourceId, stage: "source", message: error.message });
        source.status = "FAILED";
      }
      sources.push(source);
    }
    return { status: failures.length === 0 ? "COMPLETE" : records.length > 0 ? "PARTIAL" : "FAILED", records, failures, sources };
  }

  async collectSymbolNews(symbol, { companyName } = {}) {
    if (!/^\d{6}$/u.test(symbol ?? "")) throw new IngestionError("A-share symbol must be a six-digit code");
    const keyword = typeof companyName === "string" && companyName.trim().length >= 2 ? companyName.trim() : symbol;
    const adapters = this.newsAdapters.filter((adapter) => adapter.supportsKeywordSearch === true);
    if (adapters.length === 0) return { status: "UNAVAILABLE", records: [], failures: [], sources: [], symbol, keyword };
    const result = await this.collectNews({ universe: [{ symbol, name: companyName ?? null }], keyword, requireExactLink: true, requireMaterialLink: true, adapters });
    return { ...result, symbol, keyword };
  }

  async collectUniverseSnapshot() {
    const failures = [];
    const attemptedSources = [];
    for (const [index, adapter] of this.marketAdapters.entries()) {
      const sourceId = adapter.sourceId ?? `market-source-${index + 1}`;
      const startedAt = Date.now();
      attemptedSources.push(sourceId);
      try {
        const marketSnapshot = typeof adapter.fetchSnapshot === "function"
          ? await adapter.fetchSnapshot()
          : { rows: await adapter.fetchUniverse(), asOf: null, dataHealthy: false };
        if (!Array.isArray(marketSnapshot?.rows)) throw new IngestionError(`${sourceId} market snapshot has no rows array`);
        if (marketSnapshot.rows.length === 0) throw new IngestionError(`${sourceId} market snapshot is empty`);
        if (marketSnapshot.dataHealthy !== true || typeof marketSnapshot.asOf !== "string" || Number.isNaN(new Date(marketSnapshot.asOf).valueOf())) {
          throw new IngestionError(`${sourceId} market snapshot failed timestamp or data-health validation`);
        }
        recordSourceHealth(this.sourceHealth, failures, { sourceId, operation: "market_snapshot", success: true, latencyMs: Date.now() - startedAt, recordCount: marketSnapshot.rows.length, records: marketSnapshot.rows });
        const snapshot = {
          ...marketSnapshot,
          status: "COMPLETE",
          sourceId: marketSnapshot.sourceId ?? sourceId,
          selectedSourceId: sourceId,
          fallbackUsed: index > 0,
          attemptedSources: [...attemptedSources],
          collectedAt: marketSnapshot.collectedAt ?? new Date().toISOString(),
          rowCount: marketSnapshot.rows.length,
          rows: marketSnapshot.rows,
          ...(failures.length > 0 ? { failures } : {})
        };
        this.snapshotStore?.write(snapshot);
        return snapshot;
      } catch (error) {
        recordSourceHealth(this.sourceHealth, failures, { sourceId, operation: "market_snapshot", success: false, latencyMs: Date.now() - startedAt, recordCount: 0, error });
        failures.push({ sourceId, operation: "market_snapshot", stage: "source", message: error.message });
      }
    }
    return { status: "FAILED", sourceId: null, selectedSourceId: null, fallbackUsed: false, attemptedSources, collectedAt: new Date().toISOString(), rowCount: 0, rows: [], failures };
  }
}

export { IngestionError, RealDataIngestionService, ingestRecord, recordSourceHealth };
