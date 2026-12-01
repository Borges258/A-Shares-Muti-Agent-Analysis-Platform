import { randomUUID } from "node:crypto";

const OPPORTUNITY_STATES = Object.freeze({
  DISCOVERED: "DISCOVERED",
  VERIFYING: "VERIFYING",
  PENDING: "PENDING",
  REJECTED: "REJECTED",
  QUANTIFIED: "QUANTIFIED",
  STRATEGY_MATCHED: "STRATEGY_MATCHED",
  RISK_REVIEW: "RISK_REVIEW",
  AUTHORIZED: "AUTHORIZED",
  EXPIRED: "EXPIRED",
  EXECUTING: "EXECUTING",
  COMPLETED: "COMPLETED"
});

const TERMINAL_STATES = new Set([OPPORTUNITY_STATES.REJECTED, OPPORTUNITY_STATES.EXPIRED, OPPORTUNITY_STATES.COMPLETED]);
const TRANSITIONS = Object.freeze({
  DISCOVERED: new Set(["VERIFYING", "EXPIRED", "REJECTED"]),
  VERIFYING: new Set(["PENDING", "REJECTED", "QUANTIFIED", "EXPIRED"]),
  PENDING: new Set(["VERIFYING", "REJECTED", "EXPIRED"]),
  QUANTIFIED: new Set(["STRATEGY_MATCHED", "REJECTED", "EXPIRED"]),
  STRATEGY_MATCHED: new Set(["RISK_REVIEW", "REJECTED", "EXPIRED"]),
  RISK_REVIEW: new Set(["AUTHORIZED", "REJECTED", "EXPIRED"]),
  AUTHORIZED: new Set(["EXECUTING", "EXPIRED", "REJECTED"]),
  EXECUTING: new Set(["COMPLETED", "REJECTED"]),
  REJECTED: new Set(),
  EXPIRED: new Set(),
  COMPLETED: new Set()
});

class OpportunityError extends Error {
  constructor(message) {
    super(message);
    this.name = "OpportunityError";
  }
}

function requireText(value, field) {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new OpportunityError(`${field} is required`);
  }
}

class OpportunityRegistry {
  #records = new Map();
  #discoveryKeys = new Map();
  #clock;

  constructor(clock = () => new Date(), { store = null } = {}) {
    this.#clock = clock;
    this.store = store;
    if (store) {
      const saved = store.read();
      if (!Array.isArray(saved)) throw new OpportunityError("Persisted opportunities must be an array");
      for (const record of saved) {
        this.#records.set(record.opportunityId, Object.freeze(record));
        if (record.discoveryKey) this.#discoveryKeys.set(record.discoveryKey, record.opportunityId);
      }
    }
  }

  create({ symbol, opportunityType, discoveryReason, discoveryKey = null, evidenceIds = [], candidateStrategies = [], risks = [], researchOnly = false }) {
    requireText(symbol, "symbol");
    requireText(opportunityType, "opportunityType");
    requireText(discoveryReason, "discoveryReason");
    if (evidenceIds.length === 0) {
      throw new OpportunityError("An opportunity requires at least one evidence ID");
    }
    if (discoveryKey !== null) {
      requireText(discoveryKey, "discoveryKey");
      const existingId = this.#discoveryKeys.get(discoveryKey);
      if (existingId) {
        const existing = this.#records.get(existingId);
        if (existing.symbol !== symbol || existing.opportunityType !== opportunityType || existing.discoveryReason !== discoveryReason) {
          throw new OpportunityError(`Discovery key conflicts with an existing opportunity: ${discoveryKey}`);
        }
        return structuredClone(existing);
      }
    }
    const opportunityId = randomUUID();
    const record = Object.freeze({
      opportunityId,
      symbol,
      opportunityType,
      discoveryReason,
      discoveryKey,
      researchOnly: Boolean(researchOnly),
      evidenceIds: [...evidenceIds],
      candidateStrategies: [...candidateStrategies],
      risks: [...risks],
      state: OPPORTUNITY_STATES.DISCOVERED,
      transitions: [],
      createdAt: this.#clock().toISOString(),
      updatedAt: this.#clock().toISOString()
    });
    this.#records.set(opportunityId, record);
    if (discoveryKey) this.#discoveryKeys.set(discoveryKey, opportunityId);
    try {
      this.store?.write([...this.#records.values()]);
    } catch (error) {
      this.#records.delete(opportunityId);
      if (discoveryKey) this.#discoveryKeys.delete(discoveryKey);
      throw new OpportunityError(`Opportunity was not persisted: ${error.message}`);
    }
    return structuredClone(record);
  }

  transition(opportunityId, nextState, { reason, actorRole, evidenceIds = [], now = this.#clock() } = {}) {
    const current = this.#records.get(opportunityId);
    if (!current) {
      throw new OpportunityError(`Unknown opportunity: ${opportunityId}`);
    }
    requireText(reason, "reason");
    requireText(actorRole, "actorRole");
    if (!Object.hasOwn(TRANSITIONS, current.state) || !TRANSITIONS[current.state].has(nextState)) {
      throw new OpportunityError(`Invalid opportunity transition: ${current.state} -> ${nextState}`);
    }
    if (nextState === OPPORTUNITY_STATES.AUTHORIZED && evidenceIds.length === 0) {
      throw new OpportunityError("Authorization requires the final evidence set");
    }
    const event = Object.freeze({
      from: current.state,
      to: nextState,
      reason,
      actorRole,
      evidenceIds: [...evidenceIds],
      timestamp: now.toISOString()
    });
    const updated = Object.freeze({
      ...current,
      state: nextState,
      transitions: [...current.transitions, event],
      updatedAt: now.toISOString()
    });
    this.#records.set(opportunityId, updated);
    try {
      this.store?.write([...this.#records.values()]);
    } catch (error) {
      this.#records.set(opportunityId, current);
      throw new OpportunityError(`Opportunity transition was not persisted: ${error.message}`);
    }
    return structuredClone(updated);
  }

  expire(opportunityId, reason = "opportunity validity window elapsed") {
    const current = this.#records.get(opportunityId);
    if (!current || TERMINAL_STATES.has(current.state)) {
      return current ? structuredClone(current) : null;
    }
    return this.transition(opportunityId, OPPORTUNITY_STATES.EXPIRED, {
      reason,
      actorRole: "SYSTEM",
      now: this.#clock()
    });
  }

  get(opportunityId) {
    const record = this.#records.get(opportunityId);
    return record ? structuredClone(record) : null;
  }

  findByDiscoveryKey(discoveryKey) {
    const opportunityId = this.#discoveryKeys.get(discoveryKey);
    return opportunityId ? this.get(opportunityId) : null;
  }

  list({ symbol, state } = {}) {
    return [...this.#records.values()]
      .filter((record) => (!symbol || record.symbol === symbol) && (!state || record.state === state))
      .map((record) => structuredClone(record));
  }
}

export { OPPORTUNITY_STATES, OpportunityError, OpportunityRegistry, TERMINAL_STATES };
