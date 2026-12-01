import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";

function escapeHtml(value) { return String(value ?? "").replace(/[&<>"']/gu, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]); }

function renderResearchReport(report, filePath) {
  const e = escapeHtml;
  const rows = (values) => values.map((value) => `<tr>${value.map((cell) => `<td>${e(typeof cell === "object" ? JSON.stringify(cell) : cell)}</td>`).join("")}</tr>`).join("");
  const table = (headers, values) => `<div class="table"><table><thead><tr>${headers.map((header) => `<th>${e(header)}</th>`).join("")}</tr></thead><tbody>${rows(values)}</tbody></table></div>`;
  const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src 'none'; base-uri 'none'; form-action 'none'">
<title>多 Agent 本地研究报告</title><style>
body{font:15px/1.65 system-ui,sans-serif;background:#f4f6fa;color:#17283c;margin:0}main{max-width:1200px;margin:40px auto;padding:0 24px}h1{font-size:29px}h2{font-size:21px;margin-top:36px}.card{background:white;padding:24px;border-radius:12px;margin:20px 0;border:1px solid #dce3ec}.tag{color:#9a3412;background:#fff2df;padding:6px 12px;border-radius:6px}.table{overflow:auto}table{width:100%;border-collapse:collapse}td,th{text-align:left;border-bottom:1px solid #e2e8f0;padding:10px;vertical-align:top;overflow-wrap:anywhere}th{background:#f0f4fa}pre{white-space:pre-wrap;overflow-wrap:anywhere;background:#f6f8fb;padding:16px;border-radius:6px}small{color:#52657c}
</style></head><body><main><h1>多 Agent 本地研究报告</h1><p><span class="tag">仅研究 · 模拟模式 · 无交易授权</span></p>
<p>生成时间：${e(report.generatedAt)}　周期：${e(report.cycle.cycleId)}　状态：${e(report.cycle.status)}</p>
<div class="card"><p>候选 ${report.cycle.candidates.length} · 机会 ${report.cycle.opportunities.length} · 独立分析 ${report.analyses.length} · 订单提交 0</p><p>行情时点：${e(report.cycle.snapshotAsOf ?? "缺少本地行情")}</p><small>本报告使用本地快照。模块运行完成不表示证据已核验或可交易。策略、账户和真实交易条件需按各域门禁验收。</small></div>
<h2>运行诊断</h2>${table(["检查", "状态", "详情"], report.status.checks.map((check) => [check.id, check.state, check.detail]))}
<h2>机会档案</h2>${table(["证券", "机会 ID", "状态", "分析 ID"], report.cycle.opportunities.map((item) => [item.symbol, item.opportunityId, item.state, item.analysisId]))}
${report.analyses.map((analysis) => `<section class="card"><h2>${e(analysis.symbol)} · ${e(analysis.status)}</h2>${table(["Agent", "版本", "状态", "证据数", "警告"], analysis.reports.map((item) => [item.agentId, item.agentVersion, item.status, item.evidenceIds.length, item.warnings.join("; ")]))}<p>阻断原因：${e(analysis.blockers.join("; "))}</p><p>输入 SHA-256：${e(analysis.inputHash)}</p>${analysis.llmResearch ? `<h3>LLM 辅助文本（未可信）</h3><pre>${e(analysis.llmResearch.content ?? analysis.llmResearch.reason)}</pre>` : ""}</section>`).join("")}
<h2>七关缺口</h2>${report.cycle.analyses.filter((analysis) => analysis.admission).map((analysis) => `<h3>${e(analysis.symbol)}</h3>${table(["关卡", "状态", "原因"], analysis.admission.checks.map((check) => [check.gate, check.status, check.reason]))}`).join("")}
<h2>可复现检查</h2>${table(["分析 ID", "结果", "输入哈希"], report.replays.map((replay) => [replay.analysisId, replay.status, replay.inputHash ?? replay.reason]))}
<h2>异常与限制</h2><pre>${e(JSON.stringify({ failures: report.cycle.failures, limitations: report.limitations }, null, 2))}</pre><small>报告 SHA-256：${e(report.reportHash)}</small></main></body></html>`;
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const temporary = `${filePath}.${randomUUID()}.tmp`;
  try { fs.writeFileSync(temporary, html, "utf8"); fs.renameSync(temporary, filePath); }
  finally { if (fs.existsSync(temporary)) fs.unlinkSync(temporary); }
  return filePath;
}

export { escapeHtml, renderResearchReport };
