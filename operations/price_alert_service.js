import { randomUUID } from "node:crypto";
import { ProductStore } from "../storage/product_store.js";
import { PaperAccountError } from "./paper_account_service.js";

class PriceAlertService {
  constructor({ configFactory, quoteProvider, refreshQuotes, paper, clock = () => new Date() }) { Object.assign(this, { configFactory, quoteProvider, refreshQuotes, paper, clock }); this.running = false; this.timer = null; this.closed = false; }
  store() { return new ProductStore(this.configFactory().productDatabaseFile); }
  list() { const saved = this.store().settings("price-alerts", { items: [] }); if (!Array.isArray(saved.items)) throw new Error("Invalid alert store"); return saved; }
  save(action) { const s = this.list(), value = action(s.items); this.store().saveSettings("price-alerts", { items: s.items }, s.revision); return value; }
  create(input) {
    if (Object.keys(input).some(k => !["symbol", "direction", "price", "action", "confirm"].includes(k)) || input.confirm !== true || !/^(?:6\d{5}|[03]\d{5}|[48]\d{5}|92\d{4})$/u.test(input.symbol || "")
      || !["ABOVE", "BELOW"].includes(input.direction) || !["NOTIFY", "PAPER_SELL_ALL"].includes(input.action) || !Number.isFinite(input.price) || input.price <= 0 || Math.abs(Math.round(input.price * 100) - input.price * 100) > .000001) throw new PaperAccountError("请检查价格提醒股票、条件和价格");
    if (!this.configFactory().quotes.networkEnabled) throw new PaperAccountError("请先开启行情权限以监测价格条件");
    if (input.action === "PAPER_SELL_ALL" && !this.paper.read().connected) throw new PaperAccountError("模拟清仓条件需先初始化模拟账户");
    return this.save(items => {
      if (items.filter(a => a.status === "ACTIVE").length >= 5) throw new PaperAccountError("最多同时监测五条价格条件");
      const alert = { alertId: randomUUID(), symbol: input.symbol, direction: input.direction, price: input.price, action: input.action, status: "ACTIVE", createdAt: this.clock().toISOString(), mode: "paper" };
      items.push(alert); return alert;
    });
  }
  cancel({ alertId, confirm }) {
    if (confirm !== true) throw new PaperAccountError("请确认取消价格条件");
    return this.save(items => { const a = items.find(a => a.alertId === alertId); if (!a) throw new PaperAccountError("未找到价格条件"); a.status = "CANCELLED"; return a; });
  }
  pauseTrading() { this.save(items => { for (const a of items) if (a.action === "PAPER_SELL_ALL" && a.status === "ACTIVE") a.status = "PAUSED"; }); }
  async tick() {
    if (this.running || this.closed) return;
    const alerts = this.list().items.filter(a => a.status === "ACTIVE"); if (!alerts.length || !this.configFactory().quotes.networkEnabled) return;
    this.running = true;
    try {
      await this.refreshQuotes([...new Set(alerts.map(a => a.symbol))]);
      for (const alert of alerts) {
        if (this.closed) break;
        const p = this.quoteProvider(alert.symbol), stamp = Date.parse(p?.row?.marketTimestamp), value = p?.row?.lastPrice;
        if (p?.stale || p?.quoteError || !Number.isFinite(stamp) || stamp > this.clock().valueOf() || this.clock() - stamp > 60000 || !Number.isFinite(value)) continue;
        if (alert.direction === "ABOVE" ? value < alert.price : value > alert.price) continue;
        let reserved = false;
        this.save(items => { const current = items.find(a => a.alertId === alert.alertId); if (current?.status !== "ACTIVE") return;
          Object.assign(current, { status: "TRIGGERED", triggeredAt: this.clock().toISOString(), observedPrice: value, quoteAt: p.row.marketTimestamp }); reserved = true; });
        if (!reserved || alert.action === "NOTIFY") continue;
        try {
          const account = this.paper.snapshot(), position = account.positions.find(p => p.symbol === alert.symbol);
          if (!position?.sellableQuantity) throw new PaperAccountError("没有可卖模拟持仓，可能处于T+1冻结；未重试");
          const order = this.paper.execute({ symbol: alert.symbol, side: "SELL", quantity: position.sellableQuantity, type: "MARKET", clientOrderId: `alert:${alert.alertId}`, confirm: true }, { source: "CONDITION" });
          this.save(items => Object.assign(items.find(a => a.alertId === alert.alertId), { status: order.state, orderId: order.orderId }));
        } catch (e) { this.save(items => Object.assign(items.find(a => a.alertId === alert.alertId), { status: "BLOCKED", message: e instanceof PaperAccountError ? e.message : "模拟条件执行未完成，请核对记录，不自动重试" })); }
      }
    } finally { this.running = false; }
  }
  start() {
    if (this.timer) return;
    // A saved sell condition is an execution permission and must be re-confirmed after restart.
    if (this.list().items.some(a => a.action === "PAPER_SELL_ALL" && a.status === "ACTIVE")) this.pauseTrading();
    this.timer = setInterval(() => this.tick().catch(() => {}), 10000); this.timer.unref();
  }
  stop() { this.closed = true; clearInterval(this.timer); }
}
export { PriceAlertService };
