import test from "node:test";
import assert from "node:assert/strict";
import { AuditLog } from "../governance/audit_log.js";
import { EvidenceRegistry } from "../data/evidence.js";
import { OpportunityRegistry } from "../discovery/opportunity.js";
import { PaperBroker } from "../execution/paper_broker.js";
import { PaperTradingEngine } from "../operations/paper_trading_engine.js";
import { ResearchCycle } from "../operations/research_cycle.js";

class MemoryStore {
  constructor(value) { this.value = structuredClone(value); }
  read() { return structuredClone(this.value); }
  write(value) { this.value = structuredClone(value); }
}

const now = new Date("2026-01-01T00:02:00Z");
const clock = () => new Date(now);
const snapshot = {
  status: "COMPLETE",
  sourceId: "fixture-market",
  asOf: "2026-01-01T00:01:00Z",
  collectedAt: "2026-01-01T00:01:30Z",
  dataHealthy: true,
  rows: [{ symbol: "600000", name: "浦发银行", market: "SH", industry: "BANK", lastPrice: 10, changePercent: 4, turnover: 500_000_000, volume: 1000, pe: 8, pb: 0.8, marketTimestamp: "2026-01-01T00:01:00Z" }]
};

function createFixture({ storedSnapshot = snapshot, sourceHealth = null, financialReconciliationBatch = null, disclosureContentVerificationBatch = null, newsEventVerifier = null, analyzeSymbol = null, financialVerificationLimit = 2, disclosureVerificationLimit = 2 } = {}) {
  const audit = new AuditLog(clock);
  const evidence = new EvidenceRegistry(clock);
  const opportunities = new OpportunityRegistry(clock);
  const brokerStore = new MemoryStore({ orders: [], positions: [] });
  const broker = new PaperBroker({ clock, store: brokerStore });
  const engine = new PaperTradingEngine({ clock, opportunityRegistry: opportunities, broker, auditLog: audit });
  const snapshotStore = new MemoryStore(storedSnapshot);
  const cycleStore = new MemoryStore([]);
  const ingestion = {
    async collectUniverseSnapshot() { snapshotStore.write(storedSnapshot); return structuredClone(storedSnapshot); },
    async collectNews() { return { status: "COMPLETE", records: [], failures: [], sources: [{ sourceId: "general-news", status: "COMPLETE", fetchedCount: 0, ingestedCount: 0, unlinkedCount: 0, evidenceFailureCount: 0, queryKeyword: null }] }; },
    async collectSymbol() { return { status: "COMPLETE", records: [], failures: [], verification: null }; },
    async collectSymbolNews(symbol, { companyName }) { return { status: "COMPLETE", symbol, keyword: companyName, records: [], failures: [], sources: [{ sourceId: "targeted-news", status: "COMPLETE", fetchedCount: 0, ingestedCount: 0, unlinkedCount: 0, evidenceFailureCount: 0, queryKeyword: companyName }] }; }
  };
  const multiAgent = { analyzeSymbol: analyzeSymbol ?? (({ symbol }) => ({ analysisId: `analysis-${symbol}`, symbol, status: "OBSERVE", blockers: ["NEWS_ANALYSIS_AGENT:NO_DATA"], evidenceIds: [], tradeAuthorization: false })) };
  const researchCycle = new ResearchCycle({ ingestion, marketSnapshotStore: snapshotStore, evidenceRegistry: evidence, multiAgent, engine, auditLog: audit, cycleStore, sourceHealth, financialReconciliationBatch, disclosureContentVerificationBatch, newsEventVerifier, clock, maxDataAgeMs: 300_000, researchMaxMarketAgeMs: 3 * 24 * 60 * 60 * 1000, maxCandidates: 5, detailCandidateLimit: 2, financialVerificationLimit, disclosureVerificationLimit });
  return { audit, evidence, opportunities, brokerStore, cycleStore, researchCycle };
}

