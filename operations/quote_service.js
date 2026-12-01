import { SymbolMarketCollector, validateBars } from "../data/symbol_market.js";
import { JsonFileStore } from "../storage/json_file_store.js";
import { withWorkspaceLock } from "./workspace_lock.js";

class QuoteError extends Error { constructor(code) { super(code); this.code = code; } }
const dateKey = (stamp) => new Date(new Date(stamp).valueOf() + 8 * 3600000).toISOString().slice(0, 10);
function marketSession(now) {
  const local = new Date(now.valueOf() + 8 * 3600000), day = local.getUTCDay(), minutes = local.getUTCHours() * 60 + local.getUTCMinutes();
  return day > 0 && day < 6 && ((minutes >= 555 && minutes <= 690) || (minutes >= 780 && minutes <= 905));
}
function symbolsInput(symbols) {
  if (!Array.isArray(symbols) || !symbols.length || symbols.length > 5 || new Set(symbols).size !== symbols.length
    || symbols.some((s) => typeof s !== "string" || !/^(?:6\d{5}|[03]\d{5}|[48]\d{5}|92\d{4})$/u.test(s))) throw new QuoteError("INPUT");
  return symbols;
}
function quoteValid(row, symbol, now) {
  return row?.symbol === symbol && [row.lastPrice, row.previousClose, row.open, row.high, row.low, row.volume, row.turnover, row.changePercent, row.changeAmount].every(Number.isFinite)
    && Math.min(row.lastPrice, row.previousClose, row.open, row.low) > 0 && row.high >= Math.max(row.open, row.lastPrice)
    && row.low <= Math.min(row.open, row.lastPrice) && row.volume >= 0 && row.turnover >= 0
    && Number.isFinite(Date.parse(row.marketTimestamp)) && Date.parse(row.marketTimestamp) <= now.valueOf();
}
class QuoteService {
  constructor({ configFactory, clock = () => new Date(), collectorFactory = (options) => new SymbolMarketCollector(options) }) {
    Object.assign(this, { configFactory, clock, collectorFactory });
    this.entries = new Map(); this.histories = new Map(); this.listeners = new Map(); this.inflight = new Map(); this.historyFlights = new Map();
    this.attempts = new Map(); this.historyAttempts = new Map(); this.requests = []; this.closed = false; this.persistTimer = null; this.lastPersist = 0;
    const config = configFactory();
    this.store = new JsonFileStore(config.quoteCacheFile, { defaultValue: { version: 1, entries: [] } });
    const saved = this.store.read();
    if (saved?.version !== 1 || !Array.isArray(saved.entries) || saved.entries.length > 50) throw new QuoteError("INTERNAL");
    for (const entry of saved.entries) {
      if (!quoteValid(entry.row, entry.symbol, clock())) throw new QuoteError("INTERNAL");
      validateBars(entry.bars || [], clock()); validateBars(entry.minuteBars || [], clock());
      this.entries.set(entry.symbol, { ...entry, quoteError: null, historyError: null, restored: true });
    }
  }
  status() {
    const c = this.configFactory().quotes;
    return { ...c, transport: "sse", sourceMode: "polling-snapshot", exchangeRealtime: false, marketSession: marketSession(this.clock()),
      clients: this.listeners.size, tradeAuthorization: false };
  }
  packet(symbol) {
    const entry = this.entries.get(symbol);
    if (!entry) {
      const history = this.histories.get(symbol) || {};
      return { symbol, row: null, bars: history.bars || [], minuteBars: history.minuteBars || [], dailyHistoryReady: Array.isArray(history.bars), historyError: history.historyError,
        historyReceivedAt: history.historyReceivedAt, stale: true, quoteError: this.attempts.get(symbol)?.failures ? "QUOTE_UNAVAILABLE" : "NO_DATA", tradeAuthorization: false };
    }
    const now = this.clock(), ageMs = Math.max(0, now - new Date(entry.row.marketTimestamp));
    const day = dateKey(entry.row.marketTimestamp), bars = (entry.bars || []).filter((b) => dateKey(b.timestamp) < day);
    // The current daily candle uses actual quote OHLC and share units, never sampled/fabricated prices.
    bars.push({ timestamp: entry.row.marketTimestamp, open: entry.row.open, close: entry.row.lastPrice, high: entry.row.high, low: entry.row.low,
      volume: entry.row.volume, turnover: entry.row.turnover, sourceId: entry.row.sourceId, adjustment: "none", provisional: true });
    return { symbol, row: entry.row, bars, minuteBars: entry.minuteBars || [], dailyHistoryReady: Array.isArray(entry.bars), receivedAt: entry.receivedAt, historyReceivedAt: entry.historyReceivedAt || null,
      ageMs, stale: ageMs > this.configFactory().quotes.staleMs || entry.restored || Boolean(entry.quoteError), quoteError: entry.quoteError,
      historyError: entry.historyError, persistenceError: entry.persistenceError || false, marketSession: marketSession(now), sourceMode: "polling-snapshot", exchangeRealtime: false, tradeAuthorization: false };
  }
  snapshot(symbols) { return { items: symbolsInput(symbols).map((s) => this.packet(s)), status: this.status() }; }
  emit(symbol) {
    for (const [listener, symbols] of this.listeners) if (!symbol || symbols.includes(symbol)) {
      try { listener(this.snapshot(symbols)); } catch { /* HTTP close/backpressure is owned by the stream. */ }
    }
  }
  validateSubscription(symbols) {
    symbolsInput(symbols);
    const c = this.configFactory().quotes;
    if (this.closed || this.listeners.size >= c.maxClients || new Set([...this.listeners.values()].flat().concat(symbols)).size > c.maxSymbols) throw new QuoteError("QUOTE_LIMIT");
    if (!c.networkEnabled) throw new QuoteError("QUOTE_DISABLED");
  }
  subscribe(symbols, listener) {
    this.validateSubscription(symbols);
    const c = this.configFactory().quotes;
    this.listeners.set(listener, symbols); listener(this.snapshot(symbols));
    if (!this.timer) { this.timer = setInterval(() => this.tick(), c.intervalMs); this.timer.unref?.(); }
    void this.refresh(symbols).catch(() => this.emit());
    return () => { this.listeners.delete(listener); if (!this.listeners.size) { clearInterval(this.timer); this.timer = null; } };
  }
  tick() {
    this.emit();
    if (marketSession(this.clock())) void this.refresh([...new Set([...this.listeners.values()].flat())]).catch(() => this.emit());
  }
  collector() {
    if (this.closed) throw new QuoteError("INTERNAL");
    const c = this.configFactory(), now = this.clock().valueOf();
    this.requests = this.requests.filter((t) => now - t < 60000);
    if (this.requests.length >= c.quotes.maxRequestsPerMinute) throw new QuoteError("QUOTE_LIMIT");
    this.requests.push(now);
    return this.collectorFactory({ config: { ...c.collection, networkEnabled: c.quotes.networkEnabled, timeoutMs: Math.min(c.collection.timeoutMs, 5000) }, clock: this.clock });
  }
  async refresh(symbols) {
    symbolsInput(symbols);
    if (this.closed) throw new QuoteError("INTERNAL");
    if (!this.configFactory().quotes.networkEnabled) throw new QuoteError("QUOTE_DISABLED");
    await Promise.all(symbols.map((symbol) => this.refreshOne(symbol)));
    return this.snapshot(symbols);
  }
  async prepareResearch(symbols) {
    await this.refresh(symbols);
    await Promise.all(symbols.map(symbol => this.history(symbol, false)));
    // Slow daily history must not age the quote used by the immutable research input.
    if (symbols.some(symbol => this.packet(symbol).stale)) await this.refresh(symbols);
    return this.snapshot(symbols);
  }
  async refreshOne(symbol) {
    if (this.inflight.has(symbol)) return this.inflight.get(symbol);
    const now = this.clock().valueOf(), attempt = this.attempts.get(symbol);
    if (attempt && now < attempt.next) return;
    if (this.entries.size >= 50 && !this.entries.has(symbol)) {
      const active = new Set([...this.listeners.values()].flat());
      const victim = [...this.entries.keys()].find((s) => !active.has(s) && !this.inflight.has(s) && ![...this.historyFlights.keys()].some((k) => k.startsWith(`${s}:`)));
      if (!victim) throw new QuoteError("QUOTE_LIMIT");
      this.entries.delete(victim); this.attempts.delete(victim); this.historyAttempts.delete(`${victim}:daily`); this.historyAttempts.delete(`${victim}:minute`);
    }
    const reservation = { next: now + Math.max(3000, this.configFactory().quotes.intervalMs), failures: attempt?.failures || 0 };
    if (this.attempts.size >= 100 && !this.attempts.has(symbol)) {
      const victim = [...this.attempts.keys()].find((s) => !this.inflight.has(s) && !this.entries.has(s));
      if (!victim) throw new QuoteError("QUOTE_LIMIT");
      this.attempts.delete(victim);
    }
    this.attempts.set(symbol, reservation);
    const work = (async () => {
      try {
        const row = await this.collector().collectQuote(symbol);
        if (!quoteValid(row, symbol, this.clock())) throw new QuoteError("INVALID_QUOTE");
        const prior = this.entries.get(symbol);
        if (prior && Date.parse(row.marketTimestamp) < Date.parse(prior.row.marketTimestamp)) throw new QuoteError("QUOTE_TIME_REGRESSION");
        if (this.closed) return;
        this.entries.set(symbol, { ...this.histories.get(symbol), ...prior, symbol, row, receivedAt: this.clock().toISOString(), quoteError: null, restored: false });
        reservation.failures = 0;
        this.emit(symbol); this.schedulePersist();
        // Publishing a quote never awaits the slower history requests or disk writes.
      } catch {
        reservation.failures++; reservation.next = this.clock().valueOf() + Math.min(60000, this.configFactory().quotes.intervalMs * 2 ** Math.min(reservation.failures, 4));
        const entry = this.entries.get(symbol); if (entry) entry.quoteError = "QUOTE_UNAVAILABLE";
        this.emit(symbol);
      } finally {
        if (!this.closed) { this.history(symbol, false); this.history(symbol, true); }
      }
    })();
    this.inflight.set(symbol, work);
    try { await work; } finally { this.inflight.delete(symbol); }
  }
  history(symbol, minute) {
    const key = `${symbol}:${minute ? "minute" : "daily"}`, now = this.clock().valueOf();
    if (this.historyFlights.has(key)) return this.historyFlights.get(key);
    if (now - (this.historyAttempts.get(key) ?? -Infinity) < this.configFactory().quotes.barsIntervalMs) return;
    this.historyAttempts.set(key, now);
    const work = (async () => {
      try {
        const bars = await this.collector().collectBars(symbol, { minute });
        validateBars(bars, this.clock());
        if (this.closed) return;
        let entry = this.entries.get(symbol) || this.histories.get(symbol);
        if (!entry) { entry = {}; this.histories.set(symbol, entry); if (this.histories.size > 50) this.histories.delete(this.histories.keys().next().value); }
        entry[minute ? "minuteBars" : "bars"] = bars;
        entry[minute ? "minuteError" : "dailyError"] = false;
        entry.historyError = Boolean(entry.minuteError || entry.dailyError);
        entry.historyReceivedAt = this.clock().toISOString(); this.schedulePersist();
      } catch {
        let entry = this.entries.get(symbol) || this.histories.get(symbol);
        if (!entry) { entry = {}; this.histories.set(symbol, entry); if (this.histories.size > 50) this.histories.delete(this.histories.keys().next().value); }
        entry[minute ? "minuteError" : "dailyError"] = true; entry.historyError = true;
      } finally { this.emit(symbol); }
    })();
    this.historyFlights.set(key, work); void work.finally(() => this.historyFlights.delete(key));
    return work;
  }
  schedulePersist() {
    if (this.persistTimer || this.closed) return;
    this.persistTimer = setTimeout(async () => {
      this.persistTimer = null; const config = this.configFactory();
      try {
        await withWorkspaceLock(config.storageDirectory, () => this.store.write({ version: 1, entries: [...this.entries.values()].map((e) => ({ symbol: e.symbol, row: e.row,
          bars: e.bars || [], minuteBars: e.minuteBars || [], receivedAt: e.receivedAt, historyReceivedAt: e.historyReceivedAt || null })) }));
        for (const entry of this.entries.values()) entry.persistenceError = false;
      } catch { for (const entry of this.entries.values()) entry.persistenceError = true; this.emit(); }
      this.lastPersist = this.clock().valueOf();
    }, Math.max(100, 30000 - (this.clock().valueOf() - this.lastPersist)));
    this.persistTimer.unref?.();
  }
  close() { this.closed = true; clearInterval(this.timer); clearTimeout(this.persistTimer); this.listeners.clear(); }
}
export { QuoteService, QuoteError, marketSession, symbolsInput };
