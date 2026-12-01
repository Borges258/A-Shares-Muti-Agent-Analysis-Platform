import { randomUUID } from "node:crypto";
import { IdempotencyError, IdempotencyRegistry, ORDER_INTENT_STATES } from "./idempotency.js";

class PaperBrokerError extends Error {
  constructor(message) {
    super(message);
    this.name = "PaperBrokerError";
  }
}

const ACTIVE_STATES = new Set([
  ORDER_INTENT_STATES.RESERVED,
  ORDER_INTENT_STATES.SUBMITTED,
  ORDER_INTENT_STATES.ACKNOWLEDGED,
  ORDER_INTENT_STATES.PARTIALLY_FILLED,
  ORDER_INTENT_STATES.CANCEL_PENDING
]);

class PaperBroker {
  #orders = new Map();
  #positions = new Map();
  #registry;
  #clock;
  #store;

  constructor({ clock = () => new Date(), mode = "paper", store = null } = {}) {
    if (mode !== "paper") {
      throw new PaperBrokerError("Only paper mode is available until live trading is explicitly authorized");
    }
    this.#clock = clock;
    this.#store = store;
    this.#registry = new IdempotencyRegistry(clock);
    if (store) {
      const saved = store.read();
      if (!saved || !Array.isArray(saved.orders) || !Array.isArray(saved.positions)) {
        throw new PaperBrokerError("Persisted broker state must include orders and positions arrays");
      }
      for (const order of saved.orders) {
        if (!order?.orderId || !order?.idempotencyKey || !Object.values(ORDER_INTENT_STATES).includes(order.state)
          || !Number.isSafeInteger(order.quantity) || order.quantity <= 0 || !Number.isSafeInteger(order.filledQuantity)
          || order.filledQuantity < 0 || order.filledQuantity > order.quantity) throw new PaperBrokerError("Invalid persisted order");
        this.#orders.set(order.idempotencyKey, Object.freeze(order));
        const reservation = this.#registry.reserve(order.idempotencyKey, order.intent);
        if (reservation.reused) throw new PaperBrokerError("Duplicate idempotency key in persisted broker state");
        if (order.state !== ORDER_INTENT_STATES.RESERVED) this.#transition(order.idempotencyKey, order.state);
      }
      for (const position of saved.positions) {
        if (!/^\d{6}$/u.test(position?.symbol ?? "") || !Number.isSafeInteger(position.quantity) || position.quantity < 0) throw new PaperBrokerError("Invalid persisted position");
        this.#positions.set(position.symbol, position);
      }
    }
  }

  submit(intent) {
    return this.#atomic(() => this.#submit(intent));
  }

  #submit(intent) {
    if (!intent?.idempotencyKey) throw new PaperBrokerError("idempotencyKey is required");
    for (const field of ["accountId", "strategyId"]) if (typeof intent[field] !== "string" || !intent[field].trim()) throw new PaperBrokerError(`${field} is required`);
    if (!/^\d{6}$/u.test(intent.symbol ?? "")) throw new PaperBrokerError("symbol must be a six-digit A-share code");
    if (!["BUY", "SELL"].includes(intent.side)) throw new PaperBrokerError("side must be BUY or SELL");
    if (!Number.isSafeInteger(intent.quantity) || intent.quantity <= 0) throw new PaperBrokerError("quantity must be a positive safe integer");
    if (!this.#orders.has(intent.idempotencyKey) && [...this.#orders.values()].some((order) => order.accountId === intent.accountId && order.state === ORDER_INTENT_STATES.UNKNOWN)) {
      throw new PaperBrokerError("Account has UNKNOWN orders; reconcile before submitting a new intent");
    }
    let reservation;
    try {
      reservation = this.#registry.reserve(intent.idempotencyKey, intent);
    } catch (error) {
      if (error instanceof IdempotencyError) throw new PaperBrokerError(error.message);
      throw error;
    }
    if (reservation.reused) {
      return structuredClone(this.#orders.get(intent.idempotencyKey));
    }
    const order = Object.freeze({
      orderId: randomUUID(),
      idempotencyKey: intent.idempotencyKey,
      accountId: intent.accountId,
      strategyId: intent.strategyId,
      symbol: intent.symbol,
      side: intent.side,
      quantity: intent.quantity,
      intent: structuredClone(intent),
      filledQuantity: 0,
      averagePrice: null,
      state: ORDER_INTENT_STATES.SUBMITTED,
      createdAt: this.#clock().toISOString(),
      updatedAt: this.#clock().toISOString()
    });
    this.#orders.set(intent.idempotencyKey, order);
    this.#transition(intent.idempotencyKey, ORDER_INTENT_STATES.SUBMITTED);
    this.#persist();
    return structuredClone(order);
  }