test("research cycle creates discovered opportunities without orders or authorization", async () => {
  const fixture = createFixture();
  const result = await fixture.researchCycle.run();
  assert.equal(result.status, "COMPLETE");
  assert.equal(result.tradeAuthorization, false);
  assert.equal(result.orderSubmissionCount, 0);
  assert.equal(result.opportunities.length, 2);
  assert.deepEqual(result.dataQuality, { sourceRowCount: 1, eligibleRowCount: 1, excludedRowCount: 0, excludedSample: [], snapshotAgeMs: 60_000, futureClockSkewMs: 0, maxFutureClockSkewMs: 30_000, researchOnly: false });
  assert.ok(result.opportunities.every((opportunity) => opportunity.state === "DISCOVERED"));
  assert.equal(fixture.opportunities.list().length, 2);
  assert.deepEqual(fixture.brokerStore.read().orders, []);
  assert.equal(fixture.cycleStore.read().length, 1);
  assert.equal(result.news.sources[0].sourceId, "general-news");
  assert.ok(result.opportunities.every((opportunity) => opportunity.targetedNews?.keyword === "浦发银行"));
});

test("research cycle is idempotent for the same snapshot candidates", async () => {
  const fixture = createFixture();
  const first = await fixture.researchCycle.run({ refreshMarket: false, collectNews: false, collectDetails: false });
  const second = await fixture.researchCycle.run({ refreshMarket: false, collectNews: false, collectDetails: false });
  assert.deepEqual(second.opportunities.map((item) => item.opportunityId), first.opportunities.map((item) => item.opportunityId));
  assert.equal(fixture.opportunities.list().length, 2);
  assert.equal(fixture.audit.query({ eventType: "OPPORTUNITY_DISCOVERED" }).length, 2);
});

test("research cycle blocks stale market data before discovery", async () => {
  const fixture = createFixture({ storedSnapshot: { ...snapshot, asOf: "2025-12-25T23:00:00Z", rows: snapshot.rows.map((row) => ({ ...row, marketTimestamp: "2025-12-25T23:00:00Z" })) } });
  const result = await fixture.researchCycle.run({ collectNews: false, collectDetails: false });
  assert.equal(result.status, "BLOCKED");
  assert.equal(result.opportunities.length, 0);
  assert.equal(fixture.opportunities.list().length, 0);
  assert.deepEqual(fixture.brokerStore.read().orders, []);
});

test("research cycle preserves upstream market collection failures instead of misreporting a timestamp error", async () => {
  const failedSnapshot = {
    status: "FAILED",
    rows: [],
    failures: [
      { sourceId: "primary-market", message: "request failed" },
      { sourceId: "backup-market", message: "request timed out" }
    ]
  };
  const fixture = createFixture({ storedSnapshot: failedSnapshot });
  const result = await fixture.researchCycle.run({ collectNews: false, collectDetails: false });
  assert.equal(result.status, "BLOCKED");
  assert.equal(result.failures[0].stage, "market_snapshot");
  assert.match(result.failures[0].message, /Market snapshot collection failed: primary-market: request failed; backup-market: request timed out/u);
  assert.doesNotMatch(result.failures[0].message, /timestamp is invalid/u);
  assert.deepEqual(fixture.brokerStore.read().orders, []);
});

test("research cycle isolates bad rows and continues with eligible symbols", async () => {
  const badRow = { ...snapshot.rows[0], symbol: "000001", name: "停牌样本", lastPrice: "-", turnover: "-", marketTimestamp: "2026-01-01T00:00:00Z" };
  const fixture = createFixture({ storedSnapshot: { ...snapshot, rows: [...snapshot.rows, badRow] } });
  const result = await fixture.researchCycle.run({ collectNews: false, collectDetails: false });
  assert.equal(result.status, "COMPLETE");
  assert.equal(result.dataQuality.excludedRowCount, 1);
  assert.equal(result.dataQuality.eligibleRowCount, 1);
  assert.equal(result.opportunities.length, 2);
});

