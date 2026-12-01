import { EastmoneyAshareAdapter } from "../data/real_sources.js";
import { loadRuntimeConfig } from "../config/runtime_config.js";
import { dataFetchPolicy } from "../data/network_policy.js";

const adapter = new EastmoneyAshareAdapter({ timeoutMs: 15000, pageSize: 100, fetchImpl: dataFetchPolicy(loadRuntimeConfig().dataNetworkEnabled) });
const universe = await adapter.fetchUniverse();
const symbol = universe[0]?.symbol || "600000";
const [announcements, financial] = await Promise.all([
  adapter.fetchAnnouncements(symbol, { pageSize: 3 }),
  adapter.fetchFinancialReports(symbol, { pageSize: 3 })
]);
console.log(JSON.stringify({ source: adapter.sourceId, symbol, universeSample: universe.slice(0, 3), announcements: announcements.slice(0, 3), financial: financial.slice(0, 3) }, null, 2));
