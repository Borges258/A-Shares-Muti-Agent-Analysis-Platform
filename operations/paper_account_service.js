import { randomUUID, createHash } from "node:crypto";
import { ProductStore } from "../storage/product_store.js";
import { paperDay, paperSession, paperQuote, paperRisk } from "../risk/paper_risk.js";
import { BROKER_CONTRACT, LiveAshareBroker } from "../execution/broker_contract.js";
import { forecastIssue } from "./forecast_presentation.js";

class PaperAccountError extends Error { constructor(message, code = "PAPER_INPUT") { super(message); this.code = code; } }
const fail = (message, code) => { throw new PaperAccountError(message, code); };
const cents = value => Math.round(value * 100) / 100;
const symbolValid = s => typeof s === "string" && /^(?:6\d{5}|[03]\d{5}|[48]\d{5}|92\d{4})$/u.test(s);
const defaults = () => ({ enabled: false, symbols: [], managed: [], intervalMin: 15, maxOrderCash: 10000, maxPositionPct: 20, maxTotalPct: 80,
  stopLossPct: 8, takeProfitPct: 15, commissionBps: 3, minimumCommission: 5, sellTaxBps: 5, slippageBps: 5, closedDates: [], refreshMaterials: true, useSearch: false });
const empty = () => ({ version: 1, connected: false, initialCash: 0, cash: 0, positions: [], orders: [], fills: [], decisions: [], attempts: [], settings: defaults(), epoch: 0, lastRunAt: null });
class PaperAccountService {
  constructor({ configFactory, quoteProvider = () => null, refreshQuotes = async () => {}, forecastProvider, prepareResearch = async () => {}, isBusy = () => false, clock = () => new Date() }) {
    Object.assign(this, { configFactory, quoteProvider, refreshQuotes, forecastProvider, prepareResearch, isBusy, clock });
    this.running = false; this.timer = null; this.workerError = null; this.closed = false;
  }
  store() { return new ProductStore(this.configFactory().productDatabaseFile); }
  read() {
    const s = this.store().settings("paper-account", empty());
    if (s.version !== 1 || !Array.isArray(s.positions) || !Array.isArray(s.orders) || !Array.isArray(s.fills) || !Array.isArray(s.decisions) || !Array.isArray(s.attempts)
      || !Number.isFinite(s.cash) || s.cash < 0 || !s.settings || !Number.isSafeInteger(s.epoch)) fail("模拟账户资料异常，未自动重建或清空", "PAPER_STATE");
    if (["enabled", "refreshMaterials", "useSearch"].some(k => typeof s.settings[k] !== "boolean")
      || ["intervalMin", "maxOrderCash", "maxPositionPct", "maxTotalPct", "stopLossPct", "takeProfitPct", "commissionBps", "minimumCommission", "sellTaxBps", "slippageBps"].some(k => !Number.isFinite(s.settings[k]) || s.settings[k] < 0)
      || s.settings.intervalMin < 1 || s.settings.maxOrderCash < 100 || s.settings.maxPositionPct < 1 || s.settings.maxPositionPct > s.settings.maxTotalPct || s.settings.maxTotalPct > 100
      || ["symbols", "managed"].some(k => !Array.isArray(s.settings[k]) || s.settings[k].length > 5 || s.settings[k].some(v => !symbolValid(v)))
      || !Array.isArray(s.settings.closedDates)) fail("模拟风控设置异常，未自动放宽或重置", "PAPER_STATE");
    const expectedCash = cents(s.initialCash + s.fills.reduce((n, f) => n + (f.side === "BUY" ? -f.amount - f.fees : f.amount - f.fees), 0));
    if (s.connected && (!Number.isFinite(expectedCash) || Math.abs(expectedCash - s.cash) > .011)
      || new Set(s.orders.map(o => o.clientOrderId)).size !== s.orders.length || new Set(s.fills.map(f => f.fillId)).size !== s.fills.length
      || s.positions.some(p => !symbolValid(p.symbol) || !Number.isSafeInteger(p.quantity) || p.quantity < 0 || !Number.isFinite(p.cost) || p.cost < 0
        || !Array.isArray(p.lots) || p.lots.some(l => !Number.isSafeInteger(l.quantity) || l.quantity < 0 || !/^\d{4}-\d{2}-\d{2}$/u.test(l.day))
        || p.lots.reduce((n, l) => n + l.quantity, 0) !== p.quantity
        || s.fills.filter(f => f.symbol === p.symbol).reduce((n, f) => n + (f.side === "BUY" ? f.quantity : -f.quantity), 0) !== p.quantity)) fail("模拟资金或持仓对账不一致，暂停交易，请核对数据", "PAPER_STATE");
    if (new Set(s.positions.map(p => p.symbol)).size !== s.positions.length || s.orders.some(o => !["OPEN", "FILLED", "CANCELLED", "EXPIRED", "REJECTED", "UNKNOWN"].includes(o.state)
      || !Number.isSafeInteger(o.quantity) || o.quantity <= 0 || !["BUY", "SELL"].includes(o.side) || !symbolValid(o.symbol)
      || !Number.isSafeInteger(o.filledQuantity) || o.filledQuantity < 0 || o.filledQuantity > o.quantity
      || o.state === "FILLED" && o.filledQuantity !== o.quantity
      || s.fills.filter(f => f.orderId === o.orderId).reduce((n, f) => n + f.quantity, 0) !== o.filledQuantity)
      || s.fills.some(f => !Number.isSafeInteger(f.quantity) || f.quantity <= 0 || !Number.isFinite(f.price) || f.price <= 0 || !Number.isFinite(f.fees) || f.fees < 0
        || Math.abs(f.amount - cents(f.quantity * f.price)) > .001 || !s.orders.some(o => o.orderId === f.orderId && o.symbol === f.symbol && o.side === f.side))
      || [...new Set(s.fills.map(f => f.symbol))].some(symbol => s.fills.filter(f => f.symbol === symbol).reduce((n, f) => n + (f.side === "BUY" ? f.quantity : -f.quantity), 0) !== (s.positions.find(p => p.symbol === symbol)?.quantity || 0))) fail("模拟委托或成交记录不一致，请核对数据", "PAPER_STATE");
    return s;
  }
  update(action) {
    const s = this.read(), revision = s.revision;
    const value = action(s);
    delete s.revision;
    try { this.store().saveSettings("paper-account", s, revision); }
    catch (e) { if (e.code === "CONFLICT") fail("模拟账户刚被更新，请重新读取后操作", "CONFLICT"); throw e; }
    return value;
  }
  initialize({ initialCash, confirm }) {
    if (confirm !== true || !Number.isFinite(initialCash) || initialCash < 1000 || initialCash > 100000000 || cents(initialCash) !== initialCash) fail("请确认1000至1亿元范围内的模拟初始资金");
    this.update(s => { if (s.connected) fail("模拟账户已初始化，不允许覆盖资金与成交记录"); Object.assign(s, { connected: true, cash: initialCash, initialCash, createdAt: this.clock().toISOString() }); });
    return this.snapshot();
  }
  valuation(s = this.read()) {
    let marketValue = 0, complete = true;
    const positions = s.positions.filter(p => p.quantity > 0).map(p => {
      const packet = this.quoteProvider(p.symbol), r = packet?.row;
      const valid = r?.symbol === p.symbol && Number.isFinite(r.lastPrice) && r.lastPrice > 0;
      const stale = !valid || Boolean(packet.stale || packet.quoteError) || !Number.isFinite(Date.parse(r?.marketTimestamp)) || new Date(r.marketTimestamp) > this.clock() || this.clock() - new Date(r.marketTimestamp) > 60000;
      if (stale) complete = false;
      const value = valid ? cents(p.quantity * r.lastPrice) : null;
      if (value !== null) marketValue += value;
      const frozen = s.orders.filter(o => o.state === "OPEN" && o.side === "SELL" && o.symbol === p.symbol).reduce((n, o) => n + o.quantity, 0);
      const sellable = p.lots.filter(l => l.day < paperDay(this.clock())).reduce((n, l) => n + l.quantity, 0);
      return { ...p, name: r?.name || p.symbol, averageCost: p.cost / p.quantity, lastPrice: valid ? r.lastPrice : null, marketValue: value,
        unrealizedPnl: value === null ? null : cents(value - p.cost), sellableQuantity: sellable - frozen, frozenQuantity: p.quantity - sellable + frozen,
        managed: s.settings.managed.includes(p.symbol), stale, marketTimestamp: r?.marketTimestamp || null };
    });
    const frozenCash = cents(s.orders.filter(o => o.state === "OPEN" && o.side === "BUY").reduce((n, o) => n + o.quantity * o.limitPrice + o.reservedFee, 0));
    return { positions, complete, marketValue: cents(marketValue), equity: cents(s.cash + marketValue), availableCash: cents(s.cash - frozenCash), frozenCash };
  }
  snapshot() {
    const s = this.read(), v = this.valuation(s);
    const today = s.fills.filter(f => paperDay(f.filledAt) === paperDay(this.clock()));
    let startEquity = s.cash - today.reduce((n, f) => n + (f.side === "BUY" ? -f.amount - f.fees : f.amount - f.fees), 0), dayComplete = v.complete;
    for (const symbol of new Set([...s.positions.map(p => p.symbol), ...today.map(f => f.symbol)])) {
      const quantity = (s.positions.find(p => p.symbol === symbol)?.quantity || 0) - today.filter(f => f.symbol === symbol).reduce((n, f) => n + (f.side === "BUY" ? f.quantity : -f.quantity), 0);
      if (!quantity) continue;
      const packet = this.quoteProvider(symbol), r = packet?.row;
      if (!r || !Number.isFinite(r.previousClose) || r.previousClose <= 0 || !Number.isFinite(Date.parse(r.marketTimestamp)) || paperDay(r.marketTimestamp) !== paperDay(this.clock()) || packet.stale || packet.quoteError) dayComplete = false;
      else startEquity += quantity * r.previousClose;
    }
    return { mode: "paper", experimental: true, connected: s.connected, accountConnected: s.connected, liveTrading: false, tradeAuthorization: false,
      initialCash: s.connected ? s.initialCash : null, cash: s.connected ? s.cash : null, availableCash: s.connected ? v.availableCash : null, frozenCash: v.frozenCash,
      totalAssets: s.connected && v.complete ? v.equity : null, marketValue: v.complete ? v.marketValue : null, valuationComplete: v.complete,
      totalPnl: s.connected && v.complete ? cents(v.equity - s.initialCash) : null, dailyPnl: s.connected && dayComplete ? cents(v.equity - startEquity) : null,
      positionRatio: s.connected && v.complete && v.equity ? v.marketValue / v.equity : null,
      positions: v.positions, orders: s.orders.slice().reverse(), fills: s.fills.slice().reverse(), decisions: s.decisions.slice(-200).reverse(), attempts: s.attempts.slice(-200).reverse(),
      settings: { revision: s.revision, ...s.settings }, running: this.running, workerError: this.workerError, lastRunAt: s.lastRunAt,
      schedule: { intervalMin: s.settings.intervalMin, sessionOpen: paperSession(this.clock(), s.settings.closedDates),
        nextCheckAt: s.settings.enabled && s.lastRunAt ? new Date(Math.max(this.clock().valueOf(), Date.parse(s.lastRunAt) + s.settings.intervalMin * 60000)).toISOString() : null,
        frequencyNote: "交易时段按间隔检查；间隔从每轮开始计时，一轮未结束不并行。非每轮必成交，休市等待开盘。", forecastHorizonBars: this.configFactory().business?.horizonBars || 5 },
      capabilities: { ...BROKER_CONTRACT, paperTrading: true, aiAutomaticTrading: true, live: new LiveAshareBroker().capabilities() },
      simulation: "虚拟资金；快照全量撮合，无真实盘口排队/部分成交；费用和滑点为可配置假设，不是券商账单" };
  }
  reconcile() {
    const s = this.read();
    const consistent = s.orders.filter(o => o.state === "FILLED").every(o => s.fills.filter(f => f.orderId === o.orderId).reduce((n, f) => n + f.quantity, 0) === o.filledQuantity);
    if (!consistent || s.orders.some(o => o.state === "UNKNOWN")) fail("模拟成交或委托状态待核对，未自动修正", "PAPER_STATE");
    return { mode: "paper", balanced: true, checkedAt: this.clock().toISOString(), orders: s.orders.length, fills: s.fills.length, liveTrading: false };
  }
  configure(input) {
    if (input.confirm !== true || !Number.isSafeInteger(input.revision)) fail("请确认模拟托管设置");
    const keys = Object.keys(defaults());
    if (Object.keys(input).some(k => ![...keys, "revision", "confirm"].includes(k)) || keys.some(k => !Object.hasOwn(input, k))) fail("模拟托管设置字段不完整");
    const next = Object.fromEntries(keys.map(k => [k, input[k]]));
    for (const k of ["enabled", "refreshMaterials", "useSearch"]) if (typeof next[k] !== "boolean") fail("模拟托管开关无效");
    for (const k of ["symbols", "managed"]) if (!Array.isArray(next[k]) || next[k].length > 5 || new Set(next[k]).size !== next[k].length || next[k].some(s => !symbolValid(s))) fail("每个模拟股票列表最多五只A股，不能重复");
    for (const [k, min, max] of [["intervalMin", 1, 1440], ["maxOrderCash", 100, 10000000], ["maxPositionPct", 1, 100], ["maxTotalPct", 1, 100],
      ["stopLossPct", .1, 99], ["takeProfitPct", .1, 1000], ["commissionBps", 0, 100], ["minimumCommission", 0, 100], ["sellTaxBps", 0, 100], ["slippageBps", 0, 100]]) {
      if (!Number.isFinite(next[k]) || next[k] < min || next[k] > max) fail("模拟风控与费用参数超出允许范围");
    }
    if (next.maxPositionPct > next.maxTotalPct || !Number.isInteger(next.intervalMin) || !Array.isArray(next.closedDates) || next.closedDates.length > 366
      || next.closedDates.some(d => typeof d !== "string" || !/^\d{4}-\d{2}-\d{2}$/u.test(d) || !Number.isFinite(Date.parse(d)) || new Date(d).toISOString().slice(0, 10) !== d)) fail("仓位上限或休市日期配置无效");
    const c = this.configFactory();
    if (next.enabled && (!next.symbols.length && !next.managed.length || !c.llm.enabled || !c.quotes.networkEnabled)) fail("开启模拟托管前请指定股票并启用行情及模型");
    if (next.enabled && next.refreshMaterials && !c.collection.networkEnabled || next.enabled && next.useSearch && (!c.collection.networkEnabled || !c.collection.search.enabled || !c.collection.search.configured)) fail("请先开启对应的资讯采集或搜索服务");
    this.update(s => {
      if (!s.connected) fail("请先初始化模拟资金");
      this.reconcile();
      if (s.revision !== input.revision) fail("配置已更新，请重新读取后保存", "CONFLICT");
      s.settings = next; s.epoch++; s.updatedAt = this.clock().toISOString();
    });
    return this.snapshot();
  }
  pause() {
    this.update(s => { s.settings.enabled = false; s.epoch++; s.pausedAt = this.clock().toISOString();
      for (const o of s.orders) if (o.state === "OPEN" && o.source === "AI") Object.assign(o, { state: "CANCELLED", updatedAt: this.clock().toISOString(), cancelReason: "紧急暂停模拟自动交易" }); });
    return this.snapshot();
  }
  fee(s, side, amount) { return cents(Math.max(s.settings.minimumCommission, amount * s.settings.commissionBps / 10000) + (side === "SELL" ? amount * s.settings.sellTaxBps / 10000 : 0)); }
  execute(input, context = {}) {
    this.reconcile();
    if (input.confirm !== true || !symbolValid(input.symbol) || !["BUY", "SELL"].includes(input.side) || !["MARKET", "LIMIT"].includes(input.type)
      || !Number.isSafeInteger(input.quantity) || input.quantity <= 0 || input.quantity > 100000000 || typeof input.clientOrderId !== "string" || !/^[a-zA-Z0-9:_-]{8,160}$/u.test(input.clientOrderId)) fail("请检查模拟委托股票、方向、数量与确认信息");
    if (Object.keys(input).some(k => !["symbol", "side", "quantity", "type", "limitPrice", "clientOrderId", "confirm"].includes(k))) fail("模拟委托包含未知字段");
    if (input.type === "LIMIT" && (!Number.isFinite(input.limitPrice) || input.limitPrice <= 0 || cents(input.limitPrice) !== input.limitPrice)) fail("限价需为正数且最多两位小数");
    const signature = JSON.stringify([input.symbol, input.side, input.quantity, input.type, input.type === "LIMIT" ? input.limitPrice : null]);
    return this.update(s => {
      if (!s.connected) fail("请先初始化模拟资金");
      const previous = s.orders.find(o => o.clientOrderId === input.clientOrderId);
      if (previous) { if (previous.signature !== signature) fail("相同委托编号不能改变订单内容"); return { ...previous, reused: true }; }
      if (context.source === "AI" && (!s.settings.enabled || s.epoch !== context.epoch)) fail("模拟托管已暂停或配置已改变，本次不提交委托");
      const packet = this.quoteProvider(input.symbol), now = this.clock();
      const invalid = paperQuote(packet, input.symbol, now, s.settings.closedDates); if (invalid) fail(invalid);
      const multiplier = 1 + (input.side === "BUY" ? 1 : -1) * s.settings.slippageBps / 10000;
      const price = cents(packet.row.lastPrice * multiplier);
      const limitPrice = input.type === "LIMIT" ? input.limitPrice : price;
      const order = { orderId: randomUUID(), ...input, signature, limitPrice, reservedFee: this.fee(s, input.side, input.quantity * limitPrice), state: "OPEN",
        filledQuantity: 0, averagePrice: null, source: context.source || "MANUAL", decisionId: context.decisionId || null, forecastId: context.forecastId || null,
        analysisId: context.analysisId || null, createdAt: now.toISOString(), updatedAt: now.toISOString(), mode: "paper", liveTrading: false };
      const rejection = paperRisk({ state: s, order, packet, valuation: this.valuation(s), now });
      if (rejection) fail(rejection);
      s.orders.push(order);
      this.matchOne(s, order, packet, true);
      if (order.type === "MARKET" && order.state === "OPEN") { order.state = "EXPIRED"; order.matchReason = "模拟即时委托未满足成交条件"; }
      return structuredClone(order);
    });
  }
  matchOne(s, o, packet, acceptedSnapshot = false) {
    if (o.state !== "OPEN") return;
    const invalid = paperQuote(packet, o.symbol, this.clock(), s.settings.closedDates);
    if (invalid || !acceptedSnapshot && Date.parse(packet.row.marketTimestamp) < Date.parse(o.createdAt)) return;
    const rejection = paperRisk({ state: { ...s, orders: s.orders.filter(other => other.orderId !== o.orderId) }, order: o, packet, valuation: this.valuation({ ...s, orders: s.orders.filter(other => other.orderId !== o.orderId) }), now: this.clock() });
    if (rejection) { o.state = "REJECTED"; o.matchReason = rejection; return; }
    const r = packet.row;
    const rate = /^688|^30/u.test(o.symbol) ? .2 : /^[48]|^92/u.test(o.symbol) ? .3 : /ST/iu.test(r.name || "") ? .05 : .1;
    // Conservative simulated price-band approximation, not a source of live instrument rules.
    const upper = r.upperLimit ?? (Number.isFinite(r.previousClose) ? cents(r.previousClose * (1 + rate)) : null);
    const lower = r.lowerLimit ?? (Number.isFinite(r.previousClose) ? cents(r.previousClose * (1 - rate)) : null);
    if (upper === null || lower === null || (o.side === "BUY" && r.lastPrice >= upper) || (o.side === "SELL" && r.lastPrice <= lower)) {
      o.matchReason = "价格限制或关键参考价缺失，模拟盘不假设能成交"; if (o.type === "MARKET") o.state = "EXPIRED"; return;
    }
    const price = cents(r.lastPrice * (1 + (o.side === "BUY" ? 1 : -1) * s.settings.slippageBps / 10000));
    if (price <= 0 || price > upper || price < lower || o.side === "BUY" && price > o.limitPrice || o.side === "SELL" && price < o.limitPrice) return;
    const amount = cents(price * o.quantity), fees = this.fee(s, o.side, amount);
    if (o.side === "BUY" && amount + fees > s.cash + .001 || o.side === "SELL" && amount <= fees) { o.state = "REJECTED"; o.matchReason = "成交后资金不足或费用超过成交额"; return; }
    let p = s.positions.find(p => p.symbol === o.symbol);
    if (o.side === "BUY") {
      if (!p) { p = { symbol: o.symbol, quantity: 0, cost: 0, lots: [] }; s.positions.push(p); }
      p.quantity += o.quantity; p.cost = cents(p.cost + amount + fees); p.lots.push({ day: paperDay(this.clock()), quantity: o.quantity }); s.cash = cents(s.cash - amount - fees);
    } else {
      const sellable = (p?.lots || []).filter(l => l.day < paperDay(this.clock())).reduce((n, l) => n + l.quantity, 0);
      if (sellable < o.quantity) { o.state = "REJECTED"; o.matchReason = "可卖数量不足，未撮合"; return; }
      const removedCost = p.cost / p.quantity * o.quantity;
      p.quantity -= o.quantity; p.cost = p.quantity ? cents(p.cost - removedCost) : 0;
      let remaining = o.quantity;
      for (const lot of p.lots) if (lot.day < paperDay(this.clock())) { const count = Math.min(remaining, lot.quantity); lot.quantity -= count; remaining -= count; }
      p.lots = p.lots.filter(l => l.quantity); s.cash = cents(s.cash + amount - fees);
      o.realizedPnl = cents(amount - fees - removedCost);
    }
    Object.assign(o, { state: "FILLED", filledQuantity: o.quantity, averagePrice: price, fees, updatedAt: this.clock().toISOString(), quoteAt: r.marketTimestamp });
    s.fills.push({ fillId: randomUUID(), orderId: o.orderId, symbol: o.symbol, side: o.side, quantity: o.quantity, price, amount, fees, source: o.source,
      decisionId: o.decisionId, forecastId: o.forecastId, filledAt: o.updatedAt, quoteAt: r.marketTimestamp, realizedPnl: o.realizedPnl ?? null, mode: "paper" });
  }
  cancel({ orderId, confirm }) {
    if (confirm !== true || typeof orderId !== "string") fail("请确认撤销模拟委托");
    return this.update(s => { const o = s.orders.find(o => o.orderId === orderId); if (!o) fail("未找到模拟委托");
      if (o.state === "CANCELLED") return o; if (o.state !== "OPEN") fail("仅未成交模拟挂单可撤销");
      Object.assign(o, { state: "CANCELLED", updatedAt: this.clock().toISOString() }); return o; });
  }
  async refresh() {
    const s = this.read(); if (!s.connected) return this.snapshot();
    const symbols = [...new Set([...s.positions.filter(p => p.quantity).map(p => p.symbol), ...s.orders.filter(o => o.state === "OPEN").map(o => o.symbol), ...s.settings.symbols, ...s.settings.managed])];
    for (let i = 0; i < symbols.length; i += 5) await this.refreshQuotes(symbols.slice(i, i + 5));
    this.update(current => {
      for (const o of current.orders) if (o.state === "OPEN") {
        if (paperDay(o.createdAt) !== paperDay(this.clock())) { o.state = "EXPIRED"; o.updatedAt = this.clock().toISOString(); }
        else this.matchOne(current, o, this.quoteProvider(o.symbol));
      }
    });
    return this.snapshot();
  }
  async cycle({ confirm = false, automatic = false } = {}, stage = () => {}) {
    if (!confirm || this.running || this.closed) fail("模拟交易正在处理或尚未确认", "PAPER_BUSY");
    const first = this.read();
    if (!first.connected || !first.settings.enabled) fail("请先初始化模拟资金并开启模拟托管");
    if (!paperSession(this.clock(), first.settings.closedDates)) fail("当前非模拟连续交易时段");
    if (automatic && first.lastRunAt && this.clock() - new Date(first.lastRunAt) < first.settings.intervalMin * 60000) return { skipped: true };
    this.running = true;
    const epoch = first.epoch, runId = randomUUID(), results = [];
    try {
      this.update(s => { if (s.epoch !== epoch) fail("模拟配置已变化"); s.lastRunAt = this.clock().toISOString(); });
      const symbols = [...new Set([...first.settings.symbols, ...first.settings.managed])];
      for (const symbol of symbols) {
        if (this.closed || !this.read().settings.enabled || this.read().epoch !== epoch) break;
        const attempt = { attemptId: randomUUID(), runId, symbol, status: "RUNNING", startedAt: this.clock().toISOString() };
        this.update(s => { s.attempts.push(attempt); });
        const progress = message => {
          const current = this.read();
          if (this.closed || !current.settings.enabled || current.epoch !== epoch) fail("模拟托管已暂停或配置改变，本次停止后续研究");
          this.update(state => Object.assign(state.attempts.find(a => a.attemptId === attempt.attemptId), { stage: message, updatedAt: this.clock().toISOString() }));
          stage(message);
        };
        try {
          progress(`正在更新 ${symbol} 行情与模拟风险`); await this.refresh();
          let s = this.read(), position = this.valuation(s).positions.find(p => p.symbol === symbol);
          const invalid = paperQuote(this.quoteProvider(symbol), symbol, this.clock(), s.settings.closedDates); if (invalid) fail(invalid);
          let forecast = null, side = "HOLD", reason = "模型观望，不提交模拟委托";
          const change = position ? (position.lastPrice / position.averageCost - 1) * 100 : 0;
          if (position?.managed && (change <= -s.settings.stopLossPct || change >= s.settings.takeProfitPct)) {
            side = "SELL"; reason = change <= -s.settings.stopLossPct ? "模拟止损条件触发" : "模拟止盈条件触发";
          } else {
            if (s.settings.refreshMaterials || s.settings.useSearch) {
              progress(`正在更新 ${symbol} 新闻财报`);
              const research = await this.prepareResearch(symbol, s.settings, progress);
              this.update(state => Object.assign(state.attempts.find(a => a.attemptId === attempt.attemptId), { research: research || null }));
            }
            if (this.closed || !this.read().settings.enabled || this.read().epoch !== epoch) fail("模拟托管已暂停或配置改变，本次不再请求模型");
            progress(`正在重新核对 ${symbol} 最新报价，再交给模型研判`);
            await this.refreshQuotes([symbol]);
            progress(`正在请配置模型研判 ${symbol}（一次主模型；仅显式配置备用时允许故障切换一次）`);
            if (!this.forecastProvider) fail("模拟预测服务尚未接入");
            forecast = await this.forecastProvider(symbol, progress);
            this.update(state => Object.assign(state.attempts.find(a => a.attemptId === attempt.attemptId), {
              forecastId: forecast.forecastId || null, forecastStatus: forecast.status, blockers: forecast.blockers || [], llmAttempted: Boolean(forecast.llmAttempted) }));
            if (forecast.status !== "TENTATIVE" || forecast.symbol !== symbol || !forecast.forecastId || forecast.blockers?.length || Date.parse(forecast.generatedAt) > this.clock().valueOf()
              || !Number.isFinite(Date.parse(forecast.generatedAt)) || this.clock() - new Date(forecast.generatedAt) > s.settings.intervalMin * 60000) fail(forecast.blockers?.length ? forecast.blockers.map(forecastIssue).join("；") : forecast.status === "FAILED" ? forecastIssue(forecast.errorCode) : "模型预测无效或已过期，本次不交易");
            if (forecast.direction === "UP" && s.settings.symbols.includes(symbol)) side = "BUY";
            if (forecast.direction === "DOWN" && position?.managed) side = "SELL";
            reason = forecast.thesis;
          }
          // Fresh quote and current settings/account checked after a potentially slow model call.
          await this.refresh(); s = this.read();
          if (this.closed || !s.settings.enabled || s.epoch !== epoch) fail("模拟托管已暂停或配置改变，本次不下单");
          const latestConfig = this.configFactory();
          if (forecast && (!latestConfig.llm.enabled || forecast.modelConfigurationRevision !== undefined && forecast.modelConfigurationRevision !== (latestConfig.llm.revision || 0))) fail("模型配置已变化，本次旧预测不用于新模拟委托");
          const v = this.valuation(s); position = v.positions.find(p => p.symbol === symbol);
          const decisionId = randomUUID(), identity = forecast?.forecastId || `${symbol}:${paperDay(this.clock())}:${reason}`;
          const clientOrderId = `ai:${createHash("sha256").update(identity).digest("hex")}`;
          const packet = this.quoteProvider(symbol), price = packet?.row?.lastPrice;
          let quantity = 0;
          if (side === "BUY" && Number.isFinite(price) && v.complete) {
            const symbolRoom = v.equity * s.settings.maxPositionPct / 100 - (position?.marketValue || 0);
            const totalRoom = v.equity * s.settings.maxTotalPct / 100 - v.marketValue;
            const amount = Math.min(s.settings.maxOrderCash, v.availableCash, symbolRoom, totalRoom);
            quantity = Math.max(0, Math.floor((amount - s.settings.minimumCommission) / (price * (1 + (s.settings.slippageBps + s.settings.commissionBps) / 10000)) / 100) * 100);
          } else if (side === "SELL") quantity = position?.sellableQuantity || 0;
          const decision = { decisionId, runId, symbol, side, quantity, reason, forecastId: forecast?.forecastId || null, analysisId: forecast?.analysisId || null,
            references: forecast?.references || [], forecastInputHash: forecast?.inputHash || null, settings: structuredClone(s.settings), quote: structuredClone(packet?.row || null),
            createdAt: this.clock().toISOString(), status: side === "HOLD" ? "HOLD" : "PENDING", mode: "paper", tradeAuthorization: false };
          this.update(current => { current.decisions.push(decision); });
          let order = null, error = null;
          if (side !== "HOLD") {
            try { if (!quantity) fail(side === "SELL" ? "没有可卖数量（可能处于T+1冻结）" : "可用仓位或资金不足一个交易手数");
              order = this.execute({ symbol, side, quantity, type: "MARKET", clientOrderId, confirm: true }, { source: "AI", epoch, decisionId, forecastId: forecast?.forecastId, analysisId: forecast?.analysisId });
            } catch (e) { error = e instanceof PaperAccountError ? e.message : "模拟委托记录异常，请核对后再操作"; }
          }
          this.update(current => { const d = current.decisions.find(d => d.decisionId === decisionId); Object.assign(d, { status: error ? "BLOCKED" : order?.state || "HOLD", error, orderId: order?.orderId || null, reused: order?.reused || false }); });
          results.push({ decisionId, symbol, status: error ? "BLOCKED" : order?.state || "HOLD" });
          this.update(current => Object.assign(current.attempts.find(a => a.attemptId === attempt.attemptId), { status: "COMPLETE", completedAt: this.clock().toISOString() }));
        } catch (e) {
          const message = e instanceof PaperAccountError ? e.message : "采集、模型或存储本次未完成，不自动重复收费请求";
          this.update(s => Object.assign(s.attempts.find(a => a.attemptId === attempt.attemptId), { status: "FAILED", message, completedAt: this.clock().toISOString() }));
          results.push({ symbol, status: "FAILED", message });
        }
      }
      return { runId, mode: "paper", results, liveTrading: false };
    } finally { this.running = false; }
  }
  start() {
    if (this.timer || this.closed) return;
    // Restarts require explicit re-arming, never silently resume paid automatic trading.
    if (this.read().settings.enabled) this.pause();
    if (this.read().attempts.some(a => a.status === "RUNNING") || this.read().decisions.some(d => d.status === "PENDING")) this.update(s => {
      for (const a of s.attempts) if (a.status === "RUNNING") Object.assign(a, { status: "INTERRUPTED", message: "上次模拟流程中断，请核对已有结果；不自动重放付费任务" });
      for (const d of s.decisions) if (d.status === "PENDING") { const o = s.orders.find(o => o.decisionId === d.decisionId); Object.assign(d, { status: o?.state || "INTERRUPTED", orderId: o?.orderId || null }); }
    });
    this.timer = setInterval(async () => {
      if (this.running || this.closed || this.isBusy()) return;
      try { const s = this.read(); if (!s.connected || !paperSession(this.clock(), s.settings.closedDates)) return;
        if (s.orders.some(o => o.state === "OPEN") || s.positions.some(p => p.quantity > 0)) await this.refresh();
        if (s.settings.enabled) await this.cycle({ confirm: true, automatic: true }); this.workerError = null;
      } catch { this.workerError = "模拟任务暂未完成，请核对行情与模拟执行记录"; }
    }, 10000); this.timer.unref();
  }
  stop() { this.closed = true; clearInterval(this.timer); this.timer = null; }
}
export { PaperAccountService, PaperAccountError, defaults as paperDefaults };