  acknowledge(idempotencyKey) {
    return this.#atomic(() => this.#update(idempotencyKey, ORDER_INTENT_STATES.ACKNOWLEDGED));
  }

  markUnknown(idempotencyKey) {
    return this.#atomic(() => this.#update(idempotencyKey, ORDER_INTENT_STATES.UNKNOWN));
  }

  fill(idempotencyKey, { quantity, price }) {
    return this.#atomic(() => this.#fill(idempotencyKey, { quantity, price }));
  }

  #fill(idempotencyKey, { quantity, price }) {
    const current = this.#requireOrder(idempotencyKey);
    if (!ACTIVE_STATES.has(current.state)) throw new PaperBrokerError("Order is not fillable in its current state");
    if (!Number.isInteger(quantity) || quantity <= 0 || current.filledQuantity + quantity > current.quantity) throw new PaperBrokerError("Invalid fill quantity");
    if (!Number.isFinite(price) || price <= 0) throw new PaperBrokerError("Fill price must be positive");
    if (current.side === "SELL" && quantity > this.getPosition(current.symbol).quantity) {
      throw new PaperBrokerError("Paper account cannot sell more than its position");
    }
    const filledQuantity = current.filledQuantity + quantity;
    const averagePrice = ((current.averagePrice ?? 0) * current.filledQuantity + price * quantity) / filledQuantity;
    const state = filledQuantity === current.quantity ? ORDER_INTENT_STATES.FILLED : current.state === ORDER_INTENT_STATES.CANCEL_PENDING ? ORDER_INTENT_STATES.CANCEL_PENDING : ORDER_INTENT_STATES.PARTIALLY_FILLED;
    const updated = this.#replaceOrder(current, { filledQuantity, averagePrice, state });
    this.#transition(idempotencyKey, state);
    this.#applyPosition(updated, quantity, price);
    this.#persist();
    return structuredClone(updated);
  }

  requestCancel(idempotencyKey) {
    return this.#atomic(() => this.#requestCancel(idempotencyKey));
  }

  #requestCancel(idempotencyKey) {
    const current = this.#requireOrder(idempotencyKey);
    if (![ORDER_INTENT_STATES.SUBMITTED, ORDER_INTENT_STATES.ACKNOWLEDGED, ORDER_INTENT_STATES.PARTIALLY_FILLED].includes(current.state)) {
      throw new PaperBrokerError("Order cannot be cancelled in its current state");
    }
    const updated = this.#replaceOrder(current, { state: ORDER_INTENT_STATES.CANCEL_PENDING });
    this.#transition(idempotencyKey, ORDER_INTENT_STATES.CANCEL_PENDING);
    this.#persist();
    return structuredClone(updated);
  }

  confirmCancel(idempotencyKey) {
    return this.#atomic(() => this.#confirmCancel(idempotencyKey));
  }

  #confirmCancel(idempotencyKey) {
    const current = this.#requireOrder(idempotencyKey);
    if (current.state !== ORDER_INTENT_STATES.CANCEL_PENDING) throw new PaperBrokerError("Cancel is not pending");
    const updated = this.#replaceOrder(current, { state: ORDER_INTENT_STATES.CANCELLED });
    this.#transition(idempotencyKey, ORDER_INTENT_STATES.CANCELLED);
    this.#persist();
    return structuredClone(updated);
  }

  getOrder(idempotencyKey) {
    const order = this.#orders.get(idempotencyKey);
    return order ? structuredClone(order) : null;
  }

  listOrders() {
    return [...this.#orders.values()].map((order) => structuredClone(order));
  }

  listPositions() {
    return [...this.#positions.values()].map((position) => ({ ...position }));
  }

  getPosition(symbol) {
    return this.#positions.get(symbol) ? { ...this.#positions.get(symbol) } : { symbol, quantity: 0, averagePrice: null };
  }

  #requireOrder(idempotencyKey) {
    const order = this.#orders.get(idempotencyKey);
    if (!order) throw new PaperBrokerError("Unknown order");
    return order;
  }

  #replaceOrder(current, patch) {
    const updated = Object.freeze({ ...current, ...patch, updatedAt: this.#clock().toISOString() });
    this.#orders.set(current.idempotencyKey, updated);
    return updated;
  }

  #update(idempotencyKey, state) {
    const current = this.#requireOrder(idempotencyKey);
    if (current.state === state) return structuredClone(current);
    if (state === ORDER_INTENT_STATES.ACKNOWLEDGED && current.state !== ORDER_INTENT_STATES.SUBMITTED) throw new PaperBrokerError("Only SUBMITTED orders can be acknowledged");
    if (state === ORDER_INTENT_STATES.UNKNOWN && !ACTIVE_STATES.has(current.state)) throw new PaperBrokerError("Only active orders can become UNKNOWN");
    this.#transition(idempotencyKey, state);
    const updated = this.#replaceOrder(current, { state });
    this.#persist();
    return structuredClone(updated);
  }

  #transition(idempotencyKey, state) {
    try {
      return this.#registry.transition(idempotencyKey, state);
    } catch (error) {
      if (error instanceof IdempotencyError) {
        throw new PaperBrokerError(error.message);
      }
      throw error;
    }
  }

  #applyPosition(order, fillQuantity, fillPrice) {
    const current = this.getPosition(order.symbol);
    const signedQuantity = order.side === "BUY" ? fillQuantity : -fillQuantity;
    const quantity = current.quantity + signedQuantity;
    if (quantity < 0) throw new PaperBrokerError("Paper account cannot sell more than its position");
    let averagePrice = null;
    if (quantity > 0) {
      if (order.side === "BUY") {
        averagePrice = ((current.averagePrice ?? 0) * current.quantity + fillPrice * fillQuantity) / quantity;
      } else {
        averagePrice = current.averagePrice;
      }
    }
    this.#positions.set(order.symbol, { symbol: order.symbol, quantity, averagePrice });
  }

  #persist() {
    if (!this.#store) return;
    try {
      this.#store.write({ orders: [...this.#orders.values()], positions: [...this.#positions.values()] });
    } catch (error) {
      throw new PaperBrokerError(`Broker state was not persisted: ${error.message}`);
    }
  }

  // Reconciliation accepts only confirmed cumulative fills; never invents fills.
  reconcileOrder(idempotencyKey, { state, filledQuantity, averagePrice, positionQuantity, actorRole, reason } = {}) {
    return this.#atomic(() => {
      const current = this.#requireOrder(idempotencyKey);
      if (current.state !== ORDER_INTENT_STATES.UNKNOWN) throw new PaperBrokerError("Only UNKNOWN orders require reconciliation");
      if (!["SYSTEM_OPERATOR", "INDEPENDENT_RISK"].includes(actorRole) || typeof reason !== "string" || !reason.trim()) throw new PaperBrokerError("Reconciliation requires operator/risk review and a reason");
      if (!["ACKNOWLEDGED", "PARTIALLY_FILLED", "FILLED", "CANCELLED", "REJECTED"].includes(state)) throw new PaperBrokerError("Invalid reconciled order state");
      if (filledQuantity !== current.filledQuantity || averagePrice !== current.averagePrice || positionQuantity !== this.getPosition(current.symbol).quantity) throw new PaperBrokerError("Fill/position discrepancy requires independent investigation");
      if ((state === "FILLED" && filledQuantity !== current.quantity) || (state === "PARTIALLY_FILLED" && (filledQuantity <= 0 || filledQuantity >= current.quantity)) || (["ACKNOWLEDGED", "REJECTED"].includes(state) && filledQuantity !== 0)) throw new PaperBrokerError("Reconciled state is inconsistent with known fills");
      const updated = this.#replaceOrder(current, { state, reconciliation: { actorRole, reason, reconciledAt: this.#clock().toISOString() } });
      this.#rebuildRegistry();
      this.#persist();
      return structuredClone(updated);
    });
  }

  #rebuildRegistry() {
    this.#registry = new IdempotencyRegistry(this.#clock);
    for (const order of this.#orders.values()) {
      this.#registry.reserve(order.idempotencyKey, order.intent);
      this.#registry.transition(order.idempotencyKey, order.state);
    }
  }

  #atomic(action) {
    const orders = new Map(this.#orders);
    const positions = new Map(this.#positions);
    try { return action(); }
    catch (error) {
      this.#orders = orders;
      this.#positions = positions;
      this.#rebuildRegistry();
      throw error;
    }
  }
}

export { PaperBroker, PaperBrokerError };
