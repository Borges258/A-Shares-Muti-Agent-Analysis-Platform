import test from "node:test";
import assert from "node:assert/strict";
import { createDefaultOpportunityDetector } from "../discovery/default_detector.js";

test("default detector emits research-only price and valuation candidates", () => {
  const detector = createDefaultOpportunityDetector({ minimumTurnover: 100, priceMovePercent: 3, maximumPriceMovePercent: 11, maximumPb: 1, maximumPe: 15 });
  const candidates = detector({ symbol: "600000", turnover: 1000, changePercent: 4, lastPrice: 10, pb: 0.8, pe: 8 });
  assert.deepEqual(candidates.map((candidate) => candidate.type), ["PRICE_MOMENTUM", "LOW_VALUATION_WATCH"]);
  assert.ok(candidates.every((candidate) => candidate.risks.length > 0));
});

test("default detector isolates illiquid and extreme-price rows", () => {
  const detector = createDefaultOpportunityDetector({ minimumTurnover: 100, priceMovePercent: 3, maximumPriceMovePercent: 10, maximumPb: 1, maximumPe: 15 });
  assert.deepEqual(detector({ symbol: "600000", turnover: 99, changePercent: 4, lastPrice: 10, pb: 0.8, pe: 8 }), []);
  assert.deepEqual(detector({ symbol: "600000", turnover: 1000, changePercent: 11, lastPrice: 10, pb: 2, pe: 20 }), []);
  assert.deepEqual(detector({ symbol: "600001", name: "*ST示例", turnover: 1000, changePercent: 4, lastPrice: 10, pb: 0.8, pe: 8 }), []);
});
