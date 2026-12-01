// Projection only: never calls a model or turns a prediction into trading authority.
const issues = {
  LIVE_QUOTE_UNAVAILABLE_OR_STALE: "研判时行情已过期或更新失败，请等待下一轮自动刷新",
  MARKET_STALE_OR_MISSING: "缺少有效且及时的行情",
  BARS_STALE_OR_INSUFFICIENT: "历史K线不足或过期，正在等待补齐",
  NO_DATED_MATERIALS: "缺少有发布日期的公司资料",
  LLM_DISABLED: "模型服务尚未启用", LLM_INPUT_LIMIT: "本次研究材料超出模型输入保护范围",
  LLM_INVALID_RESPONSE: "模型没有返回符合要求的预测", LLM_TIMEOUT: "模型本次响应超时",
  LLM_HTTP_401: "模型鉴权未通过，请检查已保存的提供商配置",
  LLM_HTTP_403: "模型访问权限不足", LLM_HTTP_429: "模型服务暂时限流或额度不足"
};
export const forecastIssue = code => issues[code] || "模型或研究资料暂不可用，请查看本次研究记录";
export function forecastSummary(report, now = new Date(), maxAgeMs = 3600000) {
  if (!report) return { status: "NONE", direction: "INSUFFICIENT", label: "尚未预测", tone: "observe", returnRangePercent: null, tradeAuthorization: false };
  const generated = Date.parse(report.generatedAt), asOf = Date.parse(report.asOf);
  const expired = !Number.isFinite(generated) || generated > now.valueOf() || now.valueOf() - generated > maxAgeMs
    || !Number.isFinite(asOf) || asOf > now.valueOf() || now.valueOf() - asOf > maxAgeMs;
  const valid = report.status === "TENTATIVE" && !report.blockers?.length && !expired;
  const labels = { UP: "预测上涨", DOWN: "预测下跌", RANGE: "预测震荡", INSUFFICIENT: "依据不足" };
  return { forecastId: report.forecastId, symbol: report.symbol, generatedAt: report.generatedAt, asOf: report.asOf,
    horizonBars: report.horizonBars, referencePrice: report.referencePrice, status: report.status, direction: report.direction, expired,
    label: expired ? "预测待更新" : valid ? labels[report.direction] || "依据不足" : report.status === "BLOCKED" ? "资料待补齐" : report.status === "FAILED" ? "预测未完成" : report.status === "OBSERVATION" ? "尚未请求预测" : "预测待核对",
    tone: valid && report.direction === "UP" ? "up" : valid && report.direction === "DOWN" ? "down" : "observe",
    returnRangePercent: valid ? report.returnRangePercent || null : null,
    reason: expired ? "已有预测超过展示有效期，保留历史，不当作当前判断" : report.blockers?.length ? report.blockers.map(forecastIssue).join("；") : report.status === "FAILED" ? forecastIssue(report.errorCode) : report.thesis,
    calibrated: false, tradeAuthorization: false };
}
export function latestForecasts(items) {
  const result = new Map();
  for (const item of items) if (!result.has(item.symbol) || Date.parse(item.generatedAt) > Date.parse(result.get(item.symbol).generatedAt)) result.set(item.symbol, item);
  return result;
}
