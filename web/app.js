import { renderChart } from "/chart.js";

let collaborationUiPromise;
function loadCollaborationUi() {
  return collaborationUiPromise ||= import("/collaboration.js").then(m => m.createCollaborationUi({ api, modal, closeModal, toast, e, time, state, renderWorkbench, pollJob }))
    .catch(() => { collaborationUiPromise = null; throw new Error("协同研究页面暂未加载，请重启服务并刷新页面"); });
}

const $ = (selector) => document.querySelector(selector);
const escape = (value) => String(value ?? "").replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
const e = escape;
const DISCLAIMER = "AI分析仅供参考，不构成绝对投资收益保证";
const num = (value, digits = 2) => Number.isFinite(value) ? value.toLocaleString("zh-CN", { minimumFractionDigits: digits, maximumFractionDigits: digits }) : "—";
const pct = (value) => Number.isFinite(value) ? `${value >= 0 ? "+" : ""}${num(value)}%` : "—";
const tone = (value) => Number.isFinite(value) ? value > 0 ? "up" : value < 0 ? "down" : "neutral" : "muted";
const money = (value) => !Number.isFinite(value) ? "—" : Math.abs(value) >= 1e8 ? `${num(value / 1e8)}亿` : Math.abs(value) >= 1e4 ? `${num(value / 1e4)}万` : num(value);
const time = (value) => value && Number.isFinite(new Date(value).valueOf()) ? new Date(value).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai", hour12: false }) : "暂无时间记录";
const readPref = (key, fallback) => { try { return JSON.parse(localStorage.getItem(`zhiyan.${key}`)) ?? fallback; } catch { return fallback; } };
const savePref = (key, value) => { try { localStorage.setItem(`zhiyan.${key}`, JSON.stringify(value)); } catch { toast("浏览器暂时无法保存偏好，本次设置仍有效"); } if (["theme", "colors", "watch"].includes(key) && state.token) queuePreferences(); };
const state = { page: "workbench", selected: null, stock: null, stocks: [], tab: "all", analysis: null, history: [], evidence: [], bars: [],
  status: null, llm: null, portfolio: { positions: [], orders: [] }, marketPage: 1, marketType: "all", focus: false,
  period: "day", indicator: "MA", watch: readPref("watch", []), job: null, loading: false, selectionVersion: 0, forecasts: [], predictions: new Map(), quoteOn: false, quotePackets: new Map(), minuteBars: [] };
