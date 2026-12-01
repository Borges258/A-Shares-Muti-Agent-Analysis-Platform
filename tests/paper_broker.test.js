import test from "node:test";
import assert from "node:assert/strict";
import { PaperBroker, PaperBrokerError } from "../execution/paper_broker.js";

const intent = {
  idempotencyKey: "intent-001",
  accountId: "paper-account",
  strategyId: "strategy-v1",
  symbol: "600000",
  side: "BUY",
  quantity: 100
};

test("paper broker is idempotent and reconciles partial fills", () => {
  const broker = new PaperBroker({ clock: () => new Date("2026-01-01T00:00:00Z") });
  const first = broker.submit(intent);
  const second = broker.submit(intent);
  assert.equal(first.orderId, second.orderId);
  broker.acknowledge(intent.idempotencyKey);
  const partial = broker.fill(intent.idempotencyKey, { quantity: 40, price: 10 });
  assert.equal(partial.state, "PARTIALLY_FILLED");
  assert.equal(broker.getPosition("600000").quantity, 40);
  const filled = broker.fill(intent.idempotencyKey, { quantity: 60, price: 11 });
  assert.equal(filled.state, "FILLED");
  assert.equal(broker.getPosition("600000").quantity, 100);
  assert.equal(filled.averagePrice, 10.6);
  const secondIntent = { ...intent, idempotencyKey: "intent-002", quantity: 100 };
  broker.submit(secondIntent);
  broker.fill(secondIntent.idempotencyKey, { quantity: 100, price: 12 });
  assert.equal(broker.getPosition("600000").quantity, 200);
  assert.equal(broker.getPosition("600000").averagePrice, 11.3);
});

test("unknown order state blocks paper broker transitions until reconciled", () => {
  const broker = new PaperBroker();
  broker.submit(intent);
  broker.markUnknown(intent.idempotencyKey);
  assert.throws(() => broker.submit({ ...intent, quantity: 200 }), PaperBrokerError);
  assert.throws(() => broker.acknowledge(intent.idempotencyKey), PaperBrokerError);
  assert.equal(broker.getOrder(intent.idempotencyKey).state, "UNKNOWN");
});

test("live mode is not available by default", () => {
  assert.throws(() => new PaperBroker({ mode: "live" }), PaperBrokerError);
});
