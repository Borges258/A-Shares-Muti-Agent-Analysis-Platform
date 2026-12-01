// User-facing financial research only. No provider calls or credentials in the browser.
export function createCollaborationUi({ api, modal, closeModal, toast, e, time, state, renderWorkbench, pollJob }) {
  let current = null, currentSession = null;
  const names = { market: "行情观察员", fundamental: "财报分析师", disclosure: "公告解读员", news: "新闻情报员", fact: "事实核验员", quant: "量化研究员", strategy: "策略评估员" };
  const statusName = s => ({ RUNNING: "研究中", COMPLETE: "已完成", PARTIAL: "部分待核对", FAILED: "未完成", CANCELLED: "已停止", INTERRUPTED: "上次研究已中断" })[s] || "待核对";
  const decisionName = s => ({ ACCEPT: "保留", HOLD: "待核对", WITHDRAWN: "已撤回", SUPPORT: "同意保留", OPPOSE: "有异议", ABSTAIN: "不参与此项判断" })[s] || "待核对";
  const typeName = c => c.type === "HYPOTHESIS" ? "研究假设" : c.type === "SOURCE_EXCERPT" ? "来源原文摘录" : "行情观察";
  const rate = n => Number.isFinite(n) ? `${(n * 100).toFixed(1)}%` : "暂无可比判断";
  const block = (title, body) => `<section class="drawer-section"><h3>${e(title)}</h3>${body}</section>`;
  const paragraph = text => `<p>${e(text)}</p>`;
  const label = id => `判断 ${Math.max(0, current?.rounds.at(-1).draft.claims.findIndex(c => c.claimId === id) ?? -1) + 1}`;
  const refs = ids => ids.map(id => {
    const n = current.finalReport.references.findIndex(r => r.id === id);
    return n >= 0 ? `资料 ${n + 1}` : "引用待核对";
  }).join("、");
  function claims(items, empty = "暂无保留判断") {
    return items.length ? items.map(c => `<article class="collaboration-claim"><strong>${e(label(c.claimId))} · ${e(typeName(c))}</strong>${paragraph(c.text)}<small class="muted">${e(names[c.owner])} · ${e(refs(c.citations))}</small>${(c.qualifications || []).map(q => paragraph(q)).join("")}</article>`).join("") : paragraph(empty);
  }
  function report(result, sessionId = null) {
    current = result; currentSession = sessionId;
    const f = result.finalReport, comparison = result.comparison;
    const rounds = result.rounds.map(round => `<details class="collaboration-round" ${round.number === result.rounds.length ? "open" : ""}><summary>第 ${round.number} 轮 · ${round.questions.length} 项疑点 · 保留 ${round.consensus[result.policy].accepted} 项</summary>
      ${block("本轮产出", claims(round.draft.claims))}
      ${block("上一轮修订与责任人", round.draft.changes.length ? round.draft.changes.map(c => paragraph(`${label(c.claimId)} · ${names[c.owner]}：${({ WITHDRAW: "撤回", QUALIFY: "补充限制", RECHECK: "重新核对" })[c.action]}。${c.reason}${c.questionIds.length ? `；回应上一轮 ${c.questionIds.length} 项疑点` : ""}`)).join("") : paragraph("首轮汇集已有专业分析，尚无上一轮修订。"))}
      ${block("疑点与核查", round.questions.map(q => paragraph(`${label(q.claimId)} · ${names[q.raisedBy]} 提出 → ${names[q.assignedTo]} 处理：${q.message}`)).join("") + round.checks.map(c => paragraph(`${label(c.claimId)}：${c.status === "WITHDRAWN" ? "已撤回" : c.hardReasons.length ? "核查未通过" : c.verified ? "引用及已存核验范围通过" : "仅能确认来源记载"}。${[...c.hardReasons, ...c.reasons].join("；")}`)).join(""))}
      ${block("七位股票专家的分工意见", round.roleOutputs.map(r => `<details><summary>${e(r.name)} · ${r.status === "ERROR" ? "本轮未完成" : "已复核"}</summary>${paragraph(r.responsibility)}${paragraph(r.conclusion)}${r.votes.map(v => paragraph(`${label(v.claimId)}：${decisionName(v.decision)}。${v.reason}`)).join("")}</details>`).join(""))}
      ${block("本轮共识判定", round.consensus[result.policy].decisions.map(d => paragraph(`${label(d.claimId)}：${decisionName(d.decision)} · ${d.support} 位支持${d.reasons.length ? `；${d.reasons.join("；")}` : "；在已标注范围内保留，不代表预测已经成立"}`)).join(""))}</details>`).join("");
    modal(f.title, `<div class="collaboration-report">${paragraph(f.summary)}<p class="muted">资料时点 ${e(time(f.asOf))} · ${result.policy === "strict" ? "严格核对" : "审慎探索"} · ${result.modelCalls.length ? "模型初步意见 + 程序多轮复核" : "程序化协作复核（未调用模型）"}</p>
      ${block("保留的行情与来源记录", claims(f.observations))}${block("保留的研究假设", claims(f.hypotheses, "暂无通过当前规则的研究假设"))}
      ${block("仍待核对与已撤回", [...f.unresolved, ...f.withdrawn].map(d => paragraph(`${label(d.claimId)} · ${decisionName(d.decision)}：${d.reasons.join("；")}`)).join("") || paragraph("暂无保留疑点；这不代表收益或真实交易获批。"))}
      ${block("不同研究规则下的接受比例", `<div class="two-column"><div class="card collaboration-stat"><h3>审慎探索</h3><strong>${rate(comparison.relaxed.acceptanceRate)}</strong><p>保留 ${comparison.relaxed.accepted} / ${comparison.denominator} 项</p></div><div class="card collaboration-stat"><h3>严格核对</h3><strong>${rate(comparison.strict.acceptanceRate)}</strong><p>保留 ${comparison.strict.accepted} / ${comparison.denominator} 项</p></div></div>${paragraph(comparison.meaning)}`)}
      ${block("逐轮协作记录", rounds)}
      ${block("可对照的资料来源", f.references.map((r, n) => `<article class="collaboration-claim"><strong>资料 ${n + 1} · ${e(r.title)}</strong>${paragraph(`${r.kind === "QUOTE" ? "行情快照" : r.verified ? "已存核验范围可用" : "尚待核验"} · ${time(r.publishedAt)}`)}${paragraph(r.excerpt || (r.kind === "QUOTE" ? `记录价格 ${r.lastPrice ?? "缺失"}，涨跌幅 ${r.changePercent ?? "缺失"}%` : "没有正文摘录"))}${r.url ? `<a href="${e(r.url)}" target="_blank" rel="noopener noreferrer">打开原始来源 ↗</a>` : ""}</article>`).join("") || paragraph("暂无资料来源"))}
      ${block("适用范围与风险", f.limitations.map(paragraph).join(""))}<p id="collaboration-verification" role="status" class="muted">${sessionId ? "可核对本地留存记录是否完整；核对不会调用模型。" : "该报告随研究分析留存，可在研究历史中重新打开。"}</p><p class="disclaimer">${e(f.disclaimer)}</p></div>`,
    `<button data-action="collaboration-history">研究历史</button>${sessionId ? '<button data-action="collaboration-verify">核对记录完整性</button>' : ""}<button data-action="collaboration-export">导出研究简报</button><button data-action="close">关闭</button>`, true);
    document.querySelector("#overlay .drawer")?.classList.add("collaboration-drawer");
  }
  async function showSession(id) {
    const record = await api(`/collaborations/${id}`);
    if (record.result) report(record.result, id);
    else modal(`${record.symbol} 协作记录`, paragraph(`${statusName(record.status)}。已保存 ${record.events.length} 个研究阶段，${record.modelCalls.length} 次模型处理记录，${record.rounds.length} 轮复核。不会自动重发付费请求。`) + record.events.map(ev => paragraph(`${time(ev.at)} · ${ev.type === "MODEL_RESERVED" ? "已留存请求预备记录" : ev.type === "MODEL_RESULT" ? "已留存模型处理结果" : ev.type === "ROUND_COMPLETED" ? "已留存本轮复核" : "已留存研究阶段"}`)).join(""), '<button data-action="collaboration-history">返回研究历史</button><button data-action="close">关闭</button>', true);
  }
  async function history() {
    const data = await api(`/collaborations${state.selected ? `?symbol=${state.selected}` : ""}`);
    modal("多专家协同研究历史", paragraph("保留最近100次研究。相同资料、规则和模型分工会复用已存记录，不自动重发模型请求。") + (data.items.map(r => `<div class="check-row"><div><h3>${e(r.symbol)} · ${e(statusName(r.status))}</h3><p>${e(time(r.createdAt))} · ${r.roundCount}轮 · ${r.useLlm ? "含模型意见" : "程序复核"}</p><p>${e(r.summary)}</p></div><button data-action="collaboration-session" data-id="${e(r.sessionId)}">查看简报</button></div>`).join("") || paragraph("暂无独立协作记录。可先发起一次不调用模型的研究。")), '<button data-action="collaboration-start">开始协同研究</button><button data-action="close">关闭</button>', true);
  }
  async function handle(action, { id, button } = {}) {
    try {
      if (action === "collaboration-start") {
        if (!state.selected) return toast("请先选择股票");
        modal("多专家协同研究", paragraph("行情、财报、公告、新闻、事实核验、量化、策略七位专家在各自职责内复核；逐轮修订疑点，形成可核对的研究简报。本次不刷新网络资料，不执行买卖。") +
          '<div class="form-row"><label for="collaboration-policy">研究结论保留规则</label><select id="collaboration-policy"><option value="strict">严格核对 · 更重视已核验依据</option><option value="relaxed">审慎探索 · 允许带限制的来源线索</option></select></div><div class="form-row"><label for="collaboration-rounds">最多复核轮数</label><select id="collaboration-rounds"><option value="3">3轮</option><option value="2">2轮</option></select></div>' +
          `<label><input id="collaboration-llm" type="checkbox" ${state.llm?.enabled ? "" : "disabled"}> 本次请模型提供专业意见（可选）</label><p class="small muted">使用已保存的财报分析、事实核验、策略评估分工，依次最多3次主模型请求；不重试、不切换备用。模型先给出意见，后续轮次由程序依据疑点修订复核，不是每轮重复调用全部模型。未勾选不调用模型。${state.llm?.enabled ? "" : "请先在AI智囊团配置页启用模型。"}</p><p class="disclaimer">AI分析仅供参考，不构成绝对投资收益保证</p>`, '<button data-action="close">取消</button><button class="primary" data-action="collaboration-submit">确认开始研究</button>');
      } else if (action === "collaboration-submit") {
        button.disabled = true;
        state.job = await api("/jobs", { kind: "collaborate", symbol: state.selected, confirm: true, useLlm: document.querySelector("#collaboration-llm").checked,
          policy: document.querySelector("#collaboration-policy").value, maxRounds: Number(document.querySelector("#collaboration-rounds").value) });
        closeModal(); renderWorkbench(); void pollJob(state.job.jobId);
      } else if (action === "collaboration-current") {
        if (state.analysis?.collaboration) report(state.analysis.collaboration); else toast("请先整理当前股票研究资料，再查看协作过程");
      } else if (action === "collaboration-history") await history();
      else if (action === "collaboration-session") await showSession(id);
      else if (action === "collaboration-verify" && currentSession) {
        button.disabled = true; const result = await api(`/collaborations/${currentSession}/verify`);
        document.querySelector("#collaboration-verification").textContent = result.matched ? "记录完整性核对通过；未调用模型，也不代表资料真实性或收益已验证。" : "记录完整性未通过，请保留原文件并由维护人员核查。";
        button.disabled = false;
      } else if (action === "collaboration-export" && current) {
        const f = current.finalReport;
        const lines = [f.title, `资料时点：${time(f.asOf)}`, f.summary, "\n保留的来源记录与假设", ...[...f.observations, ...f.hypotheses].map(c => `${label(c.claimId)} ${typeName(c)}：${c.text}\n引用：${refs(c.citations)}\n${c.qualifications.join("；")}`),
          "\n未解决或已撤回", ...[...f.unresolved, ...f.withdrawn].map(d => `${label(d.claimId)} ${decisionName(d.decision)}：${d.reasons.join("；")}`),
          `\n同一批${current.comparison.denominator}项判断：审慎探索保留${current.comparison.relaxed.accepted}项，严格核对保留${current.comparison.strict.accepted}项。${current.comparison.meaning}`,
          "\n逐轮协作记录", ...current.rounds.flatMap(r => [`第${r.number}轮`, ...r.draft.claims.map(c => `${label(c.claimId)} ${c.text}`), ...r.draft.changes.map(c => `${label(c.claimId)} ${names[c.owner]}：${c.reason}`), ...r.questions.map(q => `${names[q.raisedBy]} → ${names[q.assignedTo]} ${label(q.claimId)}：${q.message}`), ...r.checks.map(c => `${label(c.claimId)} 核查：${[...c.hardReasons, ...c.reasons].join("；") || "引用范围通过"}`), ...r.roleOutputs.flatMap(o => [`${o.name}：${o.conclusion}`, ...o.votes.map(v => `${label(v.claimId)} ${decisionName(v.decision)}：${v.reason}`)]), ...r.consensus[current.policy].decisions.map(d => `${label(d.claimId)} ${decisionName(d.decision)}：${d.reasons.join("；")}`)]),
          "\n资料来源", ...f.references.map((r, i) => `资料${i + 1} ${r.title} ${time(r.publishedAt)}\n${r.url || "本次行情或本地资料"}\n${r.excerpt}`), "\n局限", ...f.limitations, f.disclaimer];
        const url = URL.createObjectURL(new Blob(["\uFEFF", lines.join("\n")], { type: "text/plain;charset=utf-8" }));
        const a = document.createElement("a"); a.href = url; a.download = `${current.inputSnapshot.symbol}-协同研究简报.txt`; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
      }
    } catch (error) { toast(error.message); if (button?.isConnected) button.disabled = false; }
  }
  return { handle, showSession };
}
