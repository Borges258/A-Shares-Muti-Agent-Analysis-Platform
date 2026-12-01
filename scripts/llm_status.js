import { loadRuntimeConfig } from "../config/runtime_config.js";
import { ModelRouter } from "../agents/model_router.js";
import { LlmBudget } from "../agents/llm_budget.js";
import { JsonFileStore } from "../storage/json_file_store.js";

// Local validation only. Does not call fetch or display credentials/endpoints.
try {
  const config = loadRuntimeConfig();
  const budget = new LlmBudget({ store: new JsonFileStore(config.llmBudgetFile, { defaultValue: { version: 1, days: {} } }), maxCalls: config.llm.maxDailyCalls, maxReservedTokens: config.llm.maxDailyReservedTokens });
  console.log(JSON.stringify({ ...new ModelRouter({ config: config.llm, budget }).status(),
    note: "Runtime adds a persisted workspace daily budget (Asia/Shanghai); this check sends no requests." }, null, 2));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
