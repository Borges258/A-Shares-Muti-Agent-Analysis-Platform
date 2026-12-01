function createPaperTradingUi({ api, modal, closeModal, toast, e, badge, money, num, pct, time, heading, state, navigate, renderWorkbench, pollJob }) {
  let pendingSettings, pendingOrder;
  const statusName = v => ({ OPEN: "等待模拟撮合", FILLED: "模拟已成交", CANCELLED: "已撤销", EXPIRED: "已失效", REJECTED: "未通过", BLOCKED: "已阻断", HOLD: "观望", FAILED: "未完成", INTERRUPTED: "上次中断", PENDING: "处理中" })[v] || "待核对";
  const load = async () => { const p = await api("/paper/account"); state.paper = p; if (p.connected) state.portfolio = p; paintHeader(); return p; };
  function paintHeader() {
    const p = state.paper, button = document.querySelector('[data-action="mode"]'), connection = document.querySelector(".connection");
    if (button) button.innerHTML = `<span class="dot ${p?.settings.enabled ? "purple" : "amber"}"></span>${p?.settings.enabled ? "AI模拟自动交易" : p?.connected ? "模拟账户 · 人工模式" : "模拟观察模式"} <span aria-hidden="true">⌄</span>`;
    if (connection) connection.innerHTML = `<span class="dot ${p?.connected ? "purple" : "gray"}"></span>${p?.connected ? "模拟盘已连接" : "模拟盘未初始化"}`;
    const footer = document.querySelector(".global-footer > span");
    if (footer) footer.textContent = p?.settings.enabled ? "AI模拟自动交易中 · 仅虚拟资金 · 可随时紧急暂停" : "模拟投研 · 行情以来源时间为准 · 真实交易未接入";
  }
  function banner(p) { return `<div class="banner"><span class="banner-icon">◇</span><div><strong>${p.settings.enabled ? "AI模拟自动交易运行中" : "实验模拟账户 · 仅虚拟资金"}</strong><p>${p.settings.enabled ? "按保存的关注股票、模型和风控执行模拟买卖，每只股票每轮至多一次主模型；显式配置备用时可额外切换一次，均可能计费。" : "交易权限已开放，可手动下单或配置AI模拟托管。"}不连接真实券商，模拟成交不代表真实市场可成交。</p>${custodyStatus(p)}</div><button data-action="paper-pause">紧急暂停自动交易</button></div>`; }
  async function mode() {
    const p = await load();
    modal("模拟交易与AI托管", `<p>当前只开放虚拟资金模拟交易。真实A股接口仅预留，不会提交真实订单。</p>${p.connected ? `<p>初始模拟资金 ${money(p.initialCash)} 元，可用 ${money(p.availableCash)} 元。</p><p>AI模拟托管：${p.settings.enabled ? "已启用" : "已暂停"}。重启服务后需重新确认开启。</p>` : '<div class="form-row"><label for="paper-capital">初始模拟资金（元）</label><input id="paper-capital" type="number" min="1000" max="100000000" step="1000" value="100000"></div><p>初始化后保留完整资金与成交记录，不能用此入口覆盖旧账户。</p>'}<p class="neutral">模型调用可能收费；不会执行真实资金交易。</p>`, `<button data-action="close">保持当前模式</button>${p.connected ? '<button data-action="paper-settings">设置AI模拟托管</button><button class="primary" data-action="paper-pause">暂停AI模拟交易</button>' : '<button class="primary" data-action="paper-init">确认初始化模拟资金</button>'}`);
  }
  function custodyStatus(p) {
    const attempt = p.attempts?.[0];
    return `<p class="small">检查频率：每 ${num(p.settings.intervalMin, 0)} 分钟一轮 · ${p.running ? "正在处理本轮" : !p.settings.enabled ? "托管已暂停" : p.schedule?.sessionOpen ? "等待下一次检查" : "非交易时段，等待开盘"}<br>最近开始 ${e(time(p.lastRunAt))}${p.schedule?.nextCheckAt && p.schedule.sessionOpen ? ` · 下次到期 ${e(time(p.schedule.nextCheckAt))}` : ""}<br>资料：${p.settings.refreshMaterials ? "自动采集补齐并复用近期缓存，无需手动点击" : "仅用已存资料；建议开启自动资料更新以补齐全链路"}${p.settings.useSearch ? "；附加联网搜索可能计费" : ""}<br>预测期限：未来 ${num(p.schedule?.forecastHorizonBars || 5, 0)} 根有效日K，不是检查间隔内的涨幅。${p.schedule?.frequencyNote ? `<br>${e(p.schedule.frequencyNote)}` : ""}${attempt ? `<br>最近进度：${e(attempt.status === "RUNNING" ? attempt.stage || "准备研究" : attempt.message || (attempt.status === "COMPLETE" ? "本轮已完成，请查看决策与成交" : "上轮已结束"))}` : ""}</p>`;
  }
  async function settings() {
    const p = await load(); if (!p.connected) return mode(); const s = p.settings;
    const number = (id, label, value, min, max, step = 1) => `<div class="form-row"><label for="paper-${id}">${label}</label><input id="paper-${id}" type="number" value="${e(value)}" min="${min}" max="${max}" step="${step}"></div>`;
    const check = (id, label, value) => `<div class="form-row"><label><input id="paper-${id}" type="checkbox" style="width:auto" ${value ? "checked" : ""}> ${label}</label></div>`;
    modal("AI模拟托管与风控设置", `<p>以下设置只作用于实验模拟账户，不修改真实交易风控规则。AI预测不代表收益承诺。</p>${check("enabled", "开启AI模拟自动买卖（会使用配置模型，可能收费）", s.enabled)}<div class="form-row"><label for="paper-symbols">允许AI买入的股票（最多五只，逗号分隔）</label><input id="paper-symbols" value="${e(s.symbols.join(","))}" placeholder="600000,000001"></div><div class="form-row"><label for="paper-managed">允许AI卖出的托管股票（最多五只）</label><input id="paper-managed" value="${e(s.managed.join(","))}" placeholder="填写允许自动减仓的股票"></div>${number("intervalMin", "AI检查间隔（分钟）", s.intervalMin, 1, 1440)}${number("maxOrderCash", "单笔模拟金额上限（元）", s.maxOrderCash, 100, 10000000)}${number("maxPositionPct", "单股模拟仓位上限（%）", s.maxPositionPct, 1, 100)}${number("maxTotalPct", "总模拟仓位上限（%）", s.maxTotalPct, 1, 100)}${number("stopLossPct", "托管持仓止损幅度（%）", s.stopLossPct, .1, 99, .1)}${number("takeProfitPct", "托管持仓止盈幅度（%）", s.takeProfitPct, .1, 1000, .1)}${check("refreshMaterials", "自动补齐并按周期更新新闻、财报及公告（建议开启，无需手动点击）", s.refreshMaterials)}${check("useSearch", "附加Tavily搜索（可能收费）", s.useSearch)}<details><summary>模拟成交假设与休市设置</summary>${number("commissionBps", "模拟佣金（万分之）", s.commissionBps, 0, 100, .1)}${number("minimumCommission", "最低模拟佣金（元）", s.minimumCommission, 0, 100, .01)}${number("sellTaxBps", "模拟卖出税费（万分之）", s.sellTaxBps, 0, 100, .1)}${number("slippageBps", "模拟滑点（万分之）", s.slippageBps, 0, 100, .1)}<div class="form-row"><label for="paper-closedDates">休市日期（YYYY-MM-DD，逗号分隔）</label><textarea id="paper-closedDates">${e(s.closedDates.join(","))}</textarea></div><p>仅工作日连续交易时段模拟撮合；节假日请补充休市日期。涨跌限制采用保守近似，不等于完整交易所规则。</p></details>`, '<button data-action="close">取消</button><button class="primary" data-action="paper-settings-confirm">检查并确认设置</button>', true);
  }
  async function confirmSettings() {
    const input = { revision: state.paper.settings.revision, confirm: true };
    for (const key of Object.keys(state.paper.settings).filter(k => k !== "revision")) {
      const el = document.getElementById(`paper-${key}`);
      if (!el) continue;
      input[key] = ["symbols", "managed", "closedDates"].includes(key) ? el.value.split(/[,，\s]+/u).filter(Boolean)
        : el.type === "checkbox" ? el.checked : Number(el.value);
    }
    pendingSettings = input;
    modal("确认模拟交易权限", `<p>运行模式：<strong>仅虚拟资金模拟盘</strong></p><p>AI自动买卖：${input.enabled ? "开启；每股每轮一次主模型，已配置备用时最多额外一次，均可能计费" : "暂停"}</p><p>可买股票：${e(input.symbols.join("、") || "无")}；可卖托管：${e(input.managed.join("、") || "无")}</p><p>单笔上限 ${money(input.maxOrderCash)} 元；单股/总仓位上限 ${num(input.maxPositionPct, 0)}% / ${num(input.maxTotalPct, 0)}%。</p><p>每 ${num(input.intervalMin, 0)} 分钟检查一轮，不保证每轮交易。资料采集：${input.refreshMaterials ? "自动补齐，近期缓存复用" : "仅用现有资料，缺资料时不会自动补齐"}；附加搜索：${input.useSearch ? "按周期使用Tavily，可能计费" : "关闭"}。</p><p>缺资料、行情过期、资金不足或T+1限制时不交易。真实资金权限始终关闭。</p>`, '<button data-action="paper-settings">返回修改</button><button class="primary" data-action="paper-settings-save">确认保存模拟权限</button>');
  }
  async function trade(side = "BUY", symbol = state.selected) {
    const p = await load(); if (!p.connected) return mode();
    modal(`${side === "BUY" ? "买入" : "卖出"} · 模拟委托`, `<p>本次仅使用虚拟资金，不发送真实券商订单。</p><div class="form-row"><label for="paper-order-symbol">股票代码</label><input id="paper-order-symbol" maxlength="6" value="${e(symbol || "")}"></div><div class="form-row"><label for="paper-order-side">方向</label><select id="paper-order-side"><option value="BUY" ${side === "BUY" ? "selected" : ""}>模拟买入</option><option value="SELL" ${side === "SELL" ? "selected" : ""}>模拟卖出</option></select></div><div class="form-row"><label for="paper-order-quantity">数量（股）</label><input id="paper-order-quantity" type="number" min="1" step="100" value="100"></div><div class="form-row"><label for="paper-order-type">委托类型</label><select id="paper-order-type"><option value="MARKET">即时模拟成交（含滑点，未满足则失效）</option><option value="LIMIT">当日限价挂单</option></select></div><div class="form-row"><label for="paper-order-price">限价（仅限价挂单使用）</label><input id="paper-order-price" type="number" min="0.01" step="0.01" value="${num(state.quotePackets.get(symbol)?.row?.lastPrice || state.stock?.lastPrice || 10).replace(/,/gu, "")}"></div><p>可用模拟资金 ${money(p.availableCash)} 元；T+1可卖数量以持仓页为准。提交前将请求最新行情并检查仓位与费用。</p>`, '<button data-action="close">取消</button><button class="primary" data-action="paper-order-confirm">检查模拟委托</button>');
  }
  async function confirmOrder() {
    pendingOrder = { symbol: document.getElementById("paper-order-symbol").value.trim(), side: document.getElementById("paper-order-side").value,
      quantity: Number(document.getElementById("paper-order-quantity").value), type: document.getElementById("paper-order-type").value,
      clientOrderId: crypto.randomUUID(), confirm: true };
    if (pendingOrder.type === "LIMIT") pendingOrder.limitPrice = Number(document.getElementById("paper-order-price").value);
    const data = await api("/quotes/refresh", { symbols: [pendingOrder.symbol] }), q = data.items[0];
    const price = pendingOrder.limitPrice || q?.row?.lastPrice;
    modal("二次确认 · 仅模拟资金", `<p>股票 ${e(q?.row?.name || pendingOrder.symbol)}（${e(pendingOrder.symbol)}）</p><p>${pendingOrder.side === "BUY" ? "模拟买入" : "模拟卖出"} ${num(pendingOrder.quantity, 0)} 股；参考金额 ${money(price * pendingOrder.quantity)} 元（另计模拟费用）。</p><p>行情时间 ${e(time(q?.row?.marketTimestamp))}；${q?.stale || q?.quoteError ? "行情未就绪，后端会阻断交易" : "已取得来源报价，最终以提交时风控检查为准"}。</p><p>风控将检查：资金、单笔金额、仓位、可卖数量、行情时效和交易时段。真实订单不会发送。</p>`, '<button data-action="close">取消</button><button class="primary" data-action="paper-order-submit">确认提交模拟委托</button>');
  }
  function portfolio(p) {
    const rows = p.positions;
    const failures = (p.attempts || []).filter(a => ["FAILED", "INTERRUPTED"].includes(a.status)).slice(0, 10);
    return heading("我的持仓与交易", "实验模拟账户：资金、持仓、委托和AI决策均为本地模拟记录。", '<button data-action="paper-refresh">刷新模拟账户</button><button data-action="paper-settings">AI托管设置</button><button class="primary" data-action="paper-trade" data-value="BUY">模拟买入</button>') + banner(p)
      + `<div class="metrics">${[["总模拟资产（元）", p.totalAssets], ["累计模拟盈亏（元）", p.totalPnl], ["模拟持仓市值（元）", p.marketValue], ["可用模拟资金（元）", p.availableCash]].map(([name, v]) => `<div class="card metric"><div class="metric-label">${name}</div><div class="metric-value">${money(v)}</div><p class="metric-note">${p.valuationComplete ? "包含保存的模拟费用；不是实盘收益" : "部分行情过期或缺失，不计算完整资产"}</p></div>`).join("")}</div><p class="small muted">今日模拟盈亏 ${money(p.dailyPnl)} 元 · 冻结资金 ${money(p.frozenCash)} 元 · 模拟仓位 ${p.positionRatio === null ? "—" : num(p.positionRatio * 100) + "%"} · ${e(p.simulation)}</p>
      <section class="card section-gap"><div class="card-head"><h2>模拟持仓</h2><button data-action="paper-pause">紧急暂停全部AI模拟交易</button></div><div class="table-scroll"><table><thead><tr>${["股票", "持仓 / 可卖", "成本 / 现价", "市值", "浮动盈亏", "AI托管", "操作"].map(t => `<th>${t}</th>`).join("")}</tr></thead><tbody>${rows.map(r => `<tr><td>${e(r.name)}<div class="stock-symbol">${e(r.symbol)}</div></td><td>${num(r.quantity, 0)} / ${num(r.sellableQuantity, 0)}</td><td>${num(r.averageCost)} / ${num(r.lastPrice)}${r.stale ? '<div class="small neutral">行情待更新</div>' : ""}</td><td>${money(r.marketValue)}</td><td class="${r.unrealizedPnl > 0 ? "up" : "down"}">${money(r.unrealizedPnl)}</td><td><button data-action="paper-managed" data-symbol="${e(r.symbol)}">${r.managed ? "已托管 · 点击暂停卖出" : "人工管理 · 点击托管"}</button></td><td><div class="table-actions"><button data-action="paper-trade" data-value="BUY" data-symbol="${e(r.symbol)}">加仓</button><button data-action="paper-trade" data-value="SELL" data-symbol="${e(r.symbol)}">减仓 / 清仓</button></div></td></tr>`).join("") || '<tr><td colspan="7">暂无模拟持仓，可手动买入或开启AI模拟托管。</td></tr>'}</tbody></table></div></section>
      <section class="card section-gap"><div class="card-head"><h2>模拟委托与成交</h2></div><div class="table-scroll"><table><thead><tr>${["时间", "股票 / 方向", "数量 / 成交", "价格 / 费用", "状态", "操作与依据"].map(t => `<th>${t}</th>`).join("")}</tr></thead><tbody>${p.orders.slice(0, 100).map(o => `<tr><td>${e(time(o.createdAt))}</td><td>${e(o.symbol)} · ${o.side === "BUY" ? "买入" : "卖出"}<div class="small muted">${o.source === "AI" ? "AI自动模拟" : o.source === "CONDITION" ? "价格条件模拟" : "人工模拟"}</div></td><td>${num(o.quantity, 0)} / ${num(o.filledQuantity, 0)}</td><td>${num(o.averagePrice ?? o.limitPrice)} / ${money(o.fees)}</td><td>${e(statusName(o.state))}${o.matchReason ? `<div class="small muted">${e(o.matchReason)}</div>` : ""}</td><td>${o.state === "OPEN" ? `<button data-action="paper-cancel" data-id="${e(o.orderId)}">撤销挂单</button>` : ""}${o.decisionId ? `<button data-action="paper-decision" data-id="${e(o.decisionId)}">AI决策依据</button>` : "人工确认委托"}</td></tr>`).join("") || '<tr><td colspan="6">暂无模拟委托。</td></tr>'}</tbody></table></div></section>
      <section class="card section-gap"><div class="card-head"><h2>AI模拟执行与复盘</h2><button data-action="paper-run">立即运行一轮</button></div>${p.decisions.slice(0, 30).map(d => `<div class="check-row"><div><h3>${e(d.symbol)} · ${e(statusName(d.status))}</h3><p>${e(d.error || d.reason)}</p><small>${e(time(d.createdAt))}</small></div><button data-action="paper-decision" data-id="${e(d.decisionId)}">查看决策依据</button></div>`).join("") || '<p class="card-body">暂无AI模拟决策。开启托管后，系统在交易时段按配置研判。</p>'}${failures.map(a => `<div class="check-row"><div><h3>${e(a.symbol)} · 本次模拟流程未完成</h3>${a.forecastId ? `<button data-action="forecast-detail" data-id="${e(a.forecastId)}">查看未交易的预测依据</button>` : ""}<p>${e(a.message || "上次流程中断，请核对已保存的委托，不自动重试模型")}</p><small>${e(time(a.completedAt || a.startedAt))} · ${a.llmAttempted === false ? "尚未调用模型" : "参见预测记录"}</small></div></div>`).join("")}${p.workerError ? `<p class="neutral card-body">${e(p.workerError)}</p>` : ""}</section>`;
  }
  async function decision(id) {
    const p = await load(), d = p.decisions.find(d => d.decisionId === id);
    if (!d) return toast("未找到本次AI模拟决策");
    const fills = p.fills.filter(f => f.decisionId === id);
    modal("AI模拟决策依据", `<p>${e(d.symbol)} · ${e(time(d.createdAt))} · ${e(statusName(d.status))}</p><h3>决策与风控</h3><p>${e(d.reason)}</p>${d.error ? `<p class="neutral">${e(d.error)}</p>` : ""}<p>方向 ${d.side === "BUY" ? "模拟买入" : d.side === "SELL" ? "模拟卖出" : "观望"}，数量 ${num(d.quantity, 0)} 股。</p><p>当时行情 ${num(d.quote?.lastPrice)} 元，时点 ${e(time(d.quote?.marketTimestamp))}；单笔限额 ${money(d.settings.maxOrderCash)} 元。</p><h3>使用的资料</h3>${d.references.map(r => `<p>${e(r.title)} · ${e(time(r.publishedAt))}<br>${r.url ? `<a href="${e(r.url)}" target="_blank" rel="noopener noreferrer">查看原始来源 ↗</a>` : ""}</p>`).join("") || '<p>规则止盈止损未请求新模型，或本次无引用资料。</p>'}<h3>模拟执行结果</h3>${fills.map(f => `<p>${num(f.quantity, 0)}股，模拟成交价 ${num(f.price)} 元，费用 ${money(f.fees)} 元；行情时点 ${e(time(f.quoteAt))}。</p>`).join("") || '<p>本次无新增模拟成交；重复预测不会重复下单。</p>'}<p>依据快照与预测记录已保存。这里不计算模型Loss或实验评分，也不生成虚构财报截图。</p>`, `<button data-action="close">关闭</button>${d.forecastId ? `<button data-action="forecast-detail" data-id="${e(d.forecastId)}">查看原始预测</button>` : ""}`, true);
  }
  async function chatHistory(symbol = state.selected) {
    if (!symbol) return toast("请先选择股票");
    const data = await api(`/chat/history?symbol=${encodeURIComponent(symbol)}`);
    modal("投资助手 · 已保存问答", data.items.map(i => `<div class="drawer-section"><h3>${e(i.question)}</h3><p>${e(i.answer || "上次回答未完成，请核对研究任务；不会自动重复收费请求")}</p><small>${e(time(i.createdAt))} · ${e(i.model || "未完成")}${i.usedFallback ? "（已配置备用）" : ""}</small>${i.references.map(r => `<p class="small">[${r.number}] ${e(r.title)} · ${e(time(r.publishedAt))}</p>`).join("")}</div>`).join("") || '<p>暂无问答记录。工作台输入问题并确认后，会请求一次主模型；仅已设置备用时可故障切换一次并另计费。</p>', '<button data-action="close">关闭</button>', true);
  }
  async function alertModal() {
    const data = await api("/price-alerts");
    modal("价格提醒与模拟条件清仓", `<p>条件由程序监测，不调用模型。普通提醒不交易；条件清仓只卖出可卖的模拟持仓，受T+1与行情限制。</p><div class="form-row"><label for="paper-alert-symbol">股票代码</label><input id="paper-alert-symbol" maxlength="6" value="${e(state.selected || "")}"></div><div class="form-row"><label for="paper-alert-direction">触发条件</label><select id="paper-alert-direction"><option value="BELOW">价格低于或等于</option><option value="ABOVE">价格高于或等于</option></select></div><div class="form-row"><label for="paper-alert-price">价格（元）</label><input id="paper-alert-price" type="number" step="0.01" min="0.01"></div><div class="form-row"><label for="paper-alert-action">触发后操作</label><select id="paper-alert-action"><option value="NOTIFY">仅本机提醒，不交易</option><option value="PAPER_SELL_ALL">卖出全部可卖模拟持仓</option></select></div><p>每个条件只触发一次；紧急暂停会停用条件清仓。重启后模拟清仓条件需重新创建确认。</p><h3>已保存条件</h3>${data.items.slice().reverse().map(a => `<div class="check-row"><div><h3>${e(a.symbol)} · ${a.direction === "ABOVE" ? "≥" : "≤"} ${num(a.price)}</h3><p>${a.action === "NOTIFY" ? "仅提醒" : "模拟卖出可卖持仓"} · ${a.status === "ACTIVE" ? "监测中" : a.status === "PAUSED" ? "已暂停，需重新创建" : a.status === "TRIGGERED" ? "已提醒" : statusName(a.status)}</p>${a.message ? `<p>${e(a.message)}</p>` : ""}</div>${a.status === "ACTIVE" ? `<button data-action="paper-alert-cancel" data-id="${e(a.alertId)}">取消条件</button>` : ""}</div>`).join("") || '<p>暂无价格条件。</p>'}`, '<button data-action="close">关闭</button><button class="primary" data-action="paper-alert-confirm">检查并确认条件</button>', true);
  }
  async function handle(action, { value, symbol, id, button }) {
    if (action === "mode") return mode();
    if (action === "paper-settings") return settings();
    if (action === "paper-settings-confirm") return confirmSettings();
    if (action === "paper-trade") return trade(value, symbol);
    if (action === "paper-order-confirm") return confirmOrder();
    if (action === "paper-decision") return decision(id);
    if (action === "paper-chat-history") return chatHistory(symbol);
    if (action === "paper-chat") {
      const question = document.getElementById("chat-input")?.value.trim(); if (!state.selected || !question) return toast("请先选择股票并输入问题");
      state.pendingChat = { symbol: state.selected, question, requestId: crypto.randomUUID(), confirm: true };
      return modal("确认使用投资助手", `<p>${e(question)}</p><p>根据已保存资料请求一次主模型；仅显式设置备用时故障切换一次，两次都可能收费。问题不会直接创建交易或清仓条件。</p>`, '<button data-action="close">取消</button><button class="primary" data-action="paper-chat-submit">确认提问</button>');
    }
    if (action === "paper-chat-submit") { button.disabled = true; const job = await api("/chat/ask", state.pendingChat); state.job = job; closeModal(); renderWorkbench(); return pollJob(job.jobId); }
    if (action === "paper-alerts") return alertModal();
    if (action === "paper-alert-cancel") { await api("/price-alerts/cancel", { alertId: id, confirm: true }); return alertModal(); }
    if (action === "paper-alert-confirm") {
      state.pendingAlert = { symbol: document.getElementById("paper-alert-symbol").value.trim(), direction: document.getElementById("paper-alert-direction").value,
        price: Number(document.getElementById("paper-alert-price").value), action: document.getElementById("paper-alert-action").value, confirm: true };
      return modal("二次确认价格条件", `<p>${e(state.pendingAlert.symbol)} 价格${state.pendingAlert.direction === "ABOVE" ? "高于或等于" : "低于或等于"} ${num(state.pendingAlert.price)} 元时，${state.pendingAlert.action === "NOTIFY" ? "仅发出本机提醒" : "卖出全部可卖模拟持仓，真实账户不受影响"}。</p><p>需保持服务运行；缺少有效行情不触发，执行失败不自动重试。</p>`, '<button data-action="paper-alerts">返回修改</button><button class="primary" data-action="paper-alert-save">确认启用价格条件</button>');
    }
    if (action === "paper-alert-save") { await api("/price-alerts", state.pendingAlert); state.pendingAlert = null; return alertModal(); }
    if (action === "paper-init") { state.paper = await api("/paper/initialize", { initialCash: Number(document.getElementById("paper-capital").value), confirm: true }); closeModal(); await load(); location.hash = "portfolio"; await navigate(); return; }
    if (action === "paper-settings-save") { await api("/paper/settings", pendingSettings); pendingSettings = null; closeModal(); await load(); await navigate(); return toast("模拟托管设置已保存，未开启真实交易"); }
    if (action === "paper-order-submit") { button.disabled = true; const result = await api("/paper/orders", pendingOrder); pendingOrder = null; closeModal(); await load(); await navigate(); return toast(statusName(result.state)); }
    if (action === "paper-pause") { await api("/paper/pause", {}); closeModal(); await load(); await navigate(); return toast("AI模拟交易已暂停，AI挂单已撤销；当前模型请求仍可能计费"); }
    if (action === "paper-cancel") { await api("/paper/cancel", { orderId: id, confirm: true }); await load(); return navigate(); }
    if (action === "paper-managed") {
      const p = await load(), managed = p.settings.managed.includes(symbol) ? p.settings.managed.filter(s => s !== symbol) : [...p.settings.managed, symbol];
      pendingSettings = { ...p.settings, managed, confirm: true };
      return modal("确认修改模拟卖出托管", `<p>${e(symbol)}：${managed.includes(symbol) ? "允许已开启的AI模拟托管卖出此股票，包括止盈止损" : "停止此股票的AI自动卖出"}。仅操作虚拟资金，不更改真实账户。</p>`, '<button data-action="close">取消</button><button class="primary" data-action="paper-settings-save">确认保存模拟权限</button>');
    }
    if (action === "paper-run" || action === "paper-refresh") {
      const queued = await api(action === "paper-run" ? "/paper/run" : "/paper/refresh", { confirm: true }); state.job = queued; closeModal();
      toast("模拟任务已提交，进度与结果会自动更新");
      if (state.page === "workbench") renderWorkbench(); await pollJob(queued.jobId); await load(); return navigate();
    }
  }
  return { load, mode, portfolio, handle, paintHeader };
}
export { createPaperTradingUi };
