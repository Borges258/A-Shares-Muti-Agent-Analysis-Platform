import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createLocalRuntime } from "../operations/local_runtime.js";
import { EVIDENCE_STATUS } from "../data/evidence.js";
import { STRATEGY_STATES } from "../research/strategy_registry.js";

function tempRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "quant-agent-recovery-"));
}

test("local runtime restores audit, evidence, opportunity and strategy state", () => {
  const root = tempRoot();
  const clock = () => new Date("2026-01-01T00:00:00Z");
  const first = createLocalRuntime({ projectRoot: root, env: { APP_MODE: "paper" }, clock });
  const evidence = first.evidence.ingest({
    sourceId: "exchange-1",
    sourceType: "EXCHANGE_DISCLOSURE",
    canonicalUrl: "https://example.test/filing",
    publishedAt: "2026-01-01T00:00:00Z",
    collectedAt: "2026-01-01T00:00:01Z",
    content: "Official filing",
    symbol: "600000"
  });
  first.evidence.verify(evidence.evidenceId, { status: EVIDENCE_STATUS.VERIFIED, verifierRole: "SYSTEM_OPERATOR", verificationNote: "official source" });
  const opportunity = first.engine.discoverOpportunity({ symbol: "600000", opportunityType: "EVENT", discoveryReason: "filing", evidenceIds: [evidence.evidenceId] });
  const strategy = first.strategies.create({ name: "event-v1", direction: "EVENT", coreRules: { entry: "filing" } });
  first.audit.append({ eventType: "TEST_EVENT", actorRole: "SYSTEM_OPERATOR", entityType: "OPPORTUNITY", entityId: opportunity.opportunityId });

  const second = createLocalRuntime({ projectRoot: root, env: { APP_MODE: "paper" }, clock });
  assert.equal(second.evidence.get(evidence.evidenceId).status, EVIDENCE_STATUS.VERIFIED);
  assert.equal(second.opportunities.get(opportunity.opportunityId).symbol, "600000");
  assert.equal(second.strategies.get(strategy.strategyId).state, STRATEGY_STATES.RESEARCH);
  assert.equal(second.audit.size(), 2);
});

test("local runtime restores paper order and position after reconstruction", () => {
  const root = tempRoot();
  const clock = () => new Date("2026-01-01T00:00:00Z");
  const first = createLocalRuntime({ projectRoot: root, env: { APP_MODE: "paper" }, clock });
  first.broker.submit({ idempotencyKey: "intent-1", accountId: "paper", strategyId: "s1", symbol: "600000", side: "BUY", quantity: 100 });
  first.broker.fill("intent-1", { quantity: 100, price: 10 });
  const second = createLocalRuntime({ projectRoot: root, env: { APP_MODE: "paper" }, clock });
  assert.equal(second.broker.getOrder("intent-1").state, "FILLED");
  assert.deepEqual(second.broker.getPosition("600000"), { symbol: "600000", quantity: 100, averagePrice: 10 });
  const duplicate = second.broker.submit({ idempotencyKey: "intent-1", accountId: "paper", strategyId: "s1", symbol: "600000", side: "BUY", quantity: 100 });
  assert.equal(duplicate.state, "FILLED");
});
