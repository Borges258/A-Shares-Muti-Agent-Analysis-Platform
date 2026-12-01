// Independent deterministic checks for virtual money only; never a live admission grant.
const paperDay = value => new Date(new Date(value).valueOf() + 8 * 3600000).toISOString().slice(0, 10);
function paperSession(now, closedDates = []) {
  const local = new Date(now.valueOf() + 8 * 3600000), minute = local.getUTCHours() * 60 + local.getUTCMinutes();
  return !closedDates.includes(paperDay(now)) && local.getUTCDay() > 0 && local.getUTCDay() < 6
    && (minute >= 570 && minute < 690 || minute >= 780 && minute < 900);
}
function paperQuote(packet, symbol, now, closedDates = []) {
  if (!paperSession(now, closedDates)) return "当前非模拟连续交易时段或已设置休市";
  const r = packet?.row, stamp = Date.parse(r?.marketTimestamp);
  if (!r || r.symbol !== symbol || packet.stale || packet.quoteError || !Number.isFinite(stamp) || stamp > now.valueOf() || now.valueOf() - stamp > 60000
    || paperDay(stamp) !== paperDay(now) || !Number.isFinite(r.lastPrice) || r.lastPrice <= 0) return "缺少有效的当日实时行情，请刷新后重试";
  if (r.suspended || !Number.isFinite(r.volume) || r.volume <= 0) return "停牌或缺少有效成交量，模拟盘不撮合";
  return null;
}
function paperRisk({ state, order, packet, valuation, now }) {
  const reason = paperQuote(packet, order.symbol, now, state.settings.closedDates);
  if (reason) return reason;
  if (state.orders.some(o => o.state === "UNKNOWN")) return "存在状态未知委托，请先核对，暂停新委托";
  if (order.side === "BUY") {
    if (order.quantity < (/^688/u.test(order.symbol) ? 200 : 100) || order.quantity % 100 !== 0) return "模拟买入按100股整数手，科创板至少200股";
    if (!valuation.complete) return "部分持仓缺少有效估值，暂不增加风险";
    const cost = order.quantity * order.limitPrice;
    if (cost > state.settings.maxOrderCash + .001) return "超过单笔模拟金额上限";
    const held = state.positions.find(p => p.symbol === order.symbol)?.quantity || 0;
    const outstanding = state.orders.filter(o => o.state === "OPEN" && o.side === "BUY");
    const pending = outstanding.reduce((sum, o) => sum + o.quantity * o.limitPrice, 0);
    const symbolPending = outstanding.filter(o => o.symbol === order.symbol).reduce((sum, o) => sum + o.quantity * o.limitPrice, 0);
    if ((held * packet.row.lastPrice + symbolPending + cost) / valuation.equity * 100 > state.settings.maxPositionPct + .001) return "超过单股模拟仓位上限";
    if ((valuation.marketValue + pending + cost) / valuation.equity * 100 > state.settings.maxTotalPct + .001) return "超过总模拟仓位上限";
    if (cost + order.reservedFee > valuation.availableCash + .001) return "模拟可用资金不足（含费用和挂单冻结）";
  } else {
    const p = state.positions.find(p => p.symbol === order.symbol);
    const sellable = (p?.lots || []).filter(l => l.day < paperDay(now)).reduce((sum, l) => sum + l.quantity, 0);
    const frozen = state.orders.filter(o => o.state === "OPEN" && o.side === "SELL" && o.symbol === order.symbol).reduce((sum, o) => sum + o.quantity, 0);
    if (order.quantity > sellable - frozen) return "可卖数量不足；当日买入按T+1冻结，挂单占用可卖数量";
    if (order.quantity % 100 && order.quantity !== sellable - frozen) return "模拟卖出按100股整数手，剩余零股可一次卖出";
  }
  return null;
}
export { paperDay, paperSession, paperQuote, paperRisk };
