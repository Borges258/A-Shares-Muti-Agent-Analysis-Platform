import test from "node:test";
import assert from "node:assert/strict";
import { IdempotencyError, IdempotencyRegistry, ORDER_INTENT_STATES, buildIntentKey } from "../execution/idempotency.js";

const intent = {
  accountId: "paper-account",
  strategyId: "strategy-v1",
  symbol: "600000",
  side: "BUY",
  quantity: 100,
  signalVersion: "signal-001"
};

test("same trade intent produces a stable key", () => {
  assert.equal(buildIntentKey(intent), buildIntentKey({ ...intent, symbol: intent.symbol }));
});

test("idempotency registry returns the existing reservation and rejects payload conflicts", () => {
  let tick = 0;
  const registry = new IdempotencyRegistry(() => new Date(`2026-01-01T00:00:0${tick++}Z`));
  const key = buildIntentKey(intent);
  assert.equal(registry.reserve(key, intent).reused, false);
  assert.equal(registry.reserve(key, intent).reused, true);
  assert.throws(() => registry.reserve(key, { ...intent, quantity: 200 }), IdempotencyError);
  registry.transition(key, ORDER_INTENT_STATES.UNKNOWN);
  assert.throws(() => registry.transition(key, ORDER_INTENT_STATES.SUBMITTED), IdempotencyError);
});
