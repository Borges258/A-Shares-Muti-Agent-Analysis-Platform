const valid = (b) => [b.open, b.high, b.low, b.close].every(Number.isFinite) && b.high >= Math.max(b.open, b.close) && b.low <= Math.min(b.open, b.close) && b.low > 0 && Number.isFinite(new Date(b.timestamp ?? b.date ?? b.time).valueOf());
function normalizeBars(input) {
  return input.filter(valid).map((b) => ({ ...b, timestamp: b.timestamp ?? b.date ?? b.time })).sort((a, b) => new Date(a.timestamp) - new Date(b.timestamp));
}
function aggregateBars(bars, period) {
  if (!["week", "month"].includes(period)) return bars;
  const groups = new Map();
  for (const bar of bars) {
    const date = new Date(bar.timestamp);
    // Trading dates follow the exchange's Shanghai calendar, not browser timezone.
    const local = new Date(date.valueOf() + 8 * 3600000);
    if (period === "week") local.setUTCDate(local.getUTCDate() - ((local.getUTCDay() + 6) % 7));
    const key = local.toISOString().slice(0, period === "week" ? 10 : 7);
    if (!groups.has(key)) groups.set(key, { ...bar, volume: Number.isFinite(bar.volume) ? bar.volume : 0 });
    else { const g = groups.get(key); g.high = Math.max(g.high, bar.high); g.low = Math.min(g.low, bar.low); g.close = bar.close; g.volume += Number.isFinite(bar.volume) ? bar.volume : 0; }
  }
  return [...groups.values()];
}
function movingAverage(bars, n) { return bars.map((_, i) => i + 1 < n ? null : bars.slice(i - n + 1, i + 1).reduce((s, b) => s + b.close, 0) / n); }
function macd(bars) {
  let fast, slow, signal = 0;
  return bars.map((b, i) => { fast = i ? fast + 2 / 13 * (b.close - fast) : b.close; slow = i ? slow + 2 / 27 * (b.close - slow) : b.close;
    const dif = fast - slow; signal += 2 / 10 * (dif - signal); return { dif, signal, histogram: 2 * (dif - signal) }; });
}
function renderChart(container, input, { period = "day", indicator = "MA", events = [], trades = [] } = {}) {
  const bars = aggregateBars(normalizeBars(input), period).slice(-80);
  if (!bars.length) {
    container.innerHTML = `<div class="chart-empty"><span aria-hidden="true">▥</span><h3>${period === "intraday" ? "暂无来源分钟行情" : "暂无历史K线"}</h3><p>请刷新关注行情或开启行情推送；加载失败时不会以模拟走势替代。</p><span class="badge">以来源行情时间为准</span></div>`;
    return;
  }
  if (period === "intraday") {
    const minuteBars = normalizeBars(input).slice(-240), lastDay = new Date(minuteBars.at(-1).timestamp).toLocaleDateString("en-CA", { timeZone: "Asia/Shanghai" });
    const points = minuteBars.filter((b) => new Date(b.timestamp).toLocaleDateString("en-CA", { timeZone: "Asia/Shanghai" }) === lastDay);
    const low = Math.min(...points.map((b) => b.low)), high = Math.max(...points.map((b) => b.high)), pad = Math.max((high - low) * .08, high * .002);
    const x = (i) => 20 + i / Math.max(1, points.length - 1) * 530, y = (v) => 20 + (high + pad - v) / (high - low + 2 * pad) * 200;
    container.innerHTML = `<svg viewBox="0 0 620 280" role="img" aria-label="来源分钟走势，非逐笔成交"><polyline fill="none" stroke="var(--blue)" stroke-width="1.5" points="${points.map((b, i) => `${x(i)},${y(b.close)}`).join(" ")}"/><text x="560" y="25" fill="var(--muted)" font-size="11">${high.toFixed(2)}</text><text x="560" y="220" fill="var(--muted)" font-size="11">${low.toFixed(2)}</text><text x="20" y="260" fill="var(--muted)" font-size="11">${lastDay} · ${points.length} 根来源分钟线</text></svg>`;
    return;
  }
  const w = 620, h = 280, left = 14, right = 558, top = 16, bottom = 202, step = (right - left) / bars.length;
  const low = Math.min(...bars.map((b) => b.low)), high = Math.max(...bars.map((b) => b.high)), pad = Math.max((high - low) * .08, high * .002);
  const y = (p) => top + (high + pad - p) / (high - low + 2 * pad) * (bottom - top);
  const x = (i) => left + step * (i + .5);
  const color = (b) => b.close >= b.open ? "var(--up)" : "var(--down)";
  const grid = Array.from({ length: 5 }, (_, i) => { const value = high + pad - (high - low + 2 * pad) * i / 4, yy = y(value); return `<line x1="${left}" x2="${right}" y1="${yy}" y2="${yy}" stroke="var(--border)"/><text x="570" y="${yy + 4}" fill="var(--muted)" font-size="10">${value.toFixed(2)}</text>`; }).join("");
  const candles = bars.map((b, i) => `<g><line x1="${x(i)}" x2="${x(i)}" y1="${y(b.high)}" y2="${y(b.low)}" stroke="${color(b)}"/><rect x="${x(i) - Math.max(1, step * .3)}" y="${Math.min(y(b.open), y(b.close))}" width="${Math.max(2, step * .6)}" height="${Math.max(1, Math.abs(y(b.open) - y(b.close)))}" fill="${color(b)}"/></g>`).join("");
  const lines = indicator === "MA" ? [5, 10, 20].map((n, k) => `<polyline fill="none" stroke="${["#D97706", "#6366F1", "#1D4ED8"][k]}" stroke-width="1.4" points="${movingAverage(bars, n).map((v, i) => v === null ? "" : `${x(i)},${y(v)}`).filter(Boolean).join(" ")}"/>`).join("") : "";
  const volMax = Math.max(...bars.map((b) => Number.isFinite(b.volume) ? b.volume : 0), 1);
  const hist = macd(bars), maxHist = Math.max(...hist.map((m) => Math.abs(m.histogram)), .001);
  const sub = bars.map((b, i) => indicator === "MACD" ? `<rect x="${x(i) - 1}" y="${hist[i].histogram >= 0 ? 240 - hist[i].histogram / maxHist * 20 : 240}" width="2" height="${Math.max(.5, Math.abs(hist[i].histogram) / maxHist * 20)}" fill="${hist[i].histogram >= 0 ? "var(--up)" : "var(--down)"}"/>` : `<rect x="${x(i) - Math.max(1, step * .25)}" y="${256 - (Number.isFinite(b.volume) ? b.volume : 0) / volMax * 36}" width="${Math.max(2, step * .5)}" height="${(Number.isFinite(b.volume) ? b.volume : 0) / volMax * 36}" fill="${color(b)}" opacity=".45"/>`).join("");
  const markers = events.slice(0, 12).map((event, index) => {
    const i = bars.findIndex((b) => new Date(b.timestamp).toISOString().slice(0, 10) === new Date(event.publishedAt).toISOString().slice(0, 10));
    return i < 0 ? "" : `<g data-event="${index}" tabindex="0" role="button" aria-label="查看公告事件"><circle cx="${x(i)}" cy="${y(bars[i].high) - 9}" r="6" fill="var(--purple)"/><text x="${x(i)}" y="${y(bars[i].high) - 6}" text-anchor="middle" font-size="8" fill="white">讯</text></g>`;
  }).join("");
  const escapeText = value => String(value).replace(/[&<>"']/gu, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const groupKey = stamp => { const date = new Date(Date.parse(stamp) + 8 * 3600000); if (period === "week") date.setUTCDate(date.getUTCDate() - (date.getUTCDay() + 6) % 7); return date.toISOString().slice(0, period === "month" ? 7 : 10); };
  const tradeMarkers = trades.slice(0, 100).map((trade, index) => {
    const i = bars.findIndex(b => groupKey(b.timestamp) === groupKey(trade.filledAt)); if (i < 0) return "";
    const yy = Math.max(12, Math.min(196, y(trade.price))), buy = trade.side === "BUY";
    return `<g data-trade="${index}" ${trade.decisionId ? `data-action="paper-decision" data-id="${escapeText(trade.decisionId)}"` : ""} tabindex="0" role="button" aria-label="查看模拟成交"><circle cx="${x(i)}" cy="${yy}" r="9" fill="${buy ? "var(--up)" : "var(--down)"}"/><text x="${x(i)}" y="${yy + 3}" text-anchor="middle" font-size="10" fill="white">${buy ? "B" : "S"}</text><title>模拟${buy ? "买入" : "卖出"} ${trade.quantity}股 @ ${trade.price}</title></g>`;
  }).join("");
  container.innerHTML = `<svg viewBox="0 0 ${w} ${h}" role="img" aria-label="来源K线，含${indicator === "MACD" ? "趋势变化" : "成交量"}指标">${grid}${candles}${lines}${sub}${markers}${tradeMarkers}<text x="${left}" y="276" fill="var(--muted)" font-size="9">${new Date(bars[0].timestamp).toISOString().slice(0, 10)}</text><text x="${right}" y="276" text-anchor="end" fill="var(--muted)" font-size="9">${new Date(bars.at(-1).timestamp).toISOString().slice(0, 10)}</text></svg><div class="chart-tooltip" hidden></div>`;
  const tip = container.querySelector(".chart-tooltip"), svg = container.querySelector("svg");
  svg.addEventListener("pointermove", (e) => {
    const box = svg.getBoundingClientRect(), px = (e.clientX - box.left) / box.width * w;
    const i = Math.max(0, Math.min(bars.length - 1, Math.floor((px - left) / step))), b = bars[i];
    tip.hidden = false; tip.textContent = `${new Date(b.timestamp).toLocaleDateString("zh-CN", { timeZone: "Asia/Shanghai" })}　开 ${b.open.toFixed(2)}　高 ${b.high.toFixed(2)}　低 ${b.low.toFixed(2)}　收 ${b.close.toFixed(2)}`;
    const marker = e.target.closest("[data-event]"); if (marker) tip.textContent = `公告 / 新闻：${events[Number(marker.dataset.event)].title}`;
    const tradeMarker = e.target.closest("[data-trade]"); if (tradeMarker) { const t = trades.slice(0, 100)[Number(tradeMarker.dataset.trade)]; tip.textContent = `模拟${t.side === "BUY" ? "买入" : "卖出"} ${t.quantity}股 · ${t.price}元 · ${t.source === "AI" ? "AI决策" : "人工/条件委托"}`; }
  });
  svg.addEventListener("pointerleave", () => { tip.hidden = true; });
}
export { normalizeBars, aggregateBars, movingAverage, macd, renderChart };
