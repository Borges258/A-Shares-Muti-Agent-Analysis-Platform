import { createHash, randomUUID } from "node:crypto";

const STRATEGY_STATES = Object.freeze({
  RESEARCH: "RESEARCH",
  BACKTEST: "BACKTEST",
  OUT_OF_SAMPLE: "OUT_OF_SAMPLE",
  STRESS_TEST: "STRESS_TEST",
  PAPER_TRADING: "PAPER_TRADING",
  PENDING_APPROVAL: "PENDING_APPROVAL",
  LIMITED_LIVE: "LIMITED_LIVE",
  APPROVED_LIVE: "APPROVED_LIVE",
  DEGRADED: "DEGRADED",
  SUSPENDED: "SUSPENDED",
  RETIRED: "RETIRED",
  REVALIDATION: "REVALIDATION"
});

const TRANSITIONS = Object.freeze({
  RESEARCH: new Set(["BACKTEST", "RETIRED"]),
  BACKTEST: new Set(["OUT_OF_SAMPLE", "RESEARCH", "RETIRED"]),
  OUT_OF_SAMPLE: new Set(["STRESS_TEST", "RESEARCH", "RETIRED"]),
  STRESS_TEST: new Set(["PAPER_TRADING", "RESEARCH", "RETIRED"]),
  PAPER_TRADING: new Set(["PENDING_APPROVAL", "RESEARCH", "RETIRED"]),
  PENDING_APPROVAL: new Set(["LIMITED_LIVE", "RESEARCH", "RETIRED"]),
  LIMITED_LIVE: new Set(["APPROVED_LIVE", "DEGRADED", "SUSPENDED", "REVALIDATION", "RETIRED"]),
  APPROVED_LIVE: new Set(["DEGRADED", "SUSPENDED", "REVALIDATION", "RETIRED"]),
  DEGRADED: new Set(["SUSPENDED", "REVALIDATION", "RETIRED"]),
  SUSPENDED: new Set(["REVALIDATION", "RETIRED"]),
  REVALIDATION: new Set(["PAPER_TRADING", "PENDING_APPROVAL", "SUSPENDED", "RETIRED"]),
  RETIRED: new Set()
});

class StrategyError extends Error {
  constructor(message) {
    super(message);
    this.name = "StrategyError";
  }
}

function requireText(value, field) {
  if (typeof value !== "string" || value.trim().length === 0) throw new StrategyError(`${field} is required`);
}

function hashCoreRules(coreRules) {
  if (!coreRules || typeof coreRules !== "object") throw new StrategyError("coreRules are required");
  const canonicalize = (value) => {
    if (Array.isArray(value)) return value.map(canonicalize);
    if (value && typeof value === "object") {
      return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonicalize(value[key])]));
    }
    return value;
  };
  return createHash("sha256").update(JSON.stringify(canonicalize(coreRules))).digest("hex");
}

class StrategyRegistry {
  #strategies = new Map();
  #clock;

  constructor(clock = () => new Date(), { store = null } = {}) {
    this.#clock = clock;
    this.store = store;
    if (store) {
      const saved = store.read();
      if (!Array.isArray(saved)) throw new StrategyError("Persisted strategies must be an array");
      for (const strategy of saved) this.#strategies.set(strategy.strategyId, Object.freeze(strategy));
    }
  }

