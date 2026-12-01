class LlmBudgetError extends Error {
  constructor(code) { super(code); this.name = "LlmBudgetError"; this.code = code; }
}

class LlmBudget {
  constructor({ store, maxCalls, maxReservedTokens, unlimited = false, clock = () => new Date() }) {
    this.unlimited = unlimited;
    this.store = store;
    this.maxCalls = maxCalls;
    this.maxReservedTokens = maxReservedTokens;
    this.clock = clock;
  }

  reserve(tokens) {
    if (!Number.isSafeInteger(tokens) || tokens <= 0) throw new LlmBudgetError("LLM_BUDGET_RESERVATION_INVALID");
    try {
      const day = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit" }).format(this.clock());
      const saved = this.store.read();
      if (saved?.version !== 1 || !saved.days || typeof saved.days !== "object" || Array.isArray(saved.days)) throw new LlmBudgetError("LLM_BUDGET_STORE_INVALID");
      const usage = saved.days[day] ?? { calls: 0, reservedTokens: 0 };
      if (![usage.calls, usage.reservedTokens].every((value) => Number.isSafeInteger(value) && value >= 0)) throw new LlmBudgetError("LLM_BUDGET_STORE_INVALID");
      if (!this.unlimited && (usage.calls >= this.maxCalls || usage.reservedTokens + tokens > this.maxReservedTokens)) throw new LlmBudgetError("LLM_DAILY_BUDGET_EXCEEDED");
      this.store.write({ version: 1, days: { ...saved.days, [day]: { calls: usage.calls + 1, reservedTokens: usage.reservedTokens + tokens } } });
    } catch (error) {
      if (error instanceof LlmBudgetError) throw error;
      throw new LlmBudgetError("LLM_BUDGET_STORE_FAILED");
    }
  }
}

export { LlmBudget, LlmBudgetError };
