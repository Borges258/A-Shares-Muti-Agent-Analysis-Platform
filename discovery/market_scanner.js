import { DataAdapterError } from "../data/market_data_adapter.js";

class ScannerError extends Error {
  constructor(message) {
    super(message);
    this.name = "ScannerError";
  }
}

function parseTimestamp(value) {
  const timestamp = new Date(value);
  if (Number.isNaN(timestamp.valueOf())) throw new ScannerError("Snapshot timestamp is invalid");
  return timestamp;
}

function validateSnapshotEnvelope(snapshot, now, maxAgeMs, maxFutureSkewMs = 0) {
  if (!snapshot || typeof snapshot !== "object") throw new ScannerError("Snapshot is required");
  const timestamp = parseTimestamp(snapshot.asOf);
  if (!Number.isSafeInteger(maxFutureSkewMs) || maxFutureSkewMs < 0) throw new ScannerError("maxFutureSkewMs must be a non-negative integer");
  if (timestamp - now > maxFutureSkewMs) throw new ScannerError("Snapshot timestamp exceeds the allowed future clock skew");
  if (now - timestamp > maxAgeMs) throw new ScannerError("Snapshot is stale and cannot generate opportunities");
  if (snapshot.dataHealthy !== true) throw new ScannerError("Snapshot is not marked dataHealthy");
  if (!Array.isArray(snapshot.rows)) throw new ScannerError("Snapshot rows are required");
  return timestamp;
}

function invalidRowReason(row, now, maxAgeMs, maxFutureSkewMs = 0) {
  if (!row || !/^\d{6}$/u.test(row.symbol ?? "")) return "invalid_symbol";
  if (!Number.isFinite(row.lastPrice) || row.lastPrice <= 0) return "invalid_last_price";
  if (!Number.isFinite(row.turnover) || row.turnover < 0) return "invalid_turnover";
  if (typeof row.industry !== "string" || row.industry.length === 0) return "missing_industry";
  if (!row.marketTimestamp) return "missing_market_timestamp";
  const rowTimestamp = new Date(row.marketTimestamp);
  if (Number.isNaN(rowTimestamp.valueOf())) return "invalid_market_timestamp";
  if (rowTimestamp - now > maxFutureSkewMs) return "future_market_timestamp";
  if (now - rowTimestamp > maxAgeMs) return "stale_market_timestamp";
  return null;
}

function partitionSnapshotRows(snapshot, { now = new Date(), maxAgeMs = 5 * 60 * 1000, maxFutureSkewMs = 0 } = {}) {
  validateSnapshotEnvelope(snapshot, now, maxAgeMs, maxFutureSkewMs);
  const rows = [];
  const excluded = [];
  for (const row of snapshot.rows) {
    const reason = invalidRowReason(row, now, maxAgeMs, maxFutureSkewMs);
    if (reason) excluded.push({ symbol: row?.symbol ?? null, name: row?.name ?? null, reason, marketTimestamp: row?.marketTimestamp ?? null });
    else rows.push(row);
  }
  return { snapshot: { ...snapshot, rows }, excluded };
}

function validateSnapshot(snapshot, now, maxAgeMs, maxFutureSkewMs = 0) {
  const timestamp = validateSnapshotEnvelope(snapshot, now, maxAgeMs, maxFutureSkewMs);
  const timestampFailures = new Set(["missing_market_timestamp", "invalid_market_timestamp", "future_market_timestamp", "stale_market_timestamp"]);
  for (const row of snapshot.rows) {
    const reason = invalidRowReason(row, now, maxAgeMs, maxFutureSkewMs);
    if (timestampFailures.has(reason)) throw new ScannerError(`Row ${row?.symbol ?? "unknown"} is not scannable: ${reason}`);
  }
  return timestamp;
}

function scanSnapshot(snapshot, { now = new Date(), maxAgeMs = 5 * 60 * 1000, maxFutureSkewMs = 0, detector = () => [] } = {}) {
  validateSnapshot(snapshot, now, maxAgeMs, maxFutureSkewMs);
  const candidates = [];
  for (const row of snapshot.rows) {
    if (!row || typeof row.symbol !== "string" || typeof row.industry !== "string") continue;
    if (!Number.isFinite(row.lastPrice) || row.lastPrice <= 0 || !Number.isFinite(row.turnover) || row.turnover < 0) continue;
    const opportunities = detector(row, snapshot) ?? [];
    for (const opportunity of opportunities) {
      if (!opportunity || typeof opportunity.type !== "string" || typeof opportunity.reason !== "string") continue;
      candidates.push({
        symbol: row.symbol,
        industry: row.industry,
        opportunityType: opportunity.type,
        discoveryReason: opportunity.reason,
        priorityScore: Number.isFinite(opportunity.priorityScore) ? opportunity.priorityScore : 0,
        metrics: structuredClone(opportunity.metrics ?? {}),
        evidenceIds: [...(opportunity.evidenceIds ?? [])],
        candidateStrategies: [...(opportunity.candidateStrategies ?? [])],
        risks: [...(opportunity.risks ?? [])],
        snapshotAsOf: snapshot.asOf
      });
    }
  }
  return candidates;
}

async function scanMarket(adapter, options = {}) {
  if (!adapter || typeof adapter.fetchSnapshot !== "function") throw new DataAdapterError("A market data adapter is required");
  const snapshot = await adapter.fetchSnapshot();
  return scanSnapshot(snapshot, options);
}

export { ScannerError, invalidRowReason, partitionSnapshotRows, scanMarket, scanSnapshot, validateSnapshot, validateSnapshotEnvelope };
