import { createHash } from "node:crypto";

const ORDER_INTENT_STATES = Object.freeze({
  RESERVED: "RESERVED",
  SUBMITTED: "SUBMITTED",
  ACKNOWLEDGED: "ACKNOWLEDGED",
  PARTIALLY_FILLED: "PARTIALLY_FILLED",
  FILLED: "FILLED",
  CANCEL_PENDING: "CANCEL_PENDING",
  CANCELLED: "CANCELLED",
  REJECTED: "REJECTED",
  UNKNOWN: "UNKNOWN"
});

class IdempotencyError extends Error {
  constructor(message) {
    super(message);
    this.name = "IdempotencyError";
  }
}

function canonicalize(value) {
  if (Array.isArray(value)) {
    return value.map(canonicalize);
  }
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonicalize(value[key])]));
  }
  return value;
}

function buildIntentKey(intent) {
  const required = ["accountId", "strategyId", "symbol", "side", "quantity", "signalVersion"];
  for (const field of required) {
    if (intent?.[field] === undefined || intent?.[field] === null || intent?.[field] === "") {
      throw new IdempotencyError(`${field} is required to build an intent key`);
    }
  }
  const canonical = JSON.stringify(canonicalize({
    accountId: intent.accountId,
    strategyId: intent.strategyId,
    symbol: intent.symbol,
    side: intent.side,
    quantity: intent.quantity,
    signalVersion: intent.signalVersion,
    intentVersion: intent.intentVersion ?? 1
  }));
  return createHash("sha256").update(canonical).digest("hex");
}

class IdempotencyRegistry {
  #entries = new Map();
  #clock;

  constructor(clock = () => new Date()) {
    this.#clock = clock;
  }

  reserve(key, payload) {
    if (typeof key !== "string" || key.length === 0) {
      throw new IdempotencyError("Idempotency key is required");
    }
    const fingerprint = JSON.stringify(canonicalize(payload));
    const existing = this.#entries.get(key);
    if (existing) {
      if (existing.fingerprint !== fingerprint) {
        throw new IdempotencyError("Idempotency key reused with a different payload");
      }
      return { reused: true, entry: { ...existing } };
    }
    const entry = Object.freeze({
      key,
      fingerprint,
      state: ORDER_INTENT_STATES.RESERVED,
      createdAt: this.#clock().toISOString(),
      updatedAt: this.#clock().toISOString()
    });
    this.#entries.set(key, entry);
    return { reused: false, entry: { ...entry } };
  }

  transition(key, nextState) {
    const current = this.#entries.get(key);
    if (!current) {
      throw new IdempotencyError("Cannot transition an unknown idempotency key");
    }
    if (current.state === ORDER_INTENT_STATES.UNKNOWN && nextState !== ORDER_INTENT_STATES.UNKNOWN) {
      throw new IdempotencyError("UNKNOWN order state must be reconciled before further transitions");
    }
    const next = Object.freeze({ ...current, state: nextState, updatedAt: this.#clock().toISOString() });
    this.#entries.set(key, next);
    return { ...next };
  }

  get(key) {
    const entry = this.#entries.get(key);
    return entry ? { ...entry } : null;
  }
}

export { IdempotencyError, IdempotencyRegistry, ORDER_INTENT_STATES, buildIntentKey };
