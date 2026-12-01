import { validateBars } from "../data/symbol_market.js";
import { JsonFileStore } from "../storage/json_file_store.js";
import { deepFreeze, hashSnapshot } from "../storage/snapshot_integrity.js";
import { CollectionError } from "../data/bounded_fetch.js";

// A user action captures one immutable input. No network I/O or per-tick model call.
function researchInput({ runtime, symbol, quoteProvider = () => null, clock = () => new Date() }) {
  const now = clock(), saved = runtime.marketSnapshotStore.read();
  const old = saved?.rows?.find((r) => r.symbol === symbol), packet = quoteProvider(symbol);
  const useQuote = packet?.row && (!old?.marketTimestamp || Date.parse(packet.row.marketTimestamp) >= Date.parse(old.marketTimestamp));
  const row = useQuote ? { ...old, ...packet.row } : old;
  const storedBars = new JsonFileStore(runtime.config.barsFile, { defaultValue: {} }).read();
  if (!storedBars || typeof storedBars !== "object" || Array.isArray(storedBars)) throw new CollectionError("COLLECTION_INVALID_BARS");
  let bars = storedBars[symbol] || [];
  if (useQuote && packet.bars?.length) {
    const day = (stamp) => new Date(Date.parse(stamp) + 28800000).toISOString().slice(0, 10);
    bars = packet.dailyHistoryReady ? packet.bars : [...bars.filter((b) => day(b.timestamp) < day(row.marketTimestamp)), ...packet.bars];
  }
  let barsValid = true;
  try { validateBars(bars, now); } catch { barsValid = false; }
  const metadata = { version: 1, capturedAt: now.toISOString(), quoteAsOf: row?.marketTimestamp || null,
    historyAsOf: bars.at(-1)?.timestamp || null, source: useQuote ? "live-quote-channel" : "persisted-research",
    quoteStale: useQuote ? Boolean(packet.stale) : !row?.marketTimestamp || now - new Date(row.marketTimestamp) > runtime.config.business.quoteMaxAgeMs,
    quoteUnavailable: Boolean(useQuote && packet.quoteError), barsValid, tradeAuthorization: false };
  const result = structuredClone({ snapshot: { ...saved, rows: row ? [row] : [], asOf: row?.marketTimestamp || null, researchInput: metadata }, bars, metadata });
  return deepFreeze({ ...result, inputHash: hashSnapshot(result) });
}
export { researchInput };
