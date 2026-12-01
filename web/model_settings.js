// Financial-language configuration UI. Secrets are input-only and never stored in browser preferences.
function createModelSettingsUi({ api, modal, closeModal, toast, e, heading, badge, state }) {
  const $ = (selector) => document.querySelector(selector);
  const diagnosticHint = (reason) => ({
    BUDGET: "已达到本机模型使用额度，本次未能完成测试。",
    LLM_HTTP_400: "提供商不接受当前模型或聊天请求格式，请核对模型名称与接口兼容性。",
    LLM_HTTP_401: "密钥未通过验证，请更新该提供商的密钥。",
    LLM_HTTP_402: "提供商要求补充余额，请检查账户余额与套餐。",
    LLM_HTTP_403: "提供商拒绝访问，请检查模型权限、账户状态或地区限制。",
    LLM_HTTP_404: "未找到接口或模型，请核对完整接口地址和模型名称；部分服务不提供模型目录，可手动添加。",
    LLM_HTTP_405: "接口地址不支持此操作，请核对是否填写了聊天兼容接口。",
    LLM_HTTP_408: "提供商处理请求超时，请稍后手动重试。",
    LLM_HTTP_422: "提供商无法处理所选模型或请求格式，请检查聊天接口兼容性。",
    LLM_HTTP_429: "提供商限制了本次请求，请检查余额或请求频率；不会自动重试。",
    LLM_DNS_FAILED: "无法找到提供商的网络地址，请检查域名和本机网络。",
    LLM_TLS_FAILED: "无法验证提供商的安全证书，请联系服务商或检查本机网络。",
    LLM_ADDRESS_BLOCKED: "该地址不符合安全要求，目前仅支持公开网络的安全聊天接口。",
    LLM_REDIRECT_BLOCKED: "提供商要求跳转，为保护密钥已停止；请填写最终接口地址。",
    LLM_TIMEOUT: "提供商响应超时，本次已停止，不会自动重试。",
    LLM_RESPONSE_LIMIT: "提供商返回内容过大，本次已停止。",
    LLM_INVALID_RESPONSE: "已收到回复，但格式不符合聊天或模型目录规范，请核对接口兼容性。"
  })[reason] || (/^LLM_HTTP_5/u.test(reason || "") ? "提供商服务暂时异常，请稍后手动重试。" : "本次连接未完成，请检查网络、接口地址和服务商状态；不会自动重试。");
  let config, draft, busy = false;
  const date = (value) => value ? new Date(value).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai", hour12: false }) : "尚未测试";
  const cleanProvider = (p) => ({ id: p.id, name: p.name, baseUrl: p.baseUrl, defaultModel: p.defaultModel, models: [...p.models] });
  const payload = () => ({ revision: config.revision, enabled: config.enabled, providers: config.providers.map(cleanProvider), routes: structuredClone(config.routes) });
  const providerOptions = (selected) => config.providers.map((p) => `<option value="${e(p.id)}" ${p.id === selected ? "selected" : ""}>${e(p.name)}</option>`).join("");
  const modelOptions = (id, selected) => `<option value="">请选择模型</option>${(config.providers.find((p) => p.id === id)?.models || []).map((m) => `<option value="${e(m)}" ${m === selected ? "selected" : ""}>${e(m)}</option>`).join("")}`;
  async function refreshStatus() { state.llm = await api("/llm/status"); }
  async function render({ isCurrent = () => state.page === "team", routingDraft = null } = {}) {
    const [status, saved] = await Promise.all([api("/llm/status"), api("/llm/config")]);
    if (!isCurrent()) return;
    state.llm = status; config = saved;
    const stages = [["⌕", "情报搜集员", "程序按计划采集，模型只作可选解读", "news"], ["▤", "财报分析师", "先核对原文和财务数字，再辅助解读", "fundamental"], ["✧", "买卖决策总监", "综合意见仅用于研究，不自动授权订单", "synthesis"], ["◇", "安全风控官", "独立规则保留否决权，不由大模型替代", null]];
    $("#main").innerHTML = heading("组建你的AI炒股专家团队", "为每位专家指派模型，密钥只在本机后端使用。", '<button data-action="advanced">专家高级设置</button>') +
      `<div class="banner activation"><span class="banner-icon">✧</span><div><strong>先配置，再按需调用</strong><p>${status.unlimited ? "模型分析不设每日额度上限，费用以服务商账单为准。" : "模型分析使用已配置的使用额度。"}保存和浏览不会调用模型；只在明确确认后进行分析。</p></div>${badge(config.enabled ? "按需分析已启用" : "按需分析已关闭", "blue")}</div>
      <section class="card"><div class="card-head"><h2>AI投研工作流</h2><span class="muted">独立风控不接受模型授权</span></div><div class="workflow-topology">${stages.map(([char, name, text, task], i) => `<div class="role-step" ${task ? `role="button" tabindex="0" data-model-action="role" data-task="${task}" aria-label="查看${name}配置"` : ""}><div class="step-num">第 ${i + 1} 步</div><div class="role-icon">${char}</div><h3>${name}</h3><p>${text}</p><div class="model-label">${e(task ? config.routes[task]?.model || "尚未指派模型" : "独立风控规则")}</div>${badge(task ? "按需辅助研究" : "不可由模型替代", "ai")}</div>`).join("")}</div></section>
      <div class="two-column section-gap"><section class="card"><div class="card-head"><h2>专家模型分工</h2><span class="muted">逐位设置</span></div><div class="card-body"><p class="small muted">为七位专家和综合研究助手分别选择模型。按需请一位专家解读，不会自动调用全部模型。</p><details class="section-gap"><summary>分析方案 · 保存与一键应用</summary><div class="preset-grid">${[["quick","极速响应模式"],["deep","深度研报模式"],["balanced","省钱均衡模式"]].map(([key,name]) => `<div class="preset"><h3>${name}</h3><p>按你的模型选择保存，不猜测模型速度、价格或能力。</p><button data-model-action="save-preset" data-id="${key}">保存当前分工</button><button data-model-action="apply-preset" data-id="${key}">应用已存方案</button></div>`).join("")}</div></details><div class="route-row route-header"><span>专家角色</span><span>首选提供商</span><span>使用模型</span></div>${config.roles.map((role) => { const r = config.routes[role.task]; return `<div class="route-row"><span>${e(role.name)}</span><select data-model-provider="${role.task}" aria-label="${e(role.name)}提供商">${providerOptions(r.provider)}</select><select data-model-route="${role.task}" aria-label="${e(role.name)}首选大脑">${modelOptions(r.provider, r.model)}</select></div>`; }).join("")}<details class="section-gap"><summary>备用大脑 · 可选且可能额外收费</summary><p>默认不使用备用。仅主模型网络失败、超时、限流或服务异常时，尝试你指定的备用一次。两次请求都可能收费；不会循环重试。</p>${config.roles.map(role => { const r = config.routes[role.task]; return `<div class="route-row"><span>${e(role.name)}</span><select data-model-fallback-provider="${role.task}" aria-label="${e(role.name)}备用提供商"><option value="">不启用备用</option>${providerOptions(r.fallback?.provider).replace(/selected/gu, r.fallback?.provider ? "selected" : "")}</select><select data-model-fallback-route="${role.task}" aria-label="${e(role.name)}备用模型">${modelOptions(r.fallback?.provider, r.fallback?.model)}</select></div>`; }).join("")}</details><div class="form-row section-gap"><label><input id="model-enabled" type="checkbox" style="width:auto" ${config.enabled ? "checked" : ""}> 允许明确选择后的模型辅助分析</label><small>此开关不会开启自动搜索或交易。已另行授权的自动研究计划也会使用保存后的分工。</small></div><div class="actions"><button class="primary" data-model-action="save-routes">保存专家分工</button><button data-model-action="reload">重新读取</button></div><p class="small muted section-gap">仅明确选择备用大脑后才允许一次收费切换；模型输出无效不切换。</p></div></section>
      <section class="card"><div class="card-head"><h2>我的AI大脑库</h2>${badge("已存密钥不回传", "blue")}</div><div class="card-body"><div class="provider-grid">${config.providers.map((p) => { const test = p.diagnostics?.test; return `<article class="provider-card"><div class="provider-logo">${e(p.name.slice(0, 1))}</div><h3>${e(p.name)}</h3><p>${e(p.defaultModel || "尚未选择默认模型")} · ${p.models.length} 个模型</p><p>${test ? test.status === "SUCCESS" ? `最近测试通过 · ${test.latencyMs}毫秒` : "最近测试未通过，请检查配置或额度" : p.configured ? "已配置 · 连接未测试" : "配置待完善"}</p><p class="small muted">${e(date(test?.checkedAt))}</p><div class="actions"><button data-model-action="provider" data-id="${e(p.id)}">查看 / 编辑</button><button data-model-action="confirm-test" data-id="${e(p.id)}" ${p.configured ? "" : "disabled"}>测试连接</button><button data-model-action="confirm-models" data-id="${e(p.id)}" ${p.baseUrl && p.hasApiKey ? "" : "disabled"}>拉取模型列表</button></div></article>`; }).join("")}<button class="provider-card provider-add" data-model-action="provider"><span>＋</span>添加自定义模型提供商<small>保存不自动联网</small></button></div><hr><p class="small muted">配置保存在当前工作台，保存后对后续分析生效。已有密钥加密保存，不会显示在页面上；模型目录不代表余额或连接状态。</p></div></section></div>`;
    $("#main .banner p").insertAdjacentHTML("beforeend", `<br>${config.source === "workspace" ? "当前使用已保存的专家配置，不再采用初始模型设置。" : "当前使用初始模型设置，网页保存后以网页配置为准。"}`);
    for (const p of config.providers) {
      const card = [...document.querySelectorAll("article.provider-card")].find(v => v.querySelector('[data-model-action="provider"]')?.dataset.id === p.id);
      const count = Object.values(config.routes).filter(r => r.provider === p.id).length;
      const test = p.diagnostics?.test;
      card.querySelector(".actions").insertAdjacentHTML("beforebegin", `<p class="small muted" data-provider-usage="${e(p.id)}">${count ? `已用于 ${count} 位专家` : "尚未指派给专家，保存提供商不会自动切换分工"}</p>`);
      card.querySelector(".actions").insertAdjacentHTML("beforeend", `<button data-model-action="confirm-apply-provider" data-id="${e(p.id)}" ${p.configured ? "" : "disabled"}>应用到全部专家</button>`);
      if (test?.status === "FAILED") card.querySelectorAll("p")[1].textContent = diagnosticHint(test.reason);
      if (test?.status === "SUCCESS" && test.outputComplete === false) card.querySelectorAll("p")[1].textContent = "连接已验证；短测试回复未完成，不代表分析能力已验证";
    }
    if (routingDraft) {
      $("#model-enabled").checked = routingDraft.enabled;
      for (const { task } of config.roles) {
        const r = routingDraft.routes[task];
        $(`[data-model-provider="${task}"]`).value = r.provider;
        $(`[data-model-route="${task}"]`).innerHTML = modelOptions(r.provider, r.model);
        $(`[data-model-fallback-provider="${task}"]`).value = r.fallback?.provider || "";
        $(`[data-model-fallback-route="${task}"]`).innerHTML = modelOptions(r.fallback?.provider, r.fallback?.model);
      }
    }
  }
  function routeDraft() {
    if (!$("#model-enabled")) return payload();
    const next = payload(); next.enabled = $("#model-enabled").checked;
    for (const role of config.roles) {
      const provider = $(`[data-model-fallback-provider="${role.task}"]`)?.value;
      next.routes[role.task] = { provider: $(`[data-model-provider="${role.task}"]`).value, model: $(`[data-model-route="${role.task}"]`).value,
        ...(provider ? { fallback: { provider, model: $(`[data-model-fallback-route="${role.task}"]`).value } } : {}) };
    }
    return next;
  }
  async function save(next) { config = await api("/llm/config", next); await refreshStatus(); if (state.page === "team") await render(); closeModal(); toast("配置已保存，后续任务使用新分工；未自动调用模型"); }
  function readEditor() {
    if (!draft) return;
    Object.assign(draft, { name: $("#provider-name").value.trim(), baseUrl: $("#provider-url").value.trim(), apiKey: $("#provider-key").value,
      defaultModel: $("#provider-default").value, models: [...document.querySelectorAll('[name="provider-model"]:checked')].map((v) => v.value), clearApiKey: $("#provider-clear-key").checked });
  }
  function editor() {
    const existing = config.providers.find((p) => p.id === draft.id);
    modal(existing ? "查看 / 编辑模型提供商" : "添加自定义模型提供商", `<p>保存不会联网。留空保留原密钥；更换地址必须重填密钥。仅支持公开HTTPS、兼容聊天接口的服务。</p><div class="form-row"><label for="provider-name">提供商名称</label><input id="provider-name" maxlength="80" value="${e(draft.name)}" placeholder="例如：我的研究模型"></div><div class="form-row"><label for="provider-url">接口地址（Base URL）</label><input id="provider-url" type="url" maxlength="2048" value="${e(draft.baseUrl)}" placeholder="https://你的服务地址/v1"></div><div class="form-row"><label for="provider-key">API密钥</label><div class="actions"><input id="provider-key" type="password" autocomplete="new-password" maxlength="4096" value="${e(draft.apiKey || "")}" placeholder="${existing?.hasApiKey ? "已保存密钥，留空不修改" : "输入服务商提供的密钥"}"><button data-model-action="show-key" aria-label="显示本次输入的密钥">◉</button></div><small>只显示本次新输入的内容，无法取回旧密钥。</small><label><input id="provider-clear-key" type="checkbox" style="width:auto" ${draft.clearApiKey ? "checked" : ""}> 清除已存密钥（将影响相关分析）</label></div><div class="form-row"><label for="provider-custom">添加自定义模型</label><div class="actions"><input id="provider-custom" maxlength="160" placeholder="输入完整模型名称"><button data-model-action="add-model">加入模型库</button></div></div><div class="form-row"><label>可用模型（最多50个）</label><div class="model-catalog">${draft.models.map((m) => `<label><input name="provider-model" type="checkbox" style="width:auto" value="${e(m)}" checked> ${e(m)}</label>`).join("") || '<p class="small muted">先填写地址和密钥并保存，即可拉取供应商目录；也可直接添加自定义模型。</p>'}</div></div><div class="form-row"><label for="provider-default">默认模型（用于连接测试）</label><select id="provider-default"><option value="">请选择默认模型</option>${draft.models.map((m) => `<option value="${e(m)}" ${m === draft.defaultModel ? "selected" : ""}>${e(m)}</option>`).join("")}</select></div><p class="small muted">取消勾选被专家使用的模型前，须先调整该专家分工。当前弹窗未保存的修改会在关闭后丢弃。</p>`, '<button data-action="close">取消</button><button class="primary" data-model-action="save-provider">仅保存配置</button><button data-model-action="save-test">保存并测试连通性</button>', true);
    $("#provider-url").insertAdjacentHTML("afterend", '<small>请填写完整接口前缀，例如服务商要求的 /v1。系统不会猜测或补加版本路径，也支持粘贴完整聊天接口地址。</small>');
  }
  function provider(id) {
    const p = config.providers.find((v) => v.id === id);
    draft = p ? { ...cleanProvider(p), apiKey: "" } : { id: `provider_${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`, name: "", baseUrl: "", apiKey: "", defaultModel: "", models: [] };
    editor();
  }
  function confirmRemote(id, kind) {
    const p = config.providers.find((v) => v.id === id);
    if (!config.revision) {
      modal("请先保存模型配置", '<p>当前配置来自.env。先将其保存到统一配置文件，已有密钥将加密留存，.env不会改写。保存本身不联网，之后仍须确认本次诊断。</p>', `<button data-action="close">取消</button><button class="primary" data-model-action="save-before-remote" data-id="${e(id)}" data-kind="${kind}">保存后继续确认</button>`);
      return;
    }
    modal(kind === "test" ? "确认测试模型连接" : "确认拉取模型列表", `<p>提供商：${e(p.name)}</p><p>${kind === "test" ? `将使用默认模型 ${e(p.defaultModel)} 发起一次短消息请求，可能收费。即使辅助分析关闭，本次确认仍允许这一次测试。` : "将向已保存的提供商请求一次模型目录，不生成内容；费用以服务商规则为准。"}</p><p class="small muted">失败不自动重试，同项操作请间隔30秒。测试成功不代表所有模型可用。</p>`, `<button data-action="close">取消</button><button class="primary" data-model-action="remote" data-id="${e(id)}" data-kind="${kind}">确认本次联网操作</button>`);
  }
  async function remote(id, kind) {
    const routingDraft = routeDraft();
    modal(kind === "test" ? "正在测试模型连接" : "正在读取模型目录", '<div role="status"><span class="spinner"></span><p>仅请求一次，请稍候；不会自动重试或切换服务。</p></div>', '<button data-action="close">关闭进度（不会重发请求）</button>');
    const result = await api(`/llm/providers/${id}/${kind}`, { revision: config.revision, confirm: true }, { timeoutMs: 30000 });
    config = await api("/llm/config"); await refreshStatus();
    if (result.status !== "SUCCESS") { if (state.page === "team") await render({ routingDraft }); modal("本次连接诊断未完成", `<p>${e(diagnosticHint(result.reason))}</p>`); return; }
    if (kind === "models") {
      const p = config.providers.find((v) => v.id === id);
      draft = { ...cleanProvider(p), apiKey: "" };
      modal("选择加入大脑库的模型", `<p>请选择需要保存的模型，最多50个。未勾选不会加入配置；已有模型仍保留。</p>${result.truncated ? '<p class="small muted">目录已按展示上限裁剪，可用自定义模型补充。</p>' : ""}<div class="model-catalog">${result.models.map((m) => `<label><input name="remote-model" type="checkbox" style="width:auto" value="${e(m)}" ${p.models.includes(m) ? "checked" : ""}> ${e(m)}</label>`).join("") || '<p>该服务本次未返回可展示模型，可以手动填写模型名称。</p>'}</div>`, '<button data-action="close">取消</button><button class="primary" data-model-action="import-models">加入编辑草稿</button>', true);
    } else { closeModal(); if (state.page === "team") await render({ routingDraft }); toast(result.outputComplete === false ? "已验证连接；短测试回复未完成，未验证完整分析能力" : "本次默认模型连接测试通过，不代表其他模型或余额状态"); }
  }
  document.addEventListener("change", (event) => {
    const fallbackTask = event.target.dataset.modelFallbackProvider;
    if (fallbackTask) $(`[data-model-fallback-route="${fallbackTask}"]`).innerHTML = modelOptions(event.target.value, config.providers.find(p => p.id === event.target.value)?.defaultModel);
    const task = event.target.dataset.modelProvider;
    if (task) $(`[data-model-route="${task}"]`).innerHTML = modelOptions(event.target.value, config.providers.find((p) => p.id === event.target.value)?.defaultModel);
  });
  document.addEventListener("keydown", (event) => { if (event.key === "Escape") draft = null; if ((event.key === "Enter" || event.key === " ") && event.target.matches('[role="button"][data-model-action]')) { event.preventDefault(); event.target.click(); } });
  document.addEventListener("click", (event) => { if (event.target.closest('[data-action="close"]') || event.target === $("#overlay")) draft = null; });
  document.addEventListener("click", async (event) => {
    const button = event.target.closest("[data-model-action]"); if (!button || busy) return;
    const action = button.dataset.modelAction, id = button.dataset.id;
    try {
      if (action === "provider") return provider(id);
      if (action === "confirm-apply-provider") {
        const p = config.providers.find(v => v.id === id);
        modal("确认更新全部专家分工", `<p>将七位专家和综合研究助手的首选大脑改为 ${e(p.name)} / ${e(p.defaultModel)}。</p><p>保存后仅对后续任务生效，不调用模型，不开启分析或自动交易。与首选完全相同的备用会清除，其他备用保留。</p>`, `<button data-action="close">取消</button><button class="primary" data-model-action="apply-provider" data-id="${e(id)}">确认应用分工</button>`);
        return;
      }
      if (action === "role") { const task = button.dataset.task; $(`[data-model-provider="${task}"]`)?.focus(); return; }
      if (action === "save-preset") {
        const presets = await api("/llm/presets"); await api("/llm/presets", { revision: presets.revision, key: id, routes: routeDraft().routes, confirm: true }); return toast("当前专家分工已保存为方案，未调用模型");
      }
      if (action === "apply-preset") {
        const presets = await api("/llm/presets"), preset = presets.items[id]; if (!preset) return toast("请先配置专家分工，再保存为此方案");
        const next = routeDraft(); next.routes = preset.routes; await save(next); return;
      }
      if (action === "show-key") { $("#provider-key").type = $("#provider-key").type === "password" ? "text" : "password"; return; }
      if (action === "add-model") { const m = $("#provider-custom").value.trim(); if (!m || m.length > 160) return toast("请填写完整模型名称"); readEditor(); if (!draft.models.includes(m)) draft.models.push(m); if (draft.models.length > 50) { draft.models.pop(); return toast("最多保留50个模型"); } draft.defaultModel ||= m; editor(); return; }
      if (action === "confirm-test" || action === "confirm-models") return confirmRemote(id, action === "confirm-test" ? "test" : "models");
      if (action === "import-models") { draft.models = [...new Set([...draft.models, ...[...document.querySelectorAll('[name="remote-model"]:checked')].map((v) => v.value)])]; if (draft.models.length > 50) return toast("请将模型数量控制在50个以内"); editor(); return; }
      busy = true; button.disabled = true;
      if (action === "reload") await render();
      if (action === "save-before-remote") { await save(routeDraft()); confirmRemote(id, button.dataset.kind); }
      if (action === "save-routes") await save(routeDraft());
      if (action === "apply-provider") {
        const next = routeDraft(), p = config.providers.find(v => v.id === id);
        for (const { task } of config.roles) {
          const fallback = next.routes[task].fallback;
          next.routes[task] = { provider: p.id, model: p.defaultModel, ...(fallback && !(fallback.provider === p.id && fallback.model === p.defaultModel) ? { fallback } : {}) };
        }
        await save(next);
      }
      if (action === "save-provider" || action === "save-test") {
        readEditor(); const next = routeDraft(), index = next.providers.findIndex((p) => p.id === draft.id);
        if (!draft.name || !draft.baseUrl || draft.defaultModel && !draft.models.includes(draft.defaultModel)) throw new Error("请填写名称和地址；默认模型必须在已勾选的模型中");
        if (index === -1) next.providers.push({ ...draft }); else next.providers[index] = { ...draft };
        const savedId = draft.id; await save(next); draft = null;
        if (action === "save-test") confirmRemote(savedId, "test");
      }
      if (action === "remote") await remote(id, button.dataset.kind);
    } catch (error) { toast(error.message); }
    finally { busy = false; if (button.isConnected) button.disabled = false; }
  });
  return { render };
}
export { createModelSettingsUi };