test("research cycle analyzes recent closed-market data but labels opportunities research-only", async () => {
  const closedSnapshot = { ...snapshot, asOf: "2026-01-01T00:30:00Z", collectedAt: "2026-01-01T00:31:00Z", rows: snapshot.rows.map((row) => ({ ...row, marketTimestamp: "2026-01-01T00:30:00Z" })) };
  const fixture = createFixture({ storedSnapshot: closedSnapshot });
  fixture.researchCycle.clock = () => new Date("2026-01-01T02:00:00Z");
  const result = await fixture.researchCycle.run({ refreshMarket: false, collectNews: false, collectDetails: false });
  assert.equal(result.status, "COMPLETE");
  assert.equal(result.dataQuality.researchOnly, true);
  assert.ok(fixture.opportunities.list().every((opportunity) => opportunity.researchOnly));
  assert.ok(fixture.opportunities.list().every((opportunity) => opportunity.risks.includes("market_data_not_realtime_research_only")));
});

test("research cycle persists a bounded source-health summary", async () => {
  const sourceHealth = { report() { return { state: "DEGRADED", sourceCount: 1, healthyCount: 0, degradedCount: 1, failedCount: 0, sources: [{ sourceId: "fixture-market", operation: "market_snapshot", state: "DEGRADED", successRate: 0.5, consecutiveFailures: 1, lastObservedAt: "2026-01-01T00:01:00Z" }], recentObservations: new Array(100).fill({ ignored: true }) }; } };
  const fixture = createFixture({ sourceHealth });
  const result = await fixture.researchCycle.run({ collectNews: false, collectDetails: false });
  assert.equal(result.sourceHealth.state, "DEGRADED");
  assert.equal(result.sourceHealth.sources.length, 1);
  assert.equal("recentObservations" in result.sourceHealth, false);
  assert.equal(fixture.audit.query({ eventType: "RESEARCH_CYCLE_COMPLETED" })[0].payload.sourceHealthState, "DEGRADED");
});

test("research cycle completes bounded verification before agent analysis", async () => {
  const sequence = [];
  const financialReconciliationBatch = { async run(options) {
    sequence.push("financial");
    assert.deepEqual(options, { symbols: ["600000"], limit: 1, maxDocuments: 1 });
    return { batchId: "financial-batch", status: "COMPLETE", filters: options, summary: { selected: 1, covered: 1, coverageRate: 1, documentsAttempted: 1, documentLimit: 1 }, results: [{ status: "MATCHED", financialEvidenceId: "financial-1" }] };
  } };
  const disclosureContentVerificationBatch = { async run(options) {
    sequence.push("disclosure");
    assert.deepEqual(options, { symbol: "600000", limit: 1, maxDocuments: 1 });
    return { batchId: "disclosure-batch", status: "COMPLETE", filters: options, summary: { selected: 1, covered: 1, coverageRate: 1, documentsAttempted: 1, documentLimit: 1 }, results: [{ status: "MATCHED", title: "公告" }] };
  } };
  const fixture = createFixture({
    financialReconciliationBatch,
    disclosureContentVerificationBatch,
    financialVerificationLimit: 1,
    disclosureVerificationLimit: 1,
    analyzeSymbol: ({ symbol }) => {
      sequence.push("analysis");
      return { analysisId: `analysis-${symbol}`, symbol, status: "OBSERVE", blockers: [], evidenceIds: [], tradeAuthorization: false };
    }
  });
  const result = await fixture.researchCycle.run({ collectNews: false });
  assert.equal(result.status, "COMPLETE");
  assert.deepEqual(sequence, ["financial", "disclosure", "analysis", "financial", "disclosure", "analysis"]);
  assert.equal(result.verification.summary.status, "COMPLETE");
  assert.equal(result.verification.candidates.length, 2);
  assert.equal(result.opportunities[0].verification.financial.summary.coverageRate, 1);
  assert.equal(fixture.audit.query({ eventType: "RESEARCH_CANDIDATE_VERIFICATION_COMPLETED" }).length, 2);
  assert.deepEqual(fixture.brokerStore.read().orders, []);
});