if (!Array.isArray(state.watch)) state.watch = [];
document.documentElement.dataset.theme = readPref("theme", "light") === "dark" ? "dark" : "light";
document.documentElement.dataset.colors = readPref("colors", "cn") === "us" ? "us" : "cn";
document.body.classList.toggle("collapsed", Boolean(readPref("collapsed", false)));
let pageVersion = 0, searchVersion = 0, toastTimer, pollTimer, searchTimer, priorFocus;
let preferenceTimer, preferenceEdits = 0, preferenceReadPromise = Promise.resolve(), preferenceChain = Promise.resolve();
function queuePreferences() {
  preferenceEdits++;
  clearTimeout(preferenceTimer);
  preferenceTimer = setTimeout(() => {
    preferenceChain = preferenceChain.then(async () => {
      await preferenceReadPromise;
      const next = await api("/preferences", { revision: state.preferenceRevision || 0, watch: state.watch,
        theme: document.documentElement.dataset.theme, colors: document.documentElement.dataset.colors });
      state.preferenceRevision = next.revision;
    }).catch(() => toast("偏好尚未保存到工作台，请刷新页面后重试；本次浏览器设置仍保留"));
  }, 400);
}
function paintIndices() {
  const items = state.indices?.items || [];
  const ticker = $(".index-ticker");
  if (ticker && items.length) { ticker.setAttribute("aria-label", "大盘指数行情"); ticker.title = "按来源时间更新，休市或更新失败保留最后行情";
    ticker.innerHTML = items.map((i) => `<span title="${e(time(i.row?.marketTimestamp))} · ${i.stale ? "待更新" : "已更新"}">${e(i.name)} <b class="${tone(i.row?.changePercent)}">${num(i.row?.lastPrice)}</b> <small class="${tone(i.row?.changePercent)}">${pct(i.row?.changePercent)}</small></span>`).join(""); }
  if ($("#index-cards")) $("#index-cards").innerHTML = indexCards();
}
function indexCards() {
  return (state.indices?.items || []).map((i) => `<div class="card index-card"><div><h3>${e(i.name)}</h3><b class="${tone(i.row?.changePercent)}">${num(i.row?.lastPrice)}</b><small class="${tone(i.row?.changePercent)}">${pct(i.row?.changePercent)}</small><small>${e(time(i.row?.marketTimestamp))}</small><small>${i.error ? "更新失败，保留已有行情" : i.stale ? "行情待更新 / 休市" : "按来源时间更新"}</small></div></div>`).join("") || empty("暂无指数行情", "开启行情更新或手动刷新后显示。");
}
async function updateNotifications() {
  try {
    const data = await api("/notifications"); state.notifications = data.items;
    const seen = readPref("notificationSeen", []), dot = $(".notification i");
    if (dot) dot.hidden = !data.items.some((n) => !seen.includes(n.notificationId));
  } catch { /* A reminder failure must not block viewing stocks. */ }
}
async function showNotifications() {
  await updateNotifications();
  const items = state.notifications || [];
  modal("研究与行情提醒", items.map((n) => `<div class="check-row"><div><h3>${e(n.title)}</h3><p>${e(n.message)}</p><small class="muted">${e(time(n.createdAt))}</small></div>${badge(n.severity === "warning" ? "需关注" : "已完成", n.severity === "warning" ? "observe" : "blue")}</div>`).join("") || empty("暂无新提醒", "研究结果及行情更新异常会在这里提示。"), '<button data-action="close">关闭</button><button data-action="jobs">查看研究任务</button>');
  savePref("notificationSeen", items.map((n) => n.notificationId));
  if ($(".notification i")) $(".notification i").hidden = true;
}
const nav = [
  ["workbench", "智能工作台", "M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z"],
  ["market", "实时行情与情报", "M3 17l5-6 5 3 7-10 M3 21h18"],
  ["portfolio", "我的持仓与交易", "M3 7h18v14H3z M8 7V3h8v4 M3 12h18 M10 12v3h4v-3"],
  ["team", "AI智囊团与模型配置", "M9 3h6v4H9z M3 17h6v4H3z M15 17h6v4h-6z M12 7v5 M6 17v-5h12v5"],
  ["risk", "策略规则与风控中心", "M12 2l8 4v6c0 5-8 10-8 10S4 17 4 12V6z M8 12l3 3 5-6"]
];
function icon(path) { return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${path}"/></svg>`; }
function badge(text, kind = "") { return `<span class="badge ${kind}">${e(text)}</span>`; }
function empty(title, description, action = "", button = "") { return `<div class="empty-state"><span class="empty-symbol" aria-hidden="true">◇</span><h3>${e(title)}</h3><p>${e(description)}</p>${action ? `<button data-action="${action}">${e(button)}</button>` : ""}</div>`; }
function disclaimer() { return `<p class="disclaimer">${DISCLAIMER}</p>`; }
function sourceName(id) {
  const value = String(id || "").toLowerCase();
  return value.includes("sina") ? "新浪财经" : value.includes("eastmoney") ? "东方财富" : value.includes("cninfo") ? "巨潮资讯"
    : /sse|szse|bse|exchange/u.test(value) ? "交易所公告" : value.includes("tavily") ? "联网搜索线索" : "原始资料";
}
function heading(title, subtitle, actions = "") { return `<div class="page-heading"><div><div class="eyebrow">智研 / ${e(nav.find((n) => n[0] === state.page)?.[1] ?? "投资工作空间")}</div><h1>${title}</h1><p class="heading-sub">${subtitle}</p></div><div class="actions">${["workbench", "market", "portfolio"].includes(state.page) ? '<button data-action="quote-refresh">刷新关注行情</button><button data-action="quote-toggle" aria-pressed="' + state.quoteOn + '">' + (state.quoteOn ? "暂停行情推送" : "开启行情推送") + '</button>' : ""}${["workbench", "market"].includes(state.page) ? '<button data-action="business">定时投研与预测</button><button data-action="collection">财报与新闻库</button>' : ""}${actions}</div></div><div id="quote-status" class="quote-status" role="status" aria-live="polite">${e(quoteStatusText())}</div>`; }
function metric(title, value, note, mark = "", cls = "") { return `<div class="card metric"><div class="metric-label">${title}<span class="muted">${mark}</span></div><div class="metric-value ${cls}">${value}</div><p class="metric-note">${note}</p></div>`; }
function toast(message) { clearTimeout(toastTimer); $("#toast").textContent = message; $("#toast").hidden = false; toastTimer = setTimeout(() => { $("#toast").hidden = true; }, 4500); }
async function api(endpoint, body, { timeoutMs = 15000 } = {}) {
  let response;
  try {
    response = await fetch(`/api/v1${endpoint}`, { method: body ? "POST" : "GET", headers: body ? { "content-type": "application/json", "x-workspace-token": state.token } : {}, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(timeoutMs) });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error?.message ?? "暂时无法读取资料，请稍后重试");
    return payload.data;
  } catch (error) { throw new Error(response ? error.message : error.name === "TimeoutError" ? "本次操作等待超时，请先重新读取结果，勿重复提交" : "本地工作台暂时无法连接，请确认网页服务仍在运行后重试"); }
}
function activateNav() {
  $("#navigation").innerHTML = nav.map(([key, title, shape]) => `<a class="nav-item ${state.page === key ? "active" : ""}" href="#${key}" ${state.page === key ? 'aria-current="page"' : ""} title="${title}">${icon(shape)}<span>${title}</span></a>`).join("");
  document.title = `${nav.find((n) => n[0] === state.page)?.[1]} · 智研股票工作台`;
}
let quoteSource, quoteReconnect, quoteGeneration = 0, pointerHeld = false, quotePaintPending = false;
const quoteHistoryPackets = new Map();
document.addEventListener("pointerdown", () => { pointerHeld = true; }, true);
const releaseQuotePaint = () => { pointerHeld = false; if (quotePaintPending) setTimeout(() => { quotePaintPending = false; paintQuoteView(); }, 0); };
document.addEventListener("pointerup", releaseQuotePaint, true);
document.addEventListener("pointercancel", releaseQuotePaint, true);
window.addEventListener("blur", releaseQuotePaint);
function quoteSymbols() {
  return [...new Set([state.selected, ...state.watch, ...state.portfolio.positions.filter((p) => p.quantity > 0).map((p) => p.symbol)])]
    .filter((s) => typeof s === "string" && /^(?:6\d{5}|[03]\d{5}|[48]\d{5}|92\d{4})$/u.test(s)).slice(0, 5);
}
function quoteStatusText() {
  const packet = state.quotePackets.get(state.selected);
  const prefix = state.quoteMessage || (state.quoteOn ? "行情推送已开启" : "行情推送已暂停");
  return `${prefix} · 仅更新当前股票及关注/持仓股（最多5只），非全市场实时行情。${packet?.row ? `行情 ${time(packet.row.marketTimestamp)}；接收 ${time(packet.receivedAt)}。${packet.quoteError ? "更新失败，保留旧值" : packet.stale ? "来源行情已过期或待核对" : "按来源时间展示"}。${packet.marketSession ? "" : "当前非常规交易时段。"}${packet.historyError ? "部分K线更新失败，保留已有数据。" : ""}${packet.persistenceError ? "本地留存失败，当前显示仅来自内存。" : ""}` : "程序获取快照后推送，不调用AI，不代表交易所逐笔行情。"}`;
}
function mergeQuoteBars(packet, prior) {
  if (packet.dailyHistoryReady) return packet.bars;
  const day = (stamp) => new Date(Date.parse(stamp) + 8 * 3600000).toISOString().slice(0, 10);
  const current = day(packet.row.marketTimestamp);
  return [...prior.filter((b) => day(b.timestamp) < current), ...packet.bars];
}
function paintQuoteView() {
  if (pointerHeld) { quotePaintPending = true; return; }
  if ($("#quote-status")) $("#quote-status").textContent = quoteStatusText();
  document.querySelectorAll('[data-action="quote-toggle"]').forEach((b) => { b.textContent = state.quoteOn ? "暂停行情推送" : "开启行情推送"; b.setAttribute("aria-pressed", String(state.quoteOn)); });
  const selected = state.quotePackets.get(state.selected);
  if (selected?.row && state.stock && (!state.stock.marketTimestamp || Date.parse(selected.row.marketTimestamp) >= Date.parse(state.stock.marketTimestamp))) {
    state.stock = { ...state.stock, ...selected.row }; state.bars = mergeQuoteBars(selected, state.bars); state.minuteBars = selected.minuteBars;
    if ($("#stock-canvas")) { $("#stock-canvas").innerHTML = stockCanvas(); drawChart(); }
  }
  if (state.page === "workbench" && $(".stock-panel")) $(".stock-panel").innerHTML = stockList();
  if (state.page === "market" || state.page === "portfolio") {
    document.querySelectorAll('tr [data-action="select-stock"][data-symbol]').forEach((button) => {
      const packet = state.quotePackets.get(button.dataset.symbol); if (!packet?.row) return;
      const row = packet.row, cells = button.closest("tr").querySelectorAll("td");
      if (state.page === "market") {
        cells[1].textContent = num(row.lastPrice); cells[2].textContent = pct(row.changePercent); cells[3].textContent = money(row.turnover);
        cells[1].className = cells[2].className = tone(row.changePercent);
        cells[1].title = `${time(row.marketTimestamp)} · ${packet.stale ? "资料待更新" : "来源快照"}`;
      } else {
        const position = state.portfolio.positions.find((p) => p.symbol === row.symbol);
        cells[2].textContent = `${num(position?.averageCost)} / ${num(row.lastPrice)}`;
        cells[3].textContent = `${money(position ? position.quantity * row.lastPrice : null)} · 行情估值`;
      }
    });
  }
}
function applyQuoteData(data) {
  if (data.indices) { state.indices = data.indices; paintIndices(); }
  state.quoteStaleMs = data.status?.staleMs || 15000;
  for (const packet of data.items || []) {
    if (!packet.row) {
      quoteHistoryPackets.set(packet.symbol, packet);
      if (quoteHistoryPackets.size > 50) quoteHistoryPackets.delete(quoteHistoryPackets.keys().next().value);
      if (packet.quoteError === "QUOTE_UNAVAILABLE") state.quoteMessage = "报价来源暂时不可用，保留原报价；K线单独加载，请稍后刷新";
      if (packet.symbol === state.selected) {
        if (packet.bars?.length) state.bars = packet.bars;
        if (packet.minuteBars?.length) state.minuteBars = packet.minuteBars;
        if (packet.historyError) state.quoteMessage += "；部分K线来源未返回数据";
        drawChart();
      }
      continue;
    }
    const prior = state.quotePackets.get(packet.symbol);
    if (prior && Date.parse(prior.row.marketTimestamp) > Date.parse(packet.row.marketTimestamp)) continue;
    state.quotePackets.set(packet.symbol, packet);
    if (state.quotePackets.size > 50) state.quotePackets.delete(state.quotePackets.keys().next().value);
    state.stocks = state.stocks.map((r) => r.symbol === packet.symbol ? { ...r, ...packet.row } : r);
    state.portfolio.positions = state.portfolio.positions.map((p) => p.symbol === packet.symbol ? { ...p, lastPrice: packet.row.lastPrice } : p);
  }
  paintQuoteView();
}
function stopQuoteStream() { quoteGeneration++; clearTimeout(quoteReconnect); quoteSource?.close(); quoteSource = null; }
async function startQuoteStream() {
  stopQuoteStream();
  if (!state.quoteOn || document.hidden || !quoteSymbols().length) return;
  const generation = quoteGeneration;
  try {
    const { ticket } = await api("/quotes/ticket", { symbols: quoteSymbols() });
    if (generation !== quoteGeneration || !state.quoteOn || document.hidden) return;
    const source = quoteSource = new EventSource(`/api/v1/quotes/stream?ticket=${encodeURIComponent(ticket)}`);
    source.addEventListener("quotes", (event) => {
      if (generation !== quoteGeneration) return;
      try { state.quoteMessage = "行情推送已连接（定时快照）"; applyQuoteData(JSON.parse(event.data)); } catch { state.quoteMessage = "行情资料暂时无法解析，请手动刷新"; paintQuoteView(); }
    });
    source.onerror = () => {
      if (generation !== quoteGeneration) return;
      source.close(); state.quoteMessage = "行情连接中断，保留已有数据，稍后重连"; paintQuoteView();
      quoteReconnect = setTimeout(startQuoteStream, 10000);
    };
  } catch (error) { if (generation === quoteGeneration) { state.quoteOn = false; state.quoteMessage = error.message; paintQuoteView(); } }
}
async function refreshQuotes(button) {
  const symbols = quoteSymbols(); if (!symbols.length) return toast("请先选择股票或添加自选");
  button.disabled = true; state.quoteMessage = "正在向行情来源查询最新报价"; paintQuoteView();
  try {
    void api("/indices/refresh", {}).then((data) => { state.indices = data; paintIndices(); }).catch(() => toast("指数暂未更新，保留已有行情"));
    const data = await api("/quotes/refresh", { symbols });
    state.quoteMessage = data.items.some((p) => !p.row || p.quoteError) ? "部分行情未更新，请稍后重试" : "已查询行情来源；K线独立更新";
    applyQuoteData(data);
    if (!state.quoteOn) for (const delay of [1500, 6000]) setTimeout(async () => { try { applyQuoteData(await api(`/quotes/snapshot?symbols=${symbols.join(",")}`)); } catch { /* Existing quotes remain visible. */ } }, delay);
  } catch (error) { state.quoteMessage = error.message; paintQuoteView(); }
  finally { button.disabled = false; }
}
document.addEventListener("visibilitychange", () => { if (document.hidden) { stopQuoteStream(); state.quoteMessage = "页面在后台，行情推送已暂停"; } else if (state.quoteOn) startQuoteStream(); });
window.addEventListener("pagehide", stopQuoteStream);
setInterval(() => {
  let changed = false;
  for (const packet of state.quotePackets.values()) if (!packet.stale && Date.now() - Date.parse(packet.row.marketTimestamp) > (state.quoteStaleMs || 15000)) { packet.stale = true; changed = true; }
  if (changed) paintQuoteView();
}, 5000);
// Optional configuration must not prevent the workspace and its controls from starting.
let modelSettingsUiPromise;
let paperUiPromise;
function loadPaperUi() {
  return paperUiPromise ??= import("/paper-trading.js").then(module => module.createPaperTradingUi({ api, modal, closeModal, toast, e, badge, money, num, pct, time,
    heading, state, navigate, renderWorkbench, pollJob })).catch(() => { paperUiPromise = null; throw new Error("模拟交易页面暂未加载，请重启服务并刷新页面"); });
}
function loadModelSettingsUi() {
  if (!modelSettingsUiPromise) {
    modelSettingsUiPromise = (async () => {
      let timer;
      try {
        const module = await Promise.race([
          import("/model-settings.js"),
          new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("timeout")), 10000); })
        ]);
        return module.createModelSettingsUi({ api, modal, closeModal, toast, e, heading, badge, state });
      } catch {
        modelSettingsUiPromise = null;
        throw new Error("模型配置页面暂时无法加载。若刚更新过工作台，请重启本地网页服务并刷新页面；其他页面仍可使用。");
      } finally { clearTimeout(timer); }
    })();
  }
  return modelSettingsUiPromise;
}
function safetyBanner() { return `<div class="banner"><span class="banner-icon">◇</span><div><strong>${state.paper?.settings.enabled ? "AI模拟自动交易运行中 · 仅虚拟资金" : "模拟投研模式 · 真实交易未接入"}</strong><p>模拟成交不代表真实市场可成交；AI可能产生偏差，请核对原始资料。</p></div>${state.paper?.settings.enabled ? '<button data-action="paper-pause">紧急暂停模拟自动交易</button>' : '<button data-action="mode">模拟账户与托管</button>'}</div>`; }
function activationBanner() {
  if (state.llm?.enabled) return "";
  const configured = state.llm?.providers?.some((p) => p.configured);
  return `<div class="banner activation"><span class="banner-icon" aria-hidden="true">✧</span><div><strong>${configured ? "您的AI大脑已配置，付费分析尚未启用" : "您的AI智囊团尚未激活，前往一键配置模型大脑"}</strong><p>本地七位研究专家仍可整理已有资料；网页不会自动调用付费模型。</p></div><div class="actions"><a href="#team">${configured ? "查看模型配置 →" : "前往配置 →"}</a></div></div>`;
}
function jobBanner() {
  if (!state.job) return "";
  const busy = ["QUEUED", "RUNNING"].includes(state.job.status);
  return `<div class="job-banner" role="status">${busy ? '<span class="spinner"></span>' : '<span class="purple-text">✓</span>'}<span>${e(state.job.stage)}</span>${busy && state.job.kind === "pipeline" ? '<button data-action="job-cancel">停止后续研究</button>' : ""}<button data-action="jobs">查看研究任务</button></div>`;
}
function analysisTiming() {
  const a = state.analysis;
  if (!a) return "";
  const newer = !a.marketAsOf || Date.parse(state.stock?.marketTimestamp) > Date.parse(a.marketAsOf);
  return `<p class="small ${newer ? "neutral" : "muted"}">分析依据：${e(time(a.marketAsOf))}。${newer ? "当前行情已更新，此分析不会随报价自动重算。" : "查看结论时请同时核对资料时点。"}</p>`;
}
function stockList() {
  let rows = state.stocks;
  if (state.tab === "watch") rows = rows.filter((r) => state.watch.includes(r.symbol));
  if (state.tab === "positions") rows = rows.filter((r) => state.portfolio.positions.some((p) => p.symbol === r.symbol && p.quantity > 0));
  if (state.tab === "focus") rows = rows.filter((r) => r.focused);
  return `<div class="tabs" role="tablist" aria-label="股票列表"><button role="tab" aria-selected="${state.tab === "watch"}" class="${state.tab === "watch" ? "active" : ""}" data-action="stock-tab" data-value="watch">全部自选</button><button role="tab" aria-selected="${state.tab === "positions"}" class="${state.tab === "positions" ? "active" : ""}" data-action="stock-tab" data-value="positions">当前持仓</button><button role="tab" aria-selected="${state.tab === "focus"}" class="${state.tab === "focus" ? "active" : ""}" data-action="stock-tab" data-value="focus">AI关注</button></div>
    <div class="stock-subhead"><span>${state.tab === "all" ? "本地行情浏览" : state.tab === "watch" ? "本机自选" : state.tab === "focus" ? "研究候选 · 非买入推荐" : "仅模拟持仓"}</span><button class="subtle small" data-action="stock-tab" data-value="all">全部</button></div><div class="stock-list">${rows.length ? rows.map((r) => `<button class="stock-row ${r.symbol === state.selected ? "selected" : ""}" data-action="select-stock" data-symbol="${e(r.symbol)}" aria-pressed="${r.symbol === state.selected}"><span><span class="stock-name">${e(r.name)}</span><br><span class="stock-symbol">${e(r.symbol)}</span><br>${predictionBadge(r)}</span><span><span class="stock-price ${tone(r.changePercent)}">${num(r.lastPrice)}</span><br>${badge(pct(r.changePercent), tone(r.changePercent))}</span></button>`).join("") : empty("暂无股票", state.tab === "watch" ? "搜索股票后点击星标，可加入本机自选。" : "当前分类尚无本地记录。", "stock-all", "浏览本地行情")}</div><div class="panel-foot">${rows.length} 只 · 最多展示本地前100只，其他可全局搜索</div>`;
}
function stockCanvas() {
  const s = state.stock;
  if (!s) return empty("选择一只股票开始研究", "从左侧列表或顶部搜索选择股票，行情与专家意见将同步切换。");
  const a = state.analysis;
  const quote = state.quotePackets.get(s.symbol);
  const selected = state.watch.includes(s.symbol);
  return `${analysisTiming()}<div class="stock-detail"><div class="stock-detail-top"><div class="stock-detail-title">${e(s.name)}<small>${e(s.symbol)}</small><button class="subtle" data-action="watch" aria-label="${selected ? "移出" : "加入"}本机自选" title="${selected ? "移出" : "加入"}本机自选">${selected ? "★" : "☆"}</button></div><div class="actions"><button data-action="paper-trade" data-value="BUY" data-symbol="${e(s.symbol)}">模拟买入</button><button data-action="paper-trade" data-value="SELL" data-symbol="${e(s.symbol)}">模拟卖出</button></div></div>
    <div class="price-line"><span class="price-large ${tone(s.changePercent)}">${num(s.lastPrice)}</span><span class="${tone(s.changePercent)}">${pct(s.changePercent)}</span>${badge(quote ? quote.stale ? "行情待更新" : "联网行情快照" : "本地快照")}</div><div class="price-meta"><span>成交额<b>${money(s.turnover)}</b></span><span>市盈率<b>${num(s.pe)}</b></span><span>换手率<b>—</b></span><span>涨跌额<b class="${tone(s.changeAmount)}">${Number.isFinite(s.changeAmount) && s.changeAmount > 0 ? "+" : ""}${num(s.changeAmount)}</b></span><span>今开<b>${num(s.open)}</b></span><span>最高 / 最低<b>${num(s.high)} / ${num(s.low)}</b></span><span>成交量（股）<b>${num(s.volume, 0)}</b></span></div><p class="small muted">行情时点 ${e(time(s.marketTimestamp ?? s.asOf))}（北京时间）${quote ? ` · 接收 ${e(time(quote.receivedAt))}` : ""}</p></div>
    <div class="chart-toolbar"><div class="segmented" aria-label="行情周期">${[["intraday", "分时"], ["day", "日K"], ["week", "周K"], ["month", "月K"]].map(([key, name]) => `<button data-action="period" data-value="${key}" class="${state.period === key ? "active" : ""}" aria-pressed="${state.period === key}">${name}</button>`).join("")}</div><div class="segmented" aria-label="图表指标">${["MA", "MACD", "VOL"].map((name) => `<button data-action="indicator" data-value="${name}" class="${state.indicator === name ? "active" : ""}">${name}</button>`).join("")}</div></div>
    <div class="chart-legend"><span>${state.period === "intraday" ? "来源分钟走势" : state.period === "week" ? "周K · 本周未定稿" : state.period === "month" ? "月K · 本月未定稿" : quote ? "日K · 当日行情动态更新，未定稿" : "历史日K · 未联网更新"}</span>${state.indicator === "MA" ? '<span class="neutral">MA5</span><span class="purple-text">MA10</span><span>MA20</span>' : `<span>${state.indicator === "MACD" ? "趋势变化" : "成交量"}</span>`}<span title="来自本地模拟成交记录，非真实成交"><b class="up">B</b> / <b class="down">S</b> 模拟成交</span></div><div id="chart" class="chart-wrap"></div>
    <div class="decision-box"><div class="decision-title"><h3>当前研究意见</h3>${predictionBadge(s)}</div>${forecastRange(predictionFor(s))}<p>${e(predictionFor(s).reason || a?.summary || "尚无该股票预测，可开启AI托管或主动生成涨跌幅预测。")}</p><div class="decision-actions"><button data-action="predict">生成涨跌幅预测</button><button data-action="paper-settings">AI自动托管</button><button data-action="analyze">更新资料简报</button><button class="primary" data-action="expert">请AI专家解读</button></div>${disclaimer()}</div>`;
}
function agentPanel() {
  const a = state.analysis;
  return `<div class="card analyst-panel"><div class="card-head"><h2>✧ AI多专家协同简报</h2>${badge("本地分析", "ai")}</div><div class="panel-foot">历史研究意见 · 非实时联网推理流</div>${a ? `<div class="timeline">${a.reports.map((r) => `<article class="agent-card"><div class="agent-top"><span class="agent-name">${e(r.name)}</span>${badge(r.statusLabel, r.status === "READY" ? "blue" : "observe")}</div><p>${e(r.summary)}</p><div class="source"><span>${r.evidenceIds?.length ?? 0} 条引用依据</span>${r.evidenceIds?.length ? `<button class="subtle small" data-action="agent-evidence" data-id="${e(r.agentId)}">查看信源 ↗</button>` : ""}</div>${disclaimer()}</article>`).join("")}<div class="coverage"><span>资料就绪 ${a.reports.filter((r) => r.status === "READY").length}/${a.reports.length}</span><div class="progress-track"><div class="progress-fill" style="width:${a.reports.length ? a.reports.filter((r) => r.status === "READY").length / a.reports.length * 100 : 0}%"></div></div></div><p class="small muted">就绪比例仅表示资料状态，不是买入评分。</p>${a.llmSummary ? `<hr><h3>辅助研究摘要</h3><p class="small">${e(a.llmSummary)}</p>${disclaimer()}` : ""}${a.llmUnavailable ? '<p class="small neutral">辅助模型本次未返回结果；未启用自动备用切换，本地研究与交易禁用状态不受影响。</p>' : ""}<div class="actions section-gap"><button class="small" data-action="replay">核对历史依据</button><button class="small" data-action="analysis-history">历史简报</button></div></div>` : empty("专家正在等待资料", "运行本地分析后，将按角色展示研究结果和来源，不会消耗付费模型额度。", "analyze", "开始本地分析")}</div>
    <details class="card assistant-reserved" ${state.assistantExpanded ? "open" : ""}><summary>投资助手 · 问答与价格条件</summary><div class="chat-panel"><div class="chat-body"><p class="small muted">根据已保存资料回答，每次确认后请求一次主模型；仅显式设置备用时，故障可切换一次并可能另计费。交易条件需另行明确确认。</p><div class="quick-prompts">${["季报现金流怎么样？", "有哪些待核验风险？"].map((q) => `<button data-action="prompt" data-value="${q}">${q}</button>`).join("")}</div><div class="chat-input"><textarea id="chat-input" aria-label="投资助手问题草稿" placeholder="输入你关心的问题"></textarea></div><div class="actions"><button class="primary" data-action="paper-chat">向投资助手提问</button><button data-action="paper-chat-history">问答记录</button><button data-action="paper-alerts">价格提醒 / 模拟清仓</button></div>${disclaimer()}</div></div></details>`;
}
function drawChart() {
  if ($("#chart")) renderChart($("#chart"), state.period === "intraday" ? state.minuteBars : state.bars, { period: state.period, indicator: state.indicator, trades: (state.paper?.fills || []).filter(f => f.symbol === state.selected), events: state.evidence.filter((r) => r.publishedAt && Number.isFinite(new Date(r.publishedAt).valueOf())) });
}
function renderWorkbench() {
  if (pointerHeld) { setTimeout(() => { if (state.page === "workbench") renderWorkbench(); }, 50); return; }
  const input = $("#chat-input"), hadFocus = document.activeElement === input, draft = input?.value ?? state.chatDraft ?? "";
  state.chatDraft = draft;
  const historyOnly = !state.quotePackets.has(state.selected) && quoteHistoryPackets.get(state.selected);
  if (historyOnly?.bars?.length) state.bars = historyOnly.bars;
  if (historyOnly?.minuteBars?.length) state.minuteBars = historyOnly.minuteBars;
  const count = state.status?.counts ?? {};
  $("#main").innerHTML = heading("智能工作台", "先看证据，再做决策。每一条研究意见，都保留来源与风险边界。", '<button data-action="jobs">研究任务</button><button data-action="analyze">整理研究资料</button><button class="primary" data-action="expert">✧ 请AI专家解读</button>') + activationBanner() + jobBanner() +
    safetyBanner() + `<div class="metrics">${metric("可浏览股票", num(state.marketTotal, 0), `资料时点 ${e(time(state.status?.asOf))}`, "◎")}${metric("研究关注机会", num(count.opportunities, 0), "仅供关注，不是买入推荐", "↗")}${metric("已存研究简报", num(count.analyses, 0), "可核对资料来源和历史依据", "✧")}${metric("行情更新", state.quotePackets.get(state.selected)?.row && !state.quotePackets.get(state.selected)?.stale ? "已更新" : "待更新", "行情以来源时间为准，不执行买卖", "◇")}</div>
    <div class="workbench"><section class="card stock-panel" aria-label="自选与持仓快览">${stockList()}</section><section class="card" id="stock-canvas" aria-label="个股行情与决策">${stockCanvas()}</section><aside id="agent-column" aria-label="专家意见与投资助手">${agentPanel()}</aside></div>${forecastPanel()}`;
  drawChart();
  document.querySelector("#agent-column .analyst-panel .panel-foot")?.insertAdjacentHTML("afterend", `<div class="filters"><button data-action="collaboration-start">多专家协同研究</button><button data-action="collaboration-history">协作历史</button>${state.analysis?.collaboration ? '<button data-action="collaboration-current">查看逐轮简报</button>' : ""}</div>`);
  if ($("#chat-input")) { $("#chat-input").value = draft; if (hadFocus) $("#chat-input").focus({ preventScroll: true }); }
}
async function selectStock(symbol) {
  const draft = $("#chat-input")?.value;
  if (draft !== undefined) state.chatDraft = draft;
  const version = ++state.selectionVersion;
  const preview = state.stocks.find((r) => r.symbol === symbol);
  Object.assign(state, { selected: symbol, stock: preview || { symbol, name: symbol }, bars: [], minuteBars: [], analysis: null, history: [], evidence: [], forecasts: [] });
  if (state.page === "workbench") renderWorkbench();
  if (state.quoteOn) startQuoteStream();
  const current = () => version === state.selectionVersion;
  const redraw = () => { if (current() && state.page === "workbench") { renderWorkbench(); paintQuoteView(); } };
  try {
    await Promise.allSettled([
      api(`/symbols/${symbol}`).then((stock) => { if (!current()) return; state.stock = stock; if (!state.stocks.some((r) => r.symbol === symbol)) state.stocks = [stock, ...state.stocks].slice(0, 100); redraw(); }),
      api(`/symbols/${symbol}/bars`).then((bars) => { if (!current()) return; state.bars = bars.items; redraw(); }),
      api(`/analyses?symbol=${symbol}&pageSize=20`).then(async (analyses) => { if (!current()) return; state.history = analyses.items; const analysis = analyses.items[0] ? await api(`/analyses/${analyses.items[0].analysisId}`) : null; if (current()) { state.analysis = analysis; redraw(); } }),
      api(`/evidence?symbol=${symbol}&pageSize=30`).then((evidence) => { if (current()) { state.evidence = evidence.items; redraw(); } }),
      api(`/forecasts?symbol=${symbol}&pageSize=10`).then((forecasts) => { if (current()) { state.forecasts = forecasts.items; redraw(); } })
    ].map((request) => request.catch((error) => { if (current()) toast(error.message); })));
  } catch (error) { if (version === state.selectionVersion) toast(error.message); }
}
function tableHead(cells) { return `<thead><tr>${cells.map((c) => `<th>${c}</th>`).join("")}</tr></thead>`; }
function predictionFor(stock) {
  const p = state.predictions.get(stock.symbol) || stock.prediction;
  if (p) return p;
  const f = state.forecasts.find(f => f.symbol === stock.symbol);
  if (!f) return { label: "尚未预测", tone: "observe", returnRangePercent: null };
  const expired = !Number.isFinite(Date.parse(f.asOf)) || Date.now() - Date.parse(f.asOf) > 3600000;
  const valid = f.status === "TENTATIVE" && !f.blockers?.length && !expired;
  return { ...f, expired, label: expired ? "预测待更新" : valid ? forecastDirection(f.direction) : forecastStatus(f.status),
    tone: valid ? f.direction === "UP" ? "up" : f.direction === "DOWN" ? "down" : "observe" : "observe",
    reason: f.blockers?.length ? f.blockers.map(businessIssue).join("；") : f.thesis,
    returnRangePercent: valid ? f.returnRangePercent : null };
}
function forecastRange(f) {
  const range = f?.returnRangePercent;
  return `<p class="forecast-return">${range ? `基准涨跌幅 <strong class="${tone(range.base)}">${pct(range.base)}</strong> · 情景区间 ${pct(range.low)} ～ ${pct(range.high)}` : "未给出有效数值区间，不填造涨幅"}</p><p class="small muted">相对参考价 ${num(f?.referencePrice)} 元 · 未来 ${Number.isSafeInteger(f?.horizonBars) ? f.horizonBars : "—"} 根有效日K。模型情景估计，非校准置信区间，不保证收益。</p>`;
}
function predictionBadge(stock) {
  const p = predictionFor(stock);
  return badge(p.label, p.tone) + (p.returnRangePercent ? `<small class="${tone(p.returnRangePercent.base)}"> ${pct(p.returnRangePercent.base)}</small>` : "");
}
let predictionPollRunning = false, predictionPaintPending = false;
async function refreshPredictions() {
  if (predictionPollRunning || !["workbench", "market"].includes(state.page)) return;
  const symbols = [...new Set([state.selected, ...state.stocks.map(r => r.symbol), ...(state.marketRows || []).map(r => r.symbol)])].filter(Boolean).slice(0, 100);
  if (!symbols.length) return;
  predictionPollRunning = true;
  try {
    const data = await api(`/predictions?symbols=${symbols.join(",")}`);
    const changed = data.items.some(p => JSON.stringify(state.predictions.get(p.symbol)) !== JSON.stringify(p));
    for (const p of data.items) state.predictions.set(p.symbol, p);
    if (!changed && !predictionPaintPending) return;
    const symbol = state.selected, selected = state.predictions.get(symbol);
    if (selected?.forecastId && state.forecasts[0]?.forecastId !== selected.forecastId) {
      const records = await api(`/forecasts?symbol=${symbol}&pageSize=10`);
      if (state.selected === symbol) state.forecasts = records.items;
    }
    if (pointerHeld || !$("#overlay").hidden || document.activeElement?.matches("input,textarea,select")) { predictionPaintPending = true; return; }
    predictionPaintPending = false;
    if (state.page === "workbench") renderWorkbench();
    else document.querySelectorAll('[data-prediction-symbol]').forEach(el => { el.innerHTML = predictionBadge({ symbol: el.dataset.predictionSymbol }); });
  } finally { predictionPollRunning = false; }
}
const forecastStatus = (status) => ({ TENTATIVE: "未校准预测假设", OBSERVATION: "仅本地观察", BLOCKED: "资料条件不足", FAILED: "预测未完成", PENDING: "等待人工核对" })[status] || "待核对";
const forecastDirection = (value) => ({ UP: "预测上涨", DOWN: "预测下跌", RANGE: "预测震荡", INSUFFICIENT: "暂不判断" })[value] || "暂不判断";
function forecastPanel() {
  const latest = state.forecasts[0], prediction = predictionFor(state.stock || { symbol: state.selected });
  const paper = state.paper, attempt = paper?.attempts?.[0];
  const custody = paper?.connected ? `<div class="card-body"><h3>AI模拟托管进度</h3><p>每 ${num(paper.settings.intervalMin, 0)} 分钟检查一轮 · ${paper.running ? "本轮处理中" : !paper.settings.enabled ? "托管已暂停" : paper.schedule?.sessionOpen ? "等待下一轮" : "休市等待开盘"} · 最近开始 ${e(time(paper.lastRunAt))}</p><p class="small muted">${paper.settings.refreshMaterials ? "新闻、财报及公告自动补齐，无需手动点击；按更新周期复用缓存。" : "当前仅用已存资料，建议在AI托管设置开启自动资料更新。"}检查间隔不是保证成交频率。${attempt ? `<br>最近进度：${e(attempt.status === "RUNNING" ? attempt.stage : attempt.message || "本轮已结束，请查看模拟执行记录")}` : ""}</p><button data-action="paper-settings">调整AI托管</button><button data-action="paper-pause">紧急暂停</button></div>` : "";
  return `<section class="card section-gap"><div class="card-head"><h2>涨跌幅预测与到期回看</h2><button class="primary" data-action="predict">生成涨跌幅预测</button><button data-action="business">运行投研 / 查看计划</button></div>${custody}${latest ? `<div class="card-body"><div class="actions">${badge(prediction.label, prediction.tone)}${badge(forecastStatus(latest.status), "ai")}${badge("非实盘交易授权", "observe")}</div>${forecastRange(prediction)}<p class="section-gap">${e(prediction.reason || latest.thesis)}</p><p class="small muted">行情依据 ${e(time(latest.asOf))} · 观察后续 ${latest.horizonBars} 根有效日K · 未提供经验证的胜率或目标价</p><div class="actions section-gap">${state.forecasts.slice(0, 5).map((f) => `<button class="small" data-action="forecast-detail" data-id="${e(f.forecastId)}">${e(time(f.generatedAt))} · ${f.evaluation ? "已回看" : "查看依据"}</button>`).join("")}</div>${disclaimer()}</div>` : empty("尚无可追踪的预测记录", "可先采集股票资料，再选择是否使用付费模型生成有来源的方向假设。", "business", "设置本次投研")}</section>`;
}
const businessIssue = (code) => ({ MARKET_STALE_OR_MISSING: "行情缺失或过期", BARS_STALE_OR_INSUFFICIENT: "日K不足或过期", NO_DATED_MATERIALS: "缺少有发布日期的近期材料",
  LIVE_QUOTE_UNAVAILABLE_OR_STALE: "最新行情尚未更新成功，请刷新后重试",
  FORECAST_NOT_CALIBRATED: "预测尚未通过样本外与成本校准", SEVEN_GATE_ADMISSION_REQUIRED: "尚未通过七道交易准入检查", INDEPENDENT_RISK_APPROVAL_REQUIRED: "缺少独立风险审批", BROKER_ACCOUNT_NOT_CONNECTED: "真实券商账户未连接" })[code] || "资料或运行条件待核对";
