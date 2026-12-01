// Future broker plugins must implement this contract. No live transport is installed.
const BROKER_CONTRACT = Object.freeze({ version: 1, market: "CN_A", methods: ["account", "positions", "orders", "fills", "submit", "cancel", "reconcile"],
  requirements: ["clientOrderId-idempotency", "cumulative-fills", "cash-and-position-reconciliation", "unknown-order-no-retry", "independent-live-authorization"] });
class LiveAshareBroker {
  constructor() { this.mode = "live"; this.connected = false; }
  capabilities() { return { ...BROKER_CONTRACT, connected: false, executable: false, reason: "LIVE_ADAPTER_NOT_CONFIGURED" }; }
  unavailable() { throw Object.assign(new Error("真实A股交易适配器尚未接入，仅提供接口契约"), { code: "LIVE_DISABLED" }); }
  account() { return this.unavailable(); }
  positions() { return this.unavailable(); }
  orders() { return this.unavailable(); }
  fills() { return this.unavailable(); }
  submit() { return this.unavailable(); }
  cancel() { return this.unavailable(); }
  reconcile() { return this.unavailable(); }
}
class PaperAshareBroker {
  constructor(service) { this.service = service; this.mode = "paper"; }
  capabilities() { const connected = this.service.read().connected; return { ...BROKER_CONTRACT, connected, executable: connected, mode: "paper", liveTrading: false }; }
  account() { return this.service.snapshot(); }
  positions() { return this.service.snapshot().positions; }
  orders() { return this.service.snapshot().orders; }
  fills() { return this.service.snapshot().fills; }
  submit(intent) { return this.service.execute(intent); }
  cancel(input) { return this.service.cancel(input); }
  reconcile() { return this.service.reconcile(); }
}
export { BROKER_CONTRACT, LiveAshareBroker, PaperAshareBroker };
