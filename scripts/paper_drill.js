import { runPaperDrill } from "../operations/paper_drill.js";

try {
  const { status, synthetic, reportFile, checks, tradeAuthorization, liveOrderSubmissionCount } = runPaperDrill();
  console.log(JSON.stringify({ status, synthetic, reportFile, checks, tradeAuthorization, liveOrderSubmissionCount }, null, 2));
} catch (error) { console.error(error.message); process.exitCode = 1; }
