import { createLocalRuntime } from "../operations/local_runtime.js";

const runtime = createLocalRuntime();
const report = runtime.sourceHealth.report();
console.log(JSON.stringify({ ...report, persistedTo: runtime.config.sourceHealthFile }, null, 2));
if (report.failedCount > 0) process.exitCode = 1;