  create({ name, direction, coreRules, dataRequirements = [], failureConditions = [] }) {
    requireText(name, "name");
    requireText(direction, "direction");
    const strategyId = randomUUID();
    const record = Object.freeze({
      strategyId,
      name,
      direction,
      version: 1,
      coreRules: structuredClone(coreRules),
      coreRulesHash: hashCoreRules(coreRules),
      dataRequirements: [...dataRequirements],
      failureConditions: [...failureConditions],
      state: STRATEGY_STATES.RESEARCH,
      transitions: [],
      validation: {
        backtest: false,
        outOfSample: false,
        stressTest: false,
        paperTrading: false
      },
      createdAt: this.#clock().toISOString(),
      updatedAt: this.#clock().toISOString()
    });
    this.#strategies.set(strategyId, record);
    try {
      this.store?.write([...this.#strategies.values()]);
    } catch (error) {
      this.#strategies.delete(strategyId);
      throw new StrategyError(`Strategy was not persisted: ${error.message}`);
    }
    return structuredClone(record);
  }

  recordValidation(strategyId, validation) {
    const current = this.#require(strategyId);
    const nextValidation = { ...current.validation, ...validation };
    for (const value of Object.values(nextValidation)) {
      if (typeof value !== "boolean") throw new StrategyError("Validation results must be booleans");
    }
    const updated = Object.freeze({ ...current, validation: nextValidation, updatedAt: this.#clock().toISOString() });
    this.#strategies.set(strategyId, updated);
    try {
      this.store?.write([...this.#strategies.values()]);
    } catch (error) {
      this.#strategies.set(strategyId, current);
      throw new StrategyError(`Strategy validation was not persisted: ${error.message}`);
    }
    return structuredClone(updated);
  }

  transition(strategyId, nextState, { actorRole, reason, approvalId = null } = {}) {
    const current = this.#require(strategyId);
    requireText(actorRole, "actorRole");
    requireText(reason, "reason");
    if (!TRANSITIONS[current.state]?.has(nextState)) throw new StrategyError(`Invalid strategy transition: ${current.state} -> ${nextState}`);
    if ([STRATEGY_STATES.LIMITED_LIVE, STRATEGY_STATES.APPROVED_LIVE].includes(nextState)) {
      if (!["STRATEGY_APPROVER", "RISK_APPROVER"].includes(actorRole)) throw new StrategyError("Live strategy approval requires an independent approver role");
      if (!approvalId) throw new StrategyError("Live strategy states require an independent approval ID");
      const { backtest, outOfSample, stressTest, paperTrading } = current.validation;
      if (!(backtest && outOfSample && stressTest && paperTrading)) throw new StrategyError("All validation stages must pass before live approval");
    }
    const transition = Object.freeze({ from: current.state, to: nextState, actorRole, reason, approvalId, timestamp: this.#clock().toISOString() });
    const updated = Object.freeze({ ...current, state: nextState, transitions: [...current.transitions, transition], updatedAt: transition.timestamp });
    this.#strategies.set(strategyId, updated);
    try {
      this.store?.write([...this.#strategies.values()]);
    } catch (error) {
      this.#strategies.set(strategyId, current);
      throw new StrategyError(`Strategy transition was not persisted: ${error.message}`);
    }
    return structuredClone(updated);
  }

  createRevision(strategyId, { coreRules, reason, actorRole }) {
    const parent = this.#require(strategyId);
    requireText(reason, "reason");
    requireText(actorRole, "actorRole");
    const revision = this.create({
      name: parent.name,
      direction: parent.direction,
      coreRules,
      dataRequirements: parent.dataRequirements,
      failureConditions: parent.failureConditions
    });
    const updated = { ...revision, parentStrategyId: strategyId, revisionReason: reason, revisionActorRole: actorRole };
    this.#strategies.set(revision.strategyId, Object.freeze(updated));
    try {
      this.store?.write([...this.#strategies.values()]);
    } catch (error) {
      this.#strategies.delete(revision.strategyId);
      throw new StrategyError(`Strategy revision was not persisted: ${error.message}`);
    }
    return structuredClone(updated);
  }

  #require(strategyId) {
    const strategy = this.#strategies.get(strategyId);
    if (!strategy) throw new StrategyError(`Unknown strategy: ${strategyId}`);
    return strategy;
  }

  get(strategyId) {
    const strategy = this.#strategies.get(strategyId);
    return strategy ? structuredClone(strategy) : null;
  }

  list() { return [...this.#strategies.values()].map((strategy) => structuredClone(strategy)); }
}

export { STRATEGY_STATES, StrategyError, StrategyRegistry, hashCoreRules };
