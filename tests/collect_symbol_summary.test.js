import test from "node:test";
import assert from "node:assert/strict";
import { summarizeVerification } from "../scripts/collect_symbol_summary.js";

test("collection verification summary exposes counts and bounded ID samples", () => {
  const summary = summarizeVerification({
    officialCount: 500,
    aggregatedCount: 50,
    financialCount: 20,
    verifiedOfficialIds: ["o1", "o2", "o3"],
    verifiedAggregatedIds: ["a1", "a2"],
    verifiedFinancialIds: ["f1"]
  }, { sampleSize: 2 });
  assert.deepEqual(summary.verifiedOfficial, { count: 3, sample: ["o1", "o2"] });
  assert.deepEqual(summary.verifiedAggregated, { count: 2, sample: ["a1", "a2"] });
  assert.deepEqual(summary.verifiedFinancial, { count: 1, sample: ["f1"] });
});

test("collection verification summary preserves an unavailable verifier", () => {
  assert.equal(summarizeVerification(null), null);
});
