import test from "node:test";
import assert from "node:assert/strict";
import { InMemoryMarketDataAdapter, MarketDataAdapter } from "../data/market_data_adapter.js";
import { partitionSnapshotRows, ScannerError, scanMarket, scanSnapshot } from "../discovery/market_scanner.js";

const snapshot = {
  asOf: "2026-01-01T00:00:00Z",
  dataHealthy: true,
  rows: [
    { symbol: "600000", industry: "BANK", lastPrice: 10, turnover: 1000000, marketTimestamp: "2026-01-01T00:00:00Z" },
    { symbol: "000001", industry: "BANK", lastPrice: 0, turnover: 1000000, marketTimestamp: "2026-01-01T00:00:00Z" },
    { symbol: "300000", industry: "TECH", lastPrice: 20, turnover: 500000, marketTimestamp: "2026-01-01T00:00:00Z" }
  ]
};

const detector = (row) => row.symbol === "600000" ? [{ type: "VOLUME_ANOMALY", reason: "turnover expansion", evidenceIds: ["quote-1"], candidateStrategies: ["trend-v1"], risks: ["gap"] }] : [];

test("scanner only emits candidates from healthy, current and valid rows", async () => {
  const adapter = new InMemoryMarketDataAdapter({ snapshot });
  const candidates = await scanMarket(adapter, { now: new Date("2026-01-01T00:01:00Z"), detector });
  assert.equal(candidates.length, 1);
  assert.equal(candidates[0].symbol, "600000");
  assert.equal(candidates[0].candidateStrategies[0], "trend-v1");
});

test("stale or unhealthy snapshots are isolated rather than treated as normal data", () => {
  assert.throws(() => scanSnapshot({ ...snapshot, asOf: "2025-12-31T23:00:00Z" }, { now: new Date("2026-01-01T00:00:00Z"), detector }), ScannerError);
  assert.throws(() => scanSnapshot({ ...snapshot, dataHealthy: false }, { now: new Date("2026-01-01T00:01:00Z"), detector }), ScannerError);
  assert.throws(() => scanSnapshot({ ...snapshot, rows: [{ ...snapshot.rows[0], marketTimestamp: "2025-12-31T23:00:00Z" }] }, { now: new Date("2026-01-01T00:01:00Z"), detector }), ScannerError);
});

test("row partition isolates untradeable rows while preserving a healthy market envelope", () => {
  const partitioned = partitionSnapshotRows({ ...snapshot, rows: [snapshot.rows[0], { ...snapshot.rows[2], lastPrice: "-", marketTimestamp: "2025-12-31T00:00:00Z" }] }, { now: new Date("2026-01-01T00:01:00Z") });
  assert.deepEqual(partitioned.snapshot.rows.map((row) => row.symbol), ["600000"]);
  assert.deepEqual(partitioned.excluded, [{ symbol: "300000", name: null, reason: "invalid_last_price", marketTimestamp: "2025-12-31T00:00:00Z" }]);
});

test("scanner accepts only explicitly bounded future clock skew", () => {
  const future = { ...snapshot, asOf: "2026-01-01T00:01:05Z", rows: snapshot.rows.map((row) => ({ ...row, marketTimestamp: "2026-01-01T00:01:05Z" })) };
  assert.doesNotThrow(() => scanSnapshot(future, { now: new Date("2026-01-01T00:01:00Z"), maxFutureSkewMs: 30_000, detector }));
  assert.throws(() => scanSnapshot(future, { now: new Date("2026-01-01T00:01:00Z"), maxFutureSkewMs: 1_000, detector }), /future clock skew/u);
});

test("base adapter is an explicit contract and cannot silently pretend to fetch data", async () => {
  const adapter = new MarketDataAdapter({ sourceId: "external", sourceType: "AUTHORIZED_FEED" });
  await assert.rejects(() => adapter.fetchSnapshot());
});
