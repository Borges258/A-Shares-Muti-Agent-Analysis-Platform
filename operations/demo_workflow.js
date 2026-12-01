import fs from "node:fs";
import path from "node:path";
import { createLocalRuntime } from "./local_runtime.js";
import { JsonFileStore } from "../storage/json_file_store.js";
import { runLocalWorkflow } from "./local_workflow.js";

async function runDemoWorkflow({ projectRoot = process.cwd() } = {}) {
  const directory = path.join(projectRoot, "var", "demo");
  fs.mkdirSync(directory, { recursive: true });
  const root = fs.mkdtempSync(path.join(directory, "run-"));
  const clock = () => new Date("2026-11-27T07:05:00Z");
  const runtime = createLocalRuntime({ projectRoot: root, env: {}, clock });
  const symbol = "600000";
  runtime.marketSnapshotStore.write({ status: "COMPLETE", sourceId: "synthetic-demo-market", asOf: "2026-11-27T07:04:00Z", collectedAt: "2026-11-27T07:04:30Z", dataHealthy: true,
    rows: [{ symbol, name: "演示公司（合成数据）", market: "SH", industry: "DEMO", lastPrice: 10, changePercent: 4, turnover: 500000000, volume: 100000, pe: 8, pb: 0.8, marketTimestamp: "2026-11-27T07:04:00Z" }] });
  for (const [sourceType, content, metadata] of [
    ["AGGREGATED_DISCLOSURE", "演示公司关于回购股份进展的合成公告", { title: "演示公司关于回购股份进展的合成公告" }],
    ["PUBLIC_FINANCE_NEWS", "演示公司订单增长的合成新闻", { title: "演示公司订单增长的合成新闻", linkedSymbols: [{ symbol, linkStrength: "HIGH" }] }],
    ["FINANCIAL_REPORT", "演示公司2026年第三季度合成财报", { reportDate: "2026-09-30", noticeDate: "2026-10-30", operatingRevenue: 100000, netProfit: 10000, revenueGrowth: 8, netProfitGrowth: -3, operatingCashFlow: 9000, roe: 2, debtRatio: 45 }]
  ]) runtime.evidence.ingest({ sourceId: `synthetic-demo-${sourceType}`, sourceType, canonicalUrl: `urn:demo:${sourceType}`, symbol,
    content, metadata: { ...metadata, synthetic: true }, publishedAt: "2026-11-26T07:00:00Z", collectedAt: "2026-11-26T07:01:00Z" });
  const bars = [];
  for (let index = 35; index >= 0; index--) {
    const day = new Date(Date.UTC(2026, 10, 27 - index, 7));
    if ([0, 6].includes(day.getUTCDay())) continue;
    const close = 9 + bars.length * 0.04;
    bars.push({ timestamp: day.toISOString(), open: close - 0.02, high: close + 0.1, low: close - 0.1, close, volume: 100000, turnover: 500000000 });
  }
  new JsonFileStore(runtime.config.barsFile).write({ [symbol]: bars });
  runtime.strategies.create({ name: "synthetic-demo-research", direction: "TREND", coreRules: { lookback: 20, synthetic: true }, failureConditions: ["demo_only_not_validated"] });
  const result = await runLocalWorkflow({ projectRoot: root, env: {}, clock });
  return { ...result, synthetic: true, demoRoot: root };
}

export { runDemoWorkflow };