let serviceDraft;
async function servicesModal() {
  try {
    serviceDraft = await api("/services/settings"); const s = serviceDraft;
    const check = (id, name, value) => `<label class="check-row"><span>${name}</span><input id="${id}" type="checkbox" style="width:auto" ${value ? "checked" : ""}></label>`;
    modal("采集与研究计划", `<p>行情独立更新。新闻与财报按计划采集；开启自动模型分析或搜索可能持续产生费用，服务需保持运行。</p>
      ${check("service-quotes", "允许股票与指数联网更新", s.quoteNetworkEnabled)}${check("service-collection", "允许采集新闻、财报和公告", s.collectionNetworkEnabled)}${check("service-schedule", "启用定时研究", s.enabled)}
      <div class="form-row"><label for="service-symbols">定时关注股票（最多5只，逗号分隔）</label><input id="service-symbols" value="${e(s.symbols.join(","))}" placeholder="600000,000001"></div>
      ${[["market", "行情研究", s.marketIntervalMin, 5, 1440], ["news", "新闻更新", s.newsIntervalMin, 15, 10080], ["financial", "财报公告", s.financialIntervalMin, 60, 43200]].map(([id, name, value, min, max]) => `<div class="form-row"><label for="service-${id}">${name}间隔（分钟）</label><input id="service-${id}" type="number" min="${min}" max="${max}" value="${value}"></div>`).join("")}
      ${check("service-llm", "允许计划自动使用已配置模型（可能计费）", s.autoLlm)}${check("service-search", "允许计划使用联网搜索（可能计费）", s.autoSearch)}<p class="small muted">保存后对后续任务生效，不补跑停机期间的任务。关闭计划不会撤回已经发送的请求。</p>`, '<button data-action="close">取消</button><button class="primary" data-action="services-save">确认保存计划与联网权限</button>', true);
  } catch (error) { toast(error.message); }
}
async function saveServices(button) {
  button.disabled = true;
  try {
    const next = { revision: serviceDraft.revision, quoteNetworkEnabled: $("#service-quotes").checked, collectionNetworkEnabled: $("#service-collection").checked,
      enabled: $("#service-schedule").checked, symbols: $("#service-symbols").value.split(/[,，\s]+/u).filter(Boolean), autoLlm: $("#service-llm").checked,
      autoSearch: $("#service-search").checked, marketIntervalMin: Number($("#service-market").value), newsIntervalMin: Number($("#service-news").value), financialIntervalMin: Number($("#service-financial").value) };
    serviceDraft = await api("/services/settings", next); closeModal();
    if (!next.quoteNetworkEnabled) { state.quoteOn = false; stopQuoteStream(); }
    state.status = await api("/system/status"); paintQuoteView(); toast("计划已保存；只影响后续任务，不执行买卖");
  } catch (error) { toast(error.message); button.disabled = false; }
}
async function businessModal() {
  try {
    const [status, runs, collection] = await Promise.all([api("/business/status"), api("/business/runs?pageSize=8"), api("/collection/status")]);
    modal("定时投研与预测", `<p>采集 → 缓存 → 七位专家 → 可选模型预测 → 到期回看。预测只用于研究，不能直接授权买卖。</p><div class="detail-pair"><span>定时计划</span>${badge(status.enabled ? status.networkEnabled ? "已配置启用" : "等待开启采集权限" : "尚未启用", "observe")}</div><p class="small muted">关注股票 ${e(status.symbols.join("、") || "尚未指定")}；行情每 ${status.intervals.market / 60000} 分钟、新闻每 ${status.intervals.news / 60000} 分钟、财报公告每 ${status.intervals.financials / 60000} 分钟。网页服务需保持运行，不补跑停机期间任务。今日已调度 ${status.todayRuns}${status.unlimited ? "（不设每日总次数上限）" : `/${status.maxDailyRuns}`} 次。</p><p class="small muted">自动模型研判：${status.autoLlm ? "已授权，费用以模型服务商账单为准" : "关闭"}；自动搜索：${status.autoSearch ? "配置已允许" : "关闭"}。可通过“编辑采集计划”调整；保存时请确认自动付费选项。</p>${status.workerError ? '<p class="neutral">定时任务需要人工检查，本次未自动恢复。</p>' : ""}<div class="form-row"><label for="business-symbol">本次研究股票</label><input id="business-symbol" maxlength="6" inputmode="numeric" value="${e(state.selected || status.symbols[0] || "")}" placeholder="六位股票代码"></div><div class="form-row"><label><input id="business-market" type="checkbox" style="width:auto" ${collection.networkEnabled ? "" : "disabled"}> 更新单股行情与日K</label><label><input id="business-materials" type="checkbox" style="width:auto" ${collection.networkEnabled ? "" : "disabled"}> 更新新闻、财报与公告</label><label><input id="business-search" type="checkbox" style="width:auto" ${collection.networkEnabled && collection.search.configured && collection.search.enabled ? "" : "disabled"}> 额外联网搜索（最多一次，可能计费）</label><label><input id="business-llm" type="checkbox" style="width:auto" ${collection.llmEnabled ? "" : "disabled"}> 生成模型方向预测（主模型一次，可选备用一次，可能计费）</label><small>所有选项默认不勾选。未勾选时只读取本地缓存并运行规则专家；资料不足则保留阻断原因，不编造预测。</small></div><h3>最近流程</h3>${runs.items.map((r) => `<div class="check-row"><div><h3>${e(r.symbol)} · ${e(time(r.startedAt))}</h3><p>${r.status === "COMPLETE" ? "流程已完成" : r.status === "RUNNING" ? "运行中 / 中断状态待核对" : "部分步骤未完成"} · 未提交订单</p></div>${r.forecastId ? `<button class="small" data-action="forecast-detail" data-id="${e(r.forecastId)}">查看预测</button>` : ""}</div>`).join("") || empty("暂无流程记录", "首次运行后会保留各阶段实际结果。")}${disclaimer()}`, '<button data-action="close">取消</button><button data-action="services">编辑采集计划</button><button class="primary" data-action="pipeline-submit">确认运行本次投研</button>', true);
  } catch (error) { toast(error.message); }
}
async function submitPipeline() {
  const symbol = $("#business-symbol")?.value.trim();
  if (!/^\d{6}$/u.test(symbol || "")) return toast("请输入六位股票代码");
  const button = $('[data-action="pipeline-submit"]'); button.disabled = true;
  try {
    state.job = await api("/jobs", { kind: "pipeline", symbol, refreshMarket: $("#business-market").checked,
      scopes: $("#business-materials").checked ? ["news", "financials", "disclosures"] : [], useSearch: $("#business-search").checked, useLlm: $("#business-llm").checked });
    state.manualPipelineJob = state.job.jobId; closeModal(); collectionProgress(); pollJob(state.job.jobId);
  } catch (error) { toast(error.message); button.disabled = false; }
}
async function forecastDrawer(id) {
  try {
    const f = await api(`/forecasts/${id}`);
    modal("方向预测 · 依据与回看", `${badge(forecastStatus(f.status), "ai")}${badge(forecastDirection(f.direction), f.direction === "UP" ? "up" : f.direction === "DOWN" ? "down" : "observe")}<h3 class="section-gap">${e(f.symbol)} · 后续 ${f.horizonBars} 根有效日K</h3><p class="small muted">生成 ${e(time(f.generatedAt))}<br>行情依据 ${e(time(f.asOf))} · 参考价 ${num(f.referencePrice)}<br>模型 ${e(f.model || "未调用")}${f.usedFallback ? "（本次使用已配置备用）" : ""} · 未提供经校准胜率、目标价或收益承诺</p>${forecastRange(f)}<div class="drawer-section"><h3>判断依据</h3><p>${e(f.thesis)}</p></div><div class="drawer-section"><h3>风险与失效条件</h3>${f.risks.map((r) => `<p>${e(r)}</p>`).join("")}<p>${e(f.invalidation)}</p>${f.blockers.map((b) => `<p>${e(businessIssue(b))}</p>`).join("")}</div><div class="drawer-section"><h3>来源与核验状态</h3>${f.references.map((r) => `<p>[${r.number}] ${e(r.title)} · ${r.status === "VERIFIED" ? "已存核验记录（仍须检查核验范围）" : "待核验"}<br>发布 ${e(time(r.publishedAt))} · 抓取 ${e(time(r.collectedAt))}<br><a href="${e(r.url)}" target="_blank" rel="noopener noreferrer">查看原始来源 ↗</a></p>`).join("") || '<p>暂无合格资料</p>'}</div><div class="drawer-section"><h3>预测到期回看</h3>${f.evaluation ? `<p>观察时点 ${e(time(f.evaluation.observedAt))}，价格变化 ${pct(f.evaluation.realizedChangePercent)}。${f.evaluation.directionalMatch === null ? "该类型不计算方向命中。" : f.evaluation.directionalMatch ? "本次方向相符。" : "本次方向不符。"}</p><p>仅机械对比；未扣费用、未处理除权，不代表策略收益、样本外验证或盈利保证。</p>` : '<p>尚无足够的后续日K，或本记录不是有效模型假设；不会提前计算命中率。</p>'}</div><div class="drawer-section"><h3>真实资金交易仍需独立准入</h3>${f.execution.blockers.map((b) => `<p>${e(businessIssue(b))}</p>`).join("")}</div>${disclaimer()}`, '<button data-action="close">关闭</button>', true);
  } catch (error) { toast(error.message); }
}
async function renderMarket(version) {
  const [market, sectors, news] = await Promise.all([api(`/market?page=${state.marketPage}&pageSize=20&market=${state.marketType}&focus=${state.focus}&sort=change`), api("/market/sectors"), api("/evidence?pageSize=12&sourceType=intelligence")]);
  if (version !== pageVersion) return;
  state.marketRows = market.items; state.marketNews = news.items;
  $("#main").innerHTML = heading("实时行情与情报", "市场观察与信源核验。可刷新关注行情或开启推送；其余股票保留原资料时点。", '<button data-action="refresh">重新读取页面</button>') +
    `<div class="index-cards" id="index-cards">${indexCards()}</div>
    <section class="card"><div class="card-head"><h2>行业涨跌分布</h2><span class="muted">本地成分股涨跌幅简单平均 · 非资金流向</span></div>${sectors.items.length ? `<div class="heatmap">${sectors.items.map((s) => `<div class="sector-tile ${s.changePercent > 0 ? "positive" : s.changePercent < 0 ? "negative" : ""}">${e(s.name)}<strong>${pct(s.changePercent)}</strong><small>${s.count} 只</small></div>`).join("")}</div>` : empty("暂无行业分类资料", "行业分布接入后在此显示，不以虚构色块表示资金流向。")}</section>
    <section class="card section-gap"><div class="card-head"><h2>全市场行情</h2><span class="muted">${e(time(market.asOf))} · 北京时间</span></div><div class="filters">${[["all", "沪深北A股"], ["SH", "沪市"], ["SZ", "深市"], ["BJ", "北交所"]].map(([key, text]) => `<button data-action="market-type" data-value="${key}" class="${state.marketType === key ? "active" : ""}">${text}</button>`).join("")}<button disabled title="暂无港股数据能力">港股 · 待接入</button><button disabled title="暂无美股数据能力">美股 · 待接入</button><span class="muted">│</span><button data-action="market-focus" class="${state.focus ? "active" : ""}">✧ AI研究关注</button><button disabled title="暂无经核验的强推评级">AI今日强推 · 待验证</button><button disabled>重大利好财报 · 待验证</button></div><div class="table-scroll"><table>${tableHead(["股票名称 / 代码", "最新价", "涨跌幅", "成交额", "市盈率", "AI意见", "操作"])}<tbody>${market.items.map((r) => `<tr><td><button class="table-link" data-action="select-stock" data-symbol="${e(r.symbol)}">${e(r.name)}</button><div class="stock-symbol">${e(r.symbol)}</div></td><td class="${tone(r.changePercent)}">${num(r.lastPrice)}</td><td class="${tone(r.changePercent)}">${pct(r.changePercent)}</td><td>${money(r.turnover)}</td><td>${num(r.pe)}</td><td data-prediction-symbol="${e(r.symbol)}">${predictionBadge(r)}</td><td><button data-action="select-stock" data-symbol="${e(r.symbol)}">查看研究</button></td></tr>`).join("")}</tbody></table>${market.items.length ? "" : empty("当前筛选无资料", "可切回全部市场，或使用顶部搜索定位股票。")}</div><div class="pagination"><span>共 ${market.total} 只 · 第 ${market.page} 页</span><button data-action="market-page" data-value="-1" ${market.page === 1 ? "disabled" : ""}>上一页</button><button data-action="market-page" data-value="1" ${market.page * market.pageSize >= market.total ? "disabled" : ""}>下一页</button></div></section>
    <section class="card section-gap"><div class="card-head"><h2>财报与新闻情报流</h2>${badge("本地信源")}</div>${news.items.length ? news.items.map((n) => `<article class="news-item" tabindex="0" role="button" data-action="evidence" data-id="${e(n.evidenceId)}"><div class="news-meta">${badge(n.sourceType === "FINANCIAL_REPORT" ? "财报资料" : n.sourceType === "NEWS" ? "新闻资料" : "公告 / 证据")}${badge(n.statusLabel, n.status === "VERIFIED" ? "blue" : "observe")}<span>${e(time(n.publishedAt))}</span></div><p>${e(n.title)}</p><div class="news-meta"><span>${e(sourceName(n.sourceId))}</span>${n.symbol ? badge(n.symbol) : ""}<span>查看资料与解读 →</span></div></article>`).join("") : empty("暂无本地情报", "不会为了填充页面而发起网络采集。")}</section>`;
}
async function renderPortfolio(version) {
  const paperUi = await loadPaperUi(), account = await paperUi.load();
  if (version !== pageVersion) return;
  if (account.connected) { $("#main").innerHTML = paperUi.portfolio(account); return; }
  const p = await api("/portfolio"); if (version !== pageVersion) return; state.portfolio = p;
  $("#main").innerHTML = heading("我的持仓与交易", "初始化虚拟资金后可进行模拟买卖与AI自动托管。", '<button class="primary" data-action="mode">初始化模拟账户</button>') + safetyBanner() +
    `<div class="metrics">${metric("总资产（元）", "—", "真实资金账户尚未连接", "¥")}${metric("今日浮动盈亏", "—", "暂无日收益核算与资金流水", "↗")}${metric("当前持仓总市值", "—", "需账户核对与有效行情支持", "▤")}${metric("可用交易资金", "—", "未接入券商资金账户", "◇")}</div><div class="card card-body"><div class="actions"><h3>整体仓位健康度</h3><span class="muted small">暂无资金基数，暂不计算仓位比例</span></div><div class="progress-track section-gap"></div></div>
    <section class="card section-gap"><div class="card-head"><h2>当前持有股票 ${badge("模拟记录")}</h2><div class="actions"></div></div><div class="table-scroll"><table>${tableHead(["股票名称 / 代码", "持仓 / 可卖", "成本 / 现价", "持仓市值", "浮动盈亏", "AI托管", "AI诊断", "操作"])}<tbody>${p.positions.filter((r) => r.quantity > 0).map((r) => `<tr><td>${e(r.name)}<div class="stock-symbol">${e(r.symbol)}</div></td><td>${num(r.quantity, 0)} / —</td><td>${num(r.averageCost)} / ${num(r.lastPrice)}</td><td>${money(Number.isFinite(r.lastPrice) ? r.quantity * r.lastPrice : null)}<div class="small muted">本地估值</div></td><td>—</td><td>仅供观察</td><td>${badge("待独立评估", "observe")}</td><td><div class="table-actions"><button data-action="select-stock" data-symbol="${e(r.symbol)}">查看AI复盘</button></div></td></tr>`).join("")}</tbody></table>${p.positions.some((r) => r.quantity > 0) ? "" : empty("暂无本地持仓", "尚未连接券商账户，也没有本地模拟持仓。不会展示虚构资产或收益。")}</div><div class="panel-foot">成本、可卖数量和盈亏需完整账户流水支持；缺失项不估算。</div></section>
    <section class="card section-gap"><div class="tabs">${["当前挂单", "今日成交", "AI触发记录"].map((name, i) => `<button data-action="order-tab" data-value="${i}" class="${i === 0 ? "active" : ""}">${name}</button>`).join("")}</div><div id="order-content">${ordersContent(0)}</div></section>`;
}
function ordersContent(tab) {
  if (tab === 1) return empty("成交明细服务待接入", "委托累计成交量不等于今日逐笔成交，暂不据此拼造成交流水。");
  if (tab === 2) return empty("暂无已关联的AI执行依据", "决策快照、交易关联与财报截图服务尚未接入，不会拼造专家投票。");
  const orders = state.portfolio.orders.filter((o) => !["FILLED", "REJECTED", "CANCELED", "CANCELLED"].includes(o.state));
  return orders.length ? `<div class="table-scroll"><table>${tableHead(["委托时间", "股票", "方向", "委托数量", "已成交", "状态", "依据"])}<tbody>${orders.map((o) => `<tr><td>${e(time(o.createdAt))}</td><td>${e(o.symbol)}</td><td class="${o.side === "BUY" ? "up" : "down"}">${o.side === "BUY" ? "买入" : "卖出"}</td><td>${num(o.quantity, 0)}</td><td>${num(o.filledQuantity, 0)}</td><td>${o.state === "UNKNOWN" ? "状态待核对" : "模拟委托待处理"}</td><td><button data-action="decision-unavailable">查看决策依据</button></td></tr>`).join("")}</tbody></table></div>` : empty("暂无当前挂单", "这里只展示本地模拟委托，不会向券商提交订单。");
}
async function renderTeam(version) {
  const modelSettingsUi = await loadModelSettingsUi();
  if (version !== pageVersion) return;
  return modelSettingsUi.render({ isCurrent: () => version === pageVersion });
}
async function renderRisk(version) {
  const risk = await api("/risk"); if (version !== pageVersion) return;
  $("#main").innerHTML = heading("策略规则与风控中心", "了解研究的适用范围，关注资料风险，理性判断。") + safetyBanner() +
    `<div class="two-column section-gap"><section class="card card-body"><h2>研究使用提醒</h2><p class="section-gap">行情以来源时间为准，休市或更新失败时可能显示上次报价。新闻与财报应核对原文，未核验材料不作为确定事实。</p><p class="section-gap">历史表现不代表未来收益，预测没有经过验证的胜率或目标价，只在明确开启的模拟托管中执行虚拟买卖，不执行真实交易。</p>${disclaimer()}</section><section class="card card-body"><h2>资料与分析管理</h2><p class="section-gap">查看每次研究的阶段、结果和历史依据；中断的任务不会自动重复付费分析。</p><div class="actions section-gap"><button data-action="jobs">查看研究任务</button><button data-action="services">采集与研究计划</button></div></section></div>
    <section class="card section-gap"><div class="card-head"><h2>需要关注的事项</h2>${badge(`${risk.incidents.length} 项记录`, "observe")}</div>${risk.incidents.length ? risk.incidents.map((i) => `<div class="check-row"><span>研究资料或风险事项待核对</span>${badge(i.state === "CLOSED" ? "已处理" : "待处理", "observe")}</div>`).join("") : empty("暂无已登记风险事项", "仍请核对当前股票的资料时间和分析依据。")}</section>
    <details class="card card-body section-gap"><summary>实验模拟交易风控</summary><p class="section-gap">模拟账户支持仓位、单笔金额、止盈止损和紧急暂停；真实账户仍未接入。</p><div class="actions"><button data-action="paper-settings">模拟托管与风控设置</button><button data-action="paper-alerts">价格条件</button><button data-action="paper-pause">紧急暂停模拟交易</button></div></details>`;
}
async function renderDiagnostics(version) {
  const [risk, audit, status] = await Promise.all([api("/risk"), api("/audit?pageSize=12"), api("/system/status")]); if (version !== pageVersion) return;
  $("#main").innerHTML = heading("策略规则与风控中心", "先守住风险边界，再讨论投资机会。研究评分不能覆盖独立风控。") + safetyBanner() +
    `<section class="card"><div class="card-head"><h2>交易前的七道安全检查</h2>${badge("未获交易授权", "observe")}</div><div class="gates">${risk.gates.map((name, i) => `<div class="gate"><b>${String(i + 1).padStart(2, "0")}</b>${name}<span class="muted">待正式审核</span></div>`).join("")}</div><div class="panel-foot">这里展示检查流程，不伪造本次交易已通过的结论。</div></section>
    <div class="two-column section-gap"><section class="card"><div class="card-head"><h2>本地运行与资料检查</h2><button class="small" data-action="refresh">重新读取</button></div>${status.checks.map((c) => `<div class="check-row"><div><h3>${e(c.name)}</h3><p>${e(c.description)}</p></div>${badge(c.stateLabel, c.state === "PASS" ? "blue" : "observe")}</div>`).join("")}</section>
    <section class="card"><div class="card-head"><h2>真实账户仓位与止盈止损</h2>${badge("真实账户未接入")}</div><div class="card-body">${[["单只股票仓位上限", "账户与资金核对后可配置"], ["单笔交易限额", "需正式授权后可调整"], ["止损线 / 止盈线", "退出模块存在，账户级管理尚未接通"]].map(([name, text]) => `<div class="form-row"><label>${name}</label><input disabled placeholder="${text}"></div>`).join("")}<button disabled class="primary">保存风险规则</button><p class="small muted section-gap">不预填未经批准的仓位、限额或止损数值。</p></div><div class="emergency"><div><h3>自动交易紧急制动</h3><p>此处不操作实盘；模拟盘请使用模拟托管设置与紧急暂停。</p></div><button class="danger-button" data-action="emergency">紧急暂停</button></div></section></div>
    <div class="two-column section-gap"><section class="card"><div class="card-head"><h2>策略与验证</h2><span class="muted">${risk.strategies.length} 项本地记录</span></div>${risk.strategies.length ? risk.strategies.map((s) => `<div class="check-row"><h3>${e(s.name ?? s.strategyId)}</h3>${badge("需独立核对")}</div>`).join("") : empty("暂无已登记策略", "策略验证与准入应先完成，不能由页面一键批准。")}</section><section class="card"><div class="card-head"><h2>风险事件</h2><span class="muted">${risk.incidents.length} 项本地记录</span></div>${risk.incidents.length ? risk.incidents.map((i) => `<div class="check-row"><span>本地风险事件 · ${e(i.riskState)}</span>${badge(i.state === "CLOSED" ? "已关闭" : "待处理", "observe")}</div>`).join("") : empty("暂无本地风险事件记录", "没有记录不等于实盘交易已通过安全审核。")}</section></div>
    <section class="card section-gap"><div class="card-head"><h2>执行日志与审计</h2><span class="muted">最近 ${audit.items.length} 条 · 只读</span></div><div class="table-scroll"><table>${tableHead(["记录时间", "事件", "关联事项", "安全说明"])}<tbody>${audit.items.map((a) => `<tr><td>${e(time(a.timestamp))}</td><td>${eventName(a.eventType)}</td><td>${entityName(a.entityType)}</td><td class="muted">记录可追溯，不代表交易授权</td></tr>`).join("")}</tbody></table></div></section>`;
}
function eventName(value) { return ({ LOCAL_WORKFLOW_COMPLETED: "本地研究已结束", WEB_LOCAL_ANALYSIS: "网页发起本地分析", OPPORTUNITY_CREATED: "发现研究候选", RESEARCH_CYCLE_COMPLETED: "研究周期已结束" })[value] ?? "本地运行记录"; }
function entityName(value) { return ({ RESEARCH_CYCLE: "研究周期", OPPORTUNITY: "研究机会", ANALYSIS: "专家分析", ORDER: "模拟委托" })[value] ?? "研究与风险事项"; }
async function navigate() {
  const page = location.hash.slice(1).split("?")[0];
  state.page = nav.some((n) => n[0] === page) ? page : "workbench";
  const version = ++pageVersion; activateNav(); $("#search-results").hidden = true;
  try {
    if (state.page === "workbench") renderWorkbench();
    else {
      $("#main").innerHTML = '<div class="loading-screen" role="status"><span class="spinner"></span><h1>正在整理本地资料</h1><p>读取已有记录，不发起外部采集或付费分析。</p></div>';
      if (state.page === "market") await renderMarket(version);
      if (state.page === "portfolio") await renderPortfolio(version);
      if (state.page === "team") await renderTeam(version);
      if (state.page === "risk") await renderRisk(version);
    }
    if (version === pageVersion) paintQuoteView();
  } catch (error) { if (version === pageVersion) $("#main").innerHTML = empty("资料暂时无法读取", error.message, "refresh", "重新读取"); }
}
function closeModal() { $("#overlay").hidden = true; $("#overlay").innerHTML = ""; document.body.style.overflow = ""; priorFocus?.focus?.(); }
function modal(title, content, footer = "", drawer = false) {
  priorFocus = document.activeElement; const overlay = $("#overlay"); overlay.className = `overlay ${drawer ? "drawer-overlay" : ""}`;
  overlay.innerHTML = `<section class="modal ${drawer ? "drawer" : ""}" role="dialog" aria-modal="true" aria-labelledby="dialog-title"><div class="modal-head"><h2 id="dialog-title">${title}</h2><button class="icon-button" data-action="close" aria-label="关闭弹窗">×</button></div><div class="modal-body">${content}</div><div class="modal-foot">${footer || '<button data-action="close">我知道了</button>'}</div></section>`;
  overlay.hidden = false; document.body.style.overflow = "hidden"; overlay.querySelector("button,input,select,textarea,a")?.focus();
}
async function evidenceDrawer(id) {
  try {
    const record = await api(`/evidence/${encodeURIComponent(id)}`);
    modal("情报原文与AI深度解读", `<div class="news-meta">${badge(record.statusLabel, "observe")}${badge(record.symbol ?? "市场资料")}<span>${e(time(record.publishedAt))}</span></div><h2 class="section-gap">${e(record.title)}</h2><div class="drawer-section"><h3>1. 发生了什么</h3><p>${e(record.content || "本地仅存资料索引，暂无正文摘要。")}</p></div><div class="drawer-section"><h3>2. 对公司赚钱有什么影响</h3><p>可在“财报与新闻库”对已采集资料显式请求三段式AI解读。当前证据尚未关联已存解读，不补造结论；仍需原文、财务数值核验与经营背景。</p></div><div class="drawer-section"><h3>3. 短期股价可能怎么走</h3><p>暂无经校准的短期价格预测，不据单条消息给出收益承诺或买卖指令。</p></div><div class="drawer-section"><h3>原始信源</h3><p>${e(sourceName(record.sourceId))}</p>${record.url ? `<a href="${e(record.url)}" target="_blank" rel="noopener noreferrer">查看原始来源 ↗</a><p class="small muted">仅点击后打开外部原文，工作台不会自动抓取。</p>` : '<p class="small muted">本地记录没有可用原文链接。</p>'}</div>${disclaimer()}`, '<button data-action="close">关闭</button><button data-action="collection">前往财报与新闻库</button>', true);
  } catch (error) { toast(error.message); }
}
const scopeName = (scope) => ({ news: "新闻", financials: "财报", disclosures: "公告", search: "搜索线索" })[scope] || "资料";
async function collectionModal(symbol = state.selected) {
  try {
    const query = symbol ? `&symbol=${symbol}` : "";
    const [status, documents, interpretations] = await Promise.all([api("/collection/status"), api(`/collection/documents?pageSize=30${query}`), api(`/interpretations?pageSize=10${query}`)]);
    state.collectionStatus = status;
    const latest = interpretations.items.find((r) => r.status === "COMPLETE");
    modal("财报与新闻 · 本地资料库", `<p>默认只读已保存资料。刷新仅采集一只股票；搜索与AI解读均需另行确认，不会自动轮询外部来源。</p><div class="form-row"><label for="collection-symbol">股票代码</label><input id="collection-symbol" inputmode="numeric" maxlength="6" value="${e(symbol || "")}" placeholder="六位A股代码"></div><div class="actions"><button data-action="collection-load">读取该股缓存</button><button class="primary" data-action="collection-refresh-dialog">刷新财报与新闻</button><button data-action="collection-interpret-dialog" ${symbol ? "" : "disabled"}>AI解读已有资料</button></div><p class="small muted section-gap">${status.networkEnabled ? "联网采集已启用，尚未验证上游可用性" : "联网采集尚未启用，请在本机配置中开启采集权限"} · ${status.search.configured ? "搜索服务已配置，未进行付费验证" : "搜索服务尚未配置"} · 今日搜索 ${status.search.calls}${status.search.unlimited ? "（不设每日总次数上限）" : `/${status.search.maxDailyCalls}`} 次</p>${documents.sources.map((s) => `<div class="check-row"><div><h3>${e(sourceName(s.sourceId))} · ${e(scopeName(s.scope))}</h3><p>最近尝试 ${e(time(s.lastAttemptAt))}<br>最近成功 ${e(time(s.lastSuccessAt))}<br>最近取得非空资料 ${e(time(s.lastNonemptyAt))}</p></div>${badge(s.status === "FAILED" ? "更新失败·保留旧资料" : s.status === "EMPTY" ? "本次未找到资料" : "已保存", "observe")}</div>`).join("")}<h3 class="section-gap">已存情报 · 最近 ${documents.items.length} 条</h3>${documents.items.length ? documents.items.map((d) => `<div class="check-row"><div><h3>${e(d.title)}</h3><p>${e(scopeName(d.scope))} · ${e(sourceName(d.sourceId))} · ${d.stale ? "缓存待更新" : "近期采集，仍待核验"}<br>发布 ${e(time(d.publishedAt))}<br>抓取 ${e(time(d.collectedAt))}</p></div><button class="small" data-action="collection-document" data-id="${e(d.documentId)}">查看资料</button></div>`).join("") : empty("尚无采集缓存", "可选择股票后手动刷新，不会自动调用模型。")}${latest ? `<h3 class="section-gap">最近保存的AI解读</h3><p class="small muted">${e(time(latest.generatedAt))} · ${e(latest.model)} · 对应当时的资料版本，可能已过时</p>${interpretationSections(latest)}` : ""}${disclaimer()}`, '<button data-action="close">关闭</button>', true);
  } catch (error) { toast(error.message); }
}
function interpretationSections(record) {
  return [["whatHappened", "1. 发生了什么"], ["businessImpact", "2. 对公司赚钱有什么影响"], ["priceUncertainty", "3. 短期股价的不确定性"]].map(([key, title]) => `<div class="drawer-section"><h3>${title}</h3><p>${e(record.sections?.[key] || "暂无解读")}</p></div>`).join("") + `<h3>引用资料 · 未经独立核验</h3>${record.references.map((r) => `<p class="small">[${r.number}] ${e(r.title)} · ${e(scopeName(r.scope))} · 发布 ${e(time(r.publishedAt))}${r.url ? ` <a href="${e(r.url)}" target="_blank" rel="noopener noreferrer">查看来源 ↗</a>` : ""}</p>`).join("")}`;
}
async function collectionDocument(id) {
  try {
    const d = await api(`/collection/documents/${id}`);
    state.collectionTarget = { symbol: d.symbol, documentId: id };
    const content = /^[\s]*[\[{]/u.test(d.content) ? "该来源为结构化资料，请查看原始来源或显式请求辅助解读。" : d.content;
    modal("情报资料与解读", `${badge(d.scope === "search" ? "搜索摘要·非核验证据" : "待核验", "observe")}<h2 class="section-gap">${e(d.title)}</h2><p class="small muted">发布 ${e(time(d.publishedAt))} · 抓取 ${e(time(d.collectedAt))} · ${d.stale ? "缓存待更新" : "以来源原文为准"}</p><div class="drawer-section"><p>${e(content)}</p></div><p>本页内容是采集资料，不等于AI结论或已核验事实；公告列表可能仅含标题，未自动下载全文。</p><a href="${e(d.url)}" target="_blank" rel="noopener noreferrer">查看原始来源 ↗</a>${disclaimer()}`, '<button data-action="close">关闭</button><button class="primary" data-action="collection-document-interpret">请求三段式AI解读</button>', true);
  } catch (error) { toast(error.message); }
}
function collectionConfirm(kind, documentTarget = null) {
  const symbol = documentTarget?.symbol || $("#collection-symbol")?.value.trim() || state.selected;
  if (!/^\d{6}$/u.test(symbol || "")) { toast("请输入六位股票代码"); return; }
  const status = state.collectionStatus;
  state.collectionTarget = { symbol, ...(documentTarget?.documentId ? { documentId: documentTarget.documentId } : {}) };
  const refresh = kind === "refresh";
  modal(refresh ? "确认联网刷新资料" : "确认使用付费AI解读", `<p>股票 ${e(symbol)}。${refresh ? "程序优先采集，最多读取每个来源一页；不调用大模型。失败时保留已有缓存。" : "只使用您已配置的模型，一次主模型请求；仅已配置备用时可故障切换一次并另计费；相同资料优先复用已存解读。搜索材料仅作为不可信参考，不授予模型执行权限。"}</p>${refresh ? '<div class="form-row"><label><input type="checkbox" name="collection-scope" value="financials" checked style="width:auto"> 财报</label><label><input type="checkbox" name="collection-scope" value="disclosures" checked style="width:auto"> 公告（近90天，非完整历史）</label><label><input type="checkbox" name="collection-scope" value="news" checked style="width:auto"> 新闻</label></div>' : '<p>未核验的摘要不会自动升级为交易证据。AI结果不构成买卖指令。</p>'}<div class="form-row"><label><input id="collection-search" type="checkbox" style="width:auto" ${status?.networkEnabled && status?.search.enabled && status?.search.configured ? "" : "disabled"}> 额外使用联网搜索（最多一次Tavily请求，可能计费）</label><small>默认不选；近期搜索缓存可复用。搜索仅获取摘要，不自动抓取结果链接。</small></div>${!status?.networkEnabled && refresh ? '<p class="neutral">联网采集开关尚未开启，请先调整本机配置。</p>' : ""}${!status?.llmEnabled && !refresh ? '<p class="neutral">付费AI开关尚未开启，请先调整本机配置。</p>' : ""}${disclaimer()}`, `<button data-action="close">取消</button><button class="primary" data-action="collection-submit" data-value="${kind}" ${refresh ? status?.networkEnabled ? "" : "disabled" : status?.llmEnabled ? "" : "disabled"}>${refresh ? "确认刷新并保存" : "确认解读，一次主模型请求；仅已配置备用时可故障切换一次并另计费"}</button>`);
}
async function submitCollection(kind) {
  const button = $('[data-action="collection-submit"]'); if (button) button.disabled = true;
  const scopes = [...document.querySelectorAll('[name="collection-scope"]:checked')].map((i) => i.value);
  try {
    state.job = await api("/jobs", { kind, ...state.collectionTarget, ...(kind === "refresh" ? { scopes } : {}), useSearch: Boolean($("#collection-search")?.checked), useLlm: kind === "interpret" });
    closeModal(); collectionProgress(); if (state.page === "workbench") renderWorkbench(); pollJob(state.job.jobId);
  } catch (error) { toast(error.message); if (button) button.disabled = false; }
}
function collectionProgress() {
  modal("资料处理进度", `<div class="job-banner" role="status"><span class="spinner"></span><span id="collection-stage">${e(state.job?.stage || "等待读取资料")}</span></div><p>步骤反映实际执行状态，不代表已取得完整资料或通过核验。可以关闭此窗口，任务会继续；不会自动追加模型调用。</p>`, '<button data-action="close">关闭进度窗口</button>');
}
async function tradeModal(side, symbol) {
  let stock = state.stock;
  if (symbol && stock?.symbol !== symbol) { try { stock = await api(`/symbols/${symbol}`); } catch { stock = { symbol, name: symbol, lastPrice: null }; } }
  const buy = side === "buy";
  modal("交易前安全确认", `<div class="banner"><span class="banner-icon">◇</span><div><strong>真实交易尚未开通</strong><p>当前无已授权买卖指令，此面板仅预留确认流程。</p></div></div><div class="detail-pair"><span>股票</span><strong>${e(stock?.name ?? "尚未选择")} ${e(stock?.symbol ?? "")}</strong></div><div class="detail-pair"><span>方向</span><strong class="${buy ? "up" : "down"}">${buy ? "买入" : "卖出"}</strong></div><div class="detail-pair"><span>数量</span><span>尚无已授权数量</span></div><div class="detail-pair"><span>预估金额</span><span>暂无可执行报价，暂不估算</span></div><div class="detail-pair"><span>当前风控检查</span>${badge("未通过正式准入", "observe")}</div><div class="form-row section-gap"><label>修改数量（股）</label><input type="number" disabled placeholder="交易能力开通并获授权后可填写"></div>${disclaimer()}`, '<button data-action="close">返回观察</button><button class="primary" disabled>确认并执行</button>');
}
async function startJob(kind) {
  if (kind === "analyze" && !state.selected) { toast("请先选择一只股票"); return; }
  if (kind === "replay" && !state.analysis) { toast("当前股票尚无可回放的分析"); return; }
  try {
    state.job = await api("/jobs", { kind, ...(kind === "analyze" ? { symbol: state.selected } : {}), ...(kind === "replay" ? { analysisId: state.analysis.analysisId } : {}), useLlm: false, dataMode: "local" });
    toast("已提交本地任务，不调用外部数据接口或付费模型"); closeModal(); if (state.page === "workbench") renderWorkbench();
    pollJob(state.job.jobId);
  } catch (error) { toast(error.message); }
}
async function pollJob(id) {
  clearTimeout(pollTimer);
  try {
    state.job = await api(`/jobs/${id}`);
    if ($("#collection-stage")) $("#collection-stage").textContent = state.job.stage;
    $("#ai-state").innerHTML = `<span class="dot purple"></span>${["QUEUED", "RUNNING"].includes(state.job.status) ? "正在整理研究" : "智囊团待命"}`;
    if (["QUEUED", "RUNNING"].includes(state.job.status)) { if (state.page === "workbench") renderWorkbench(); pollTimer = setTimeout(() => pollJob(id), 1500); }
    else {
      toast(state.job.stage); state.status = await api("/system/status");
      if (state.selected) await selectStock(state.selected);
      if (state.page !== "workbench") await navigate();
      if (state.job.kind === "chat") await (await loadPaperUi()).handle("paper-chat-history", { symbol: state.job.symbol });
      if (state.job.kind === "collaborate" && state.job.result?.sessionId) await (await loadCollaborationUi()).showSession(state.job.result.sessionId);
      if (["refresh", "interpret"].includes(state.job.kind)) await collectionModal(state.job.symbol);
      if (state.job.kind === "pipeline" && state.job.jobId === state.manualPipelineJob && state.job.result?.forecastId) await forecastDrawer(state.job.result.forecastId);
    }
  } catch (error) { toast(error.message); }
}
async function jobModal() {
  try {
    const [jobs, cycles] = await Promise.all([api("/jobs"), api("/cycles?pageSize=6")]);
    modal("研究与资料任务", `<p>展示真实执行阶段，不展示未经测量的完成百分比。任务成功不等于交易获批。</p>${jobs.items.length ? jobs.items.map((j) => `<div class="check-row"><div><h3>${({ analyze: "单股本地分析", research: "本地研究周期", replay: "历史回放", refresh: "财报与新闻刷新", interpret: "可选AI解读" })[j.kind] || "研究任务"}</h3><p>${e(j.stage)}</p></div>${badge(["RUNNING", "QUEUED"].includes(j.status) ? "进行中" : j.status === "SUCCEEDED" ? "已结束" : "需关注", "ai")}</div>`).join("") : empty("本次网页会话暂无任务", "可分析当前股票，或运行一次本地研究。") }<h3 class="section-gap">已存研究周期</h3>${cycles.items.map((c) => `<div class="detail-pair"><span>${e(time(c.startedAt))} · ${c.analysisCount} 份分析</span>${badge(c.statusLabel)}</div>`).join("")}`, '<button data-action="close">关闭</button><button data-action="research" class="primary">运行本地研究周期</button>');
  } catch (error) { toast(error.message); }
}
document.addEventListener("click", async (event) => {
  const button = event.target.closest("[data-action]");
  if (!button || button.disabled) return;
  const { action, value, symbol, id } = button.dataset;
  if (action.startsWith("collaboration-")) {
    try { return await (await loadCollaborationUi()).handle(action, { id, button }); }
    catch (error) { toast(error.message); return; }
  }
  if (action === "mode" || action === "emergency" || action.startsWith("paper-")) {
    try { return await (await loadPaperUi()).handle(action === "emergency" ? "paper-pause" : action, { value, symbol, id, button }); }
    catch (error) { toast(error.message); button.disabled = false; return; }
  }
  if (action === "quote-refresh") return refreshQuotes(button);
  if (action === "quote-toggle") {
    state.quoteOn = !state.quoteOn; state.quoteMessage = state.quoteOn ? "正在连接行情推送" : "行情推送已暂停";
    savePref("quotePaused", !state.quoteOn);
    paintQuoteView();
    if (state.quoteOn) await startQuoteStream(); else stopQuoteStream();
    paintQuoteView(); return;
  }
  if (action === "close") return closeModal();
  if (action === "job-cancel") {
    button.disabled = true;
    try { state.job = await api(`/jobs/${state.job.jobId}/cancel`, {}); toast(state.job.stage); pollJob(state.job.jobId); }
    catch (error) { toast(error.message); button.disabled = false; } return;
  }
  if (action === "services") return servicesModal();
  if (action === "services-save") return saveServices(button);
  if (action === "expert") {
    if (!state.selected) return toast("请先选择股票");
    if (!state.llm?.enabled) { location.hash = "team"; return; }
    const roles = [["synthesis", "综合研究"], ["market", "行情观察"], ["fundamental", "财报分析"], ["disclosure", "公告解读"], ["news", "新闻情报"], ["fact", "事实核对"], ["quant", "量化研究"], ["strategy", "策略评估"]];
    modal("请一位专家深入解读", `<p>使用当前股票的行情和已有资料，向所选专家的主模型请求一次；仅显式配置备用时故障切换一次，两次都可能收费。不会自动请求全部专家，也不执行交易。</p><div class="form-row"><label for="expert-task">选择研究方向</label><select id="expert-task">${roles.map(([key, name]) => `<option value="${key}">${name}</option>`).join("")}</select></div>${disclaimer()}`, '<button data-action="close">取消</button><button class="primary" data-action="expert-submit">确认本次分析</button>'); return;
  }
  if (action === "expert-submit") {
    button.disabled = true;
    try { state.job = await api("/jobs", { kind: "expert", symbol: state.selected, task: $("#expert-task").value, confirm: true }); closeModal(); renderWorkbench(); pollJob(state.job.jobId); }
    catch (error) { toast(error.message); button.disabled = false; } return;
  }
  if (action === "business") return businessModal();
  if (action === "predict") {
    if (!state.selected) return toast("请先选择股票");
    return modal("确认生成涨跌幅预测", `<p>自动更新 ${e(state.selected)} 的行情、日K、新闻、财报与公告，再使用已保存路由的模型生成未来有效日K的方向与涨跌幅情景。</p><p>一次主模型；仅已配置备用时可故障切换一次，可能收费。不发送真实交易，也不会因本次预测直接操作模拟账户。</p>`, '<button data-action="close">取消</button><button class="primary" data-action="predict-submit">确认采集并预测</button>');
  }
  if (action === "predict-submit") {
    button.disabled = true;
    try {
      state.job = await api("/jobs", { kind: "pipeline", symbol: state.selected, refreshMarket: true, scopes: ["news", "financials", "disclosures"], useSearch: false, useLlm: true });
      closeModal(); renderWorkbench(); return pollJob(state.job.jobId);
    } catch (error) { button.disabled = false; return toast(error.message); }
  }
  if (action === "pipeline-submit") return submitPipeline();
  if (action === "forecast-detail") return forecastDrawer(id);
  if (action === "collection") return collectionModal();
  if (action === "collection-load") { const code = $("#collection-symbol")?.value.trim(); if (!/^\d{6}$/u.test(code || "")) return toast("请输入六位股票代码"); return collectionModal(code); }
  if (action === "collection-refresh-dialog") return collectionConfirm("refresh");
  if (action === "collection-interpret-dialog") return collectionConfirm("interpret");
  if (action === "collection-document") return collectionDocument(id);
  if (action === "collection-document-interpret") return collectionConfirm("interpret", state.collectionTarget);
  if (action === "collection-submit") return submitCollection(value);
  if (action === "theme") {
    const theme = document.documentElement.dataset.theme === "dark" ? "light" : "dark"; document.documentElement.dataset.theme = theme; savePref("theme", theme);
    button.setAttribute("aria-label", theme === "dark" ? "切换浅色专业模式" : "切换护眼暗黑模式"); return;
  }
  if (action === "collapse") { document.body.classList.toggle("collapsed"); savePref("collapsed", document.body.classList.contains("collapsed")); return; }
  if (action === "select-stock") { $("#search-results").hidden = true; $("#search").value = ""; if (state.page !== "workbench") location.hash = "workbench"; await selectStock(symbol); return; }
  if (["stock-tab", "stock-all"].includes(action)) { state.tab = action === "stock-all" ? "all" : value; renderWorkbench(); return; }
  if (action === "watch") { if (!state.selected) return; state.watch = state.watch.includes(state.selected) ? state.watch.filter((s) => s !== state.selected) : [...state.watch, state.selected]; savePref("watch", state.watch); renderWorkbench(); if (state.quoteOn) startQuoteStream(); return; }
  if (action === "period" || action === "indicator") { state[action] = value; renderWorkbench(); return; }
  if (action === "market-type") { state.marketType = value; state.marketPage = 1; await navigate(); return; }
  if (action === "market-focus") { state.focus = !state.focus; state.marketPage = 1; await navigate(); return; }
  if (action === "market-page") { state.marketPage += Number(value); await navigate(); return; }
  if (action === "evidence") return evidenceDrawer(id);
  if (action === "trade") return tradeModal(value, symbol);
  if (action === "prompt") { $("#chat-input").value = value; $("#chat-input").focus(); toast("问题已填入草稿，点击提问并确认后使用配置模型回答"); return; }
  if (action === "order-tab") { document.querySelectorAll('[data-action="order-tab"]').forEach((b) => b.classList.toggle("active", b.dataset.value === value)); $("#order-content").innerHTML = ordersContent(Number(value)); return; }
  if (action === "analyze" || action === "replay") return startJob(action);
  if (action === "research") { modal("运行本地研究周期", '<p>读取现有行情与证据，按已有候选上限运行七位专家并核对历史结果。不刷新外部数据，不调用付费模型，不提交订单。</p><p>已有任务或资料条件不足时，会明确停止，不会自动联网补齐。</p>', '<button data-action="close">取消</button><button class="primary" data-action="confirm-research">确认开始本地研究</button>'); return; }
  if (action === "confirm-research") return startJob("research");
  if (action === "jobs") { if (["refresh", "interpret", "pipeline"].includes(state.job?.kind) && ["QUEUED", "RUNNING"].includes(state.job.status)) return collectionProgress(); return jobModal(); }
  if (action === "refresh") {
    try { state.status = await api("/system/status"); if (state.page === "workbench") { const m = await api("/market?pageSize=100"); state.stocks = m.items; state.marketTotal = m.total; if (state.selected) await selectStock(state.selected); else renderWorkbench(); } else await navigate(); toast("已重新读取本地资料，没有联网采集"); } catch (error) { toast(error.message); } return;
  }
  if (action === "preferences") { modal("显示偏好", `<div class="form-row"><label for="color-setting">涨跌颜色习惯</label><select id="color-setting"><option value="cn" ${document.documentElement.dataset.colors === "cn" ? "selected" : ""}>A股习惯 · 红涨绿跌</option><option value="us" ${document.documentElement.dataset.colors === "us" ? "selected" : ""}>美股习惯 · 绿涨红跌</option></select><small>价格、标签、图表与买卖方向全局同步切换。</small></div><p>主题、自选与配色会保存到当前工作台；不同设备需连接同一工作台才能共享。</p>`, '<button data-action="close">关闭</button><button data-action="services">采集与研究计划</button>'); return; }
  if (action === "alerts") return showNotifications();
  if (action === "advanced") { modal("专家高级设置", '<p>可分别选择各位专家的服务商和模型。当前仅支持主动选择后的单次解读，失败不会自动重试或切换其他收费模型。</p><p>技术运行检查仅供维护人员使用。</p>', '<button data-action="close">关闭</button><button data-action="diagnostics">维护人员检查</button>'); return; }
  if (action === "diagnostics") { closeModal(); return renderDiagnostics(pageVersion); }
  if (action === "agent-evidence") {
    const report = state.analysis?.reports.find((r) => r.agentId === id);
    if (!report) return;
    modal(`${e(report.name)} · 引用信源`, `<p>引用并不意味着正文或数值已核验，请以每条证据状态为准。</p>${report.evidenceIds.map((eid) => { const record = state.evidence.find((r) => r.evidenceId === eid); return `<div class="check-row"><span>${e(record?.title ?? "已存研究依据")}</span><button class="small" data-action="evidence" data-id="${e(eid)}">查看</button></div>`; }).join("")}`, "", true); return;
  }
  if (action === "analysis-history") { modal("该股票的历史研究", state.history.map((a) => `<div class="check-row"><div><h3>${e(time(a.generatedAt))}</h3>${badge(a.statusLabel, "observe")}</div><button class="small" data-action="load-analysis" data-id="${e(a.analysisId)}">查看简报</button></div>`).join("")); return; }
  if (action === "load-analysis") { try { const record = await api(`/analyses/${id}`); if (record.symbol === state.selected) { state.analysis = record; closeModal(); renderWorkbench(); } } catch (error) { toast(error.message); } return; }
  if (action === "ignore") { modal("忽略研究信号", '<p>当前没有可执行的交易信号。机会忽略状态与后端持久化服务尚未接入，本次不会改变研究档案或交易状态。</p>'); return; }
  if (action === "decision-unavailable") modal("决策依据待关联", '<p>本地模拟订单尚未关联完整的Agent决策快照与财报截图，暂不能展示触发依据。不会拼接其他时间的分析冒充交易依据。</p>');
});
document.addEventListener("change", (event) => { if (event.target.id === "color-setting") { document.documentElement.dataset.colors = event.target.value; savePref("colors", event.target.value); } });
document.addEventListener("toggle", (event) => { if (event.target.matches(".assistant-reserved")) state.assistantExpanded = event.target.open; }, true);
$("#search").addEventListener("input", () => {
  clearTimeout(searchTimer); const version = ++searchVersion, q = $("#search").value.trim();
  if (!q) { $("#search-results").hidden = true; return; }
  searchTimer = setTimeout(async () => {
    try { const results = await api(`/market?q=${encodeURIComponent(q)}&pageSize=8`); if (version !== searchVersion) return;
      $("#search-results").innerHTML = results.items.length ? results.items.map((s) => `<button data-action="select-stock" data-symbol="${e(s.symbol)}"><span>${e(s.name)} <small class="muted">${e(s.symbol)}</small></span><span class="${tone(s.changePercent)}">${pct(s.changePercent)}</span></button>`).join("") : '<div class="empty-state">暂无匹配股票，可尝试六位代码或名称</div>';
      $("#search-results").hidden = false;
    } catch (error) { if (version === searchVersion) toast(error.message); }
  }, 180);
});
document.addEventListener("click", (event) => { if (!event.target.closest(".global-search")) $("#search-results").hidden = true; if (event.target === $("#overlay")) closeModal(); });
document.addEventListener("keydown", (event) => {
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") { event.preventDefault(); $("#search").focus(); }
  if (event.key === "Escape") { if (!$("#overlay").hidden) closeModal(); $("#search-results").hidden = true; }
  if ((event.key === "Enter" || event.key === " ") && event.target.matches('[role="button"][data-action]')) { event.preventDefault(); event.target.click(); }
  if (event.key === "Enter" && event.target.id === "search") { event.preventDefault(); $("#search-results button")?.click(); }
  if (event.key === "Tab" && !$("#overlay").hidden) {
    const elements = [...$("#overlay").querySelectorAll('button:not(:disabled), a[href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled)')];
    const first = elements[0], last = elements.at(-1);
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
  }
});
window.addEventListener("hashchange", () => { if (!$("#overlay").hidden) closeModal(); navigate(); });
async function init() {
  try {
    const [status, market, llm, portfolio] = await Promise.all([api("/bootstrap"), api("/market?pageSize=100"), api("/llm/status"), api("/portfolio")]);
    Object.assign(state, { status, token: status.sessionToken, stocks: market.items, marketTotal: market.total, llm, portfolio });
    void loadPaperUi().then(async ui => { await ui.load(); if (state.page === "workbench") renderWorkbench(); }).catch(() => {});
    void updateNotifications();
    // Optional product state must never block first render or stock interactions.
    void api("/indices").then((data) => { state.indices = data; paintIndices(); }).catch(() => {});
    const preferenceVersion = preferenceEdits;
    preferenceReadPromise = api("/preferences").then((pref) => {
      state.preferenceRevision = pref.revision;
      if (pref.revision && preferenceVersion === preferenceEdits) { state.watch = pref.watch; document.documentElement.dataset.theme = pref.theme; document.documentElement.dataset.colors = pref.colors;
        if (state.page === "workbench") renderWorkbench(); if (state.quoteOn) startQuoteStream(); }
    }).catch(() => toast("保存的显示偏好暂不可用，本次使用浏览器设置"));
    state.quoteOn = Boolean(status.capabilities?.quoteNetworkEnabled) && !readPref("quotePaused", false);
    $("#footer-time").textContent = `行情时点 ${time(status.asOf)} · 北京时间`;
    const initial = market.items.find((r) => state.watch.includes(r.symbol)) ?? market.items.find((r) => r.focused) ?? market.items[0];
    if (initial) void selectStock(initial.symbol);
    await navigate();
    if (status.activeJob) pollJob(status.activeJob);
  } catch (error) { $("#main").innerHTML = empty("工作台暂时无法打开", error.message, "reload", "重新打开工作台"); }
}
document.addEventListener("click", (event) => { if (event.target.closest('[data-action="reload"]')) location.reload(); });
init();

setInterval(async () => {
  if (document.hidden || pointerHeld || !$("#overlay").hidden || document.activeElement?.matches("input,textarea,select")) return;
  const signature = p => JSON.stringify([p?.settings.revision, p?.totalAssets, p?.dailyPnl, p?.positions, p?.running, p?.attempts?.[0], p?.decisions?.[0]]);
  try { const previous = signature(state.paper), ui = await loadPaperUi(); const p = await ui.load();
    if (previous !== signature(p) && p.connected) { if (state.page === "portfolio") await navigate(); else if (state.page === "workbench") renderWorkbench(); }
  } catch { /* Manual operations surface errors, existing prices remain readable. */ }
}, 10000);

// Only polls local state. Scheduled collection remains exclusively on the server.
setInterval(async () => {
  if (document.hidden || !$("#overlay").hidden || document.activeElement?.matches("input,textarea,select")) return;
  try {
    const status = await api("/system/status");
    if (status.activeJob) {
      if (state.job?.jobId !== status.activeJob || !["QUEUED", "RUNNING"].includes(state.job.status)) pollJob(status.activeJob);
      return;
    }
    const runs = await api("/business/runs?pageSize=1"), latest = runs.items[0];
    if (!latest?.completedAt || state.lastBusinessRun === latest.runId) return;
    state.lastBusinessRun = latest.runId; state.status = status;
    const market = await api("/market?pageSize=100"); state.stocks = market.items; state.marketTotal = market.total;
    if (state.selected) await selectStock(state.selected);
    if (state.page !== "workbench") await navigate();
  } catch { /* Keep existing readable cache; user actions surface connection errors. */ }
}, 30000);

// Read-only projection polling displays autonomous results; it never requests a model.
setInterval(() => {
  if (!document.hidden && !pointerHeld && $("#overlay").hidden && !document.activeElement?.matches("input,textarea,select")) void refreshPredictions().catch(() => {});
}, 10000);
