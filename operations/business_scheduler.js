import { JsonFileStore } from "../storage/json_file_store.js";
import { withWorkspaceLock } from "./workspace_lock.js";

const dayOf = (date) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit" }).format(date);
class BusinessScheduler {
  constructor({ runtimeFactory, execute, isBusy = () => false, clock = () => new Date() }) { Object.assign(this, { runtimeFactory, execute, isBusy, clock }); this.running = false; this.timer = null; this.stopped = false; this.lastError = null; }
  store(rt) { return new JsonFileStore(rt.config.businessStateFile, { defaultValue: { version: 1, tasks: {}, days: {} } }); }
  read(rt = this.runtimeFactory()) {
    const state = this.store(rt).read();
    if (state?.version !== 1 || !state.tasks || typeof state.tasks !== "object" || Array.isArray(state.tasks) || !state.days || typeof state.days !== "object" || Array.isArray(state.days)) throw new Error("Invalid schedule state");
    return state;
  }
  status() {
    const rt = this.runtimeFactory(), c = rt.config.business, state = this.read(rt);
    return { enabled: c.enabled, networkEnabled: rt.config.collection.networkEnabled, llmEnabled: rt.config.llm.enabled, autoLlm: c.autoLlm, autoSearch: c.autoSearch, symbols: c.symbols,
      intervals: { market: c.marketIntervalMs, news: c.newsIntervalMs, financials: c.financialIntervalMs }, running: this.running, workerStarted: Boolean(this.timer),
      workerError: this.lastError, unlimited: c.unlimited, maxDailyRuns: c.unlimited ? null : c.maxDailyRuns, todayRuns: state.days[dayOf(this.clock())]?.runs || 0, tasks: Object.values(state.tasks),
      liveTrading: false, processMustRemainRunning: true };
  }
  async tick() {
    if (this.running || this.stopped || this.isBusy()) return;
    const rt = this.runtimeFactory(), config = rt.config.business;
    if (!config.enabled || !rt.config.collection.networkEnabled) return;
    this.running = true;
    let task;
    try {
      await withWorkspaceLock(rt.config.storageDirectory, () => {
        const store = this.store(rt), state = this.read(rt), now = this.clock(), day = dayOf(now), usage = state.days[day] ?? { runs: 0 };
        if (!Number.isSafeInteger(usage.runs) || usage.runs < 0) throw new Error("Invalid scheduler budget");
        if (!config.unlimited && usage.runs >= config.maxDailyRuns) return;
        const choices = config.symbols.flatMap((symbol) => ["market", "news", "financials"].map((kind) => {
          const key = `${symbol}:${kind}`, previous = state.tasks[key];
          if (previous && (!Number.isFinite(new Date(previous.nextDueAt).valueOf()) || typeof previous.status !== "string")) throw new Error("Invalid schedule task");
          const interval = config[`${kind === "financials" ? "financial" : kind}IntervalMs`];
          return { key, symbol, kind, interval, due: previous ? new Date(previous.nextDueAt).valueOf() : 0, previous };
        })).sort((a, b) => a.due - b.due || a.key.localeCompare(b.key));
        const choice = choices.find((c) => c.due <= now.valueOf()); if (!choice) return;
        // Reservation before dispatch: restart never launches a catch-up burst or repeats a paid attempt.
        task = { symbol: choice.symbol, kind: choice.kind, key: choice.key, status: "RUNNING", startedAt: now.toISOString(), nextDueAt: new Date(now.valueOf() + choice.interval).toISOString(),
          interruptedPrevious: choice.previous?.status === "RUNNING" };
        state.tasks[choice.key] = task; state.days[day] = { runs: usage.runs + 1 }; store.write(state);
      });
      if (!task) return;
      const input = { symbol: task.symbol, refreshMarket: task.kind === "market", scopes: task.kind === "news" ? ["news"] : task.kind === "financials" ? ["financials", "disclosures"] : [],
        useLlm: config.autoLlm && rt.config.llm.enabled, useSearch: config.autoSearch && rt.config.collection.search.enabled && rt.config.collection.search.configured && task.kind !== "market" };
      let result;
      try { result = await this.execute(input); } catch { result = { status: "FAILED" }; }
      await withWorkspaceLock(rt.config.storageDirectory, () => {
        const store = this.store(rt), state = this.read(rt), current = state.tasks[task.key];
        if (current?.startedAt !== task.startedAt) throw new Error("Schedule reservation changed");
        state.tasks[task.key] = { ...current, status: ["COMPLETE", "PARTIAL"].includes(result?.status) ? result.status : "FAILED", completedAt: this.clock().toISOString(), runId: result?.runId || null };
        store.write(state);
      });
      this.lastError = null;
    } catch { this.lastError = "SCHEDULER_NEEDS_REVIEW"; }
    finally { this.running = false; }
  }
  start() {
    if (this.timer || !this.runtimeFactory().config.business.enabled) return;
    this.stopped = false;
    // No work during construction/GET. First dispatch is after an explicitly enabled server starts.
    this.timer = setInterval(() => { this.tick().catch(() => { this.lastError = "SCHEDULER_NEEDS_REVIEW"; }); }, 10000); this.timer.unref();
  }
  stop() { this.stopped = true; if (this.timer) clearInterval(this.timer); this.timer = null; }
}
export { BusinessScheduler };