test("research cycle isolates verification failures and continues other work", async () => {
  const financialReconciliationBatch = { async run() { throw new Error("financial PDF unavailable"); } };
  const disclosureContentVerificationBatch = { async run(options) { return { batchId: "disclosure-failed", status: "FAILED", filters: options, summary: { selected: 1, covered: 0, coverageRate: 0, documentsAttempted: 1, documentLimit: 1 }, results: [{ status: "FAILED", title: "公告", reason: "extraction failed", attempts: [] }] }; } };
  const fixture = createFixture({ financialReconciliationBatch, disclosureContentVerificationBatch, financialVerificationLimit: 1, disclosureVerificationLimit: 1 });
  const result = await fixture.researchCycle.run({ collectNews: false });
  assert.equal(result.status, "PARTIAL");
  assert.equal(result.opportunities.length, 2);
  assert.equal(result.analyses.length, 2);
  assert.equal(result.verification.summary.status, "FAILED");
  assert.ok(result.failures.some((failure) => failure.stage === "financial_verification" && failure.message === "financial PDF unavailable"));
  assert.ok(result.failures.some((failure) => failure.stage === "disclosure_content_verification" && failure.message === "extraction failed"));
  assert.deepEqual(fixture.brokerStore.read().orders, []);
});

test("research cycle skips verification when detailed collection is disabled", async () => {
  let verificationCalls = 0;
  const service = { async run() { verificationCalls += 1; throw new Error("must not run"); } };
  const fixture = createFixture({ financialReconciliationBatch: service, disclosureContentVerificationBatch: service });
  const result = await fixture.researchCycle.run({ collectNews: false, collectDetails: false });
  assert.equal(result.status, "COMPLETE");
  assert.equal(verificationCalls, 0);
  assert.equal(result.verification.summary.status, "SKIPPED");
  assert.ok(result.opportunities.every((opportunity) => opportunity.verification === null));
  assert.deepEqual(fixture.brokerStore.read().orders, []);
});

test("research cycle verifies news events before agent analysis", async () => {
  const sequence = [];
  const newsEventVerifier = { verifySymbol(symbol) { sequence.push(`news:${symbol}`); return { verificationId: `news-verification-${symbol}`, status: "COMPLETE", summary: { selected: 1, matched: 1, unmatched: 0, coverageRate: 1, anchorCount: 1 } }; } };
  const fixture = createFixture({
    newsEventVerifier,
    analyzeSymbol: ({ symbol }) => {
      sequence.push(`analysis:${symbol}`);
      return { analysisId: `analysis-${symbol}`, symbol, status: "OBSERVE", blockers: [], evidenceIds: [], tradeAuthorization: false };
    }
  });
  const result = await fixture.researchCycle.run({ collectNews: false });
  assert.deepEqual(sequence, ["news:600000", "analysis:600000", "news:600000", "analysis:600000"]);
  assert.equal(result.verification.candidates[0].newsEvents.summary.coverageRate, 1);
  assert.deepEqual(fixture.brokerStore.read().orders, []);
});

test("research cycle accepts bounded market clock skew and records it", async () => {
  const futureSnapshot = { ...snapshot, asOf: "2026-01-01T00:02:05Z", collectedAt: "2026-01-01T00:02:00Z", rows: snapshot.rows.map((row) => ({ ...row, marketTimestamp: "2026-01-01T00:02:05Z" })) };
  const fixture = createFixture({ storedSnapshot: futureSnapshot });
  const result = await fixture.researchCycle.run({ collectNews: false, collectDetails: false });
  assert.equal(result.status, "COMPLETE");
  assert.equal(result.dataQuality.snapshotAgeMs, 0);
  assert.equal(result.dataQuality.futureClockSkewMs, 5_000);
  assert.equal(result.opportunities.length, 2);
  assert.deepEqual(fixture.brokerStore.read().orders, []);
});
