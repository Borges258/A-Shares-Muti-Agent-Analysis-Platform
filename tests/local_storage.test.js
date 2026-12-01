import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadRuntimeConfig, RuntimeConfigError } from "../config/runtime_config.js";
import { JsonFileStore } from "../storage/json_file_store.js";

function tempRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "quant-agent-"));
}

test("runtime config keeps all local paths under the project root by default", () => {
  const root = tempRoot();
  const config = loadRuntimeConfig({ projectRoot: root, env: { APP_MODE: "paper" } });
  assert.equal(config.mode, "paper");
  assert.equal(config.auditFile, path.join(root, "var", "data", "audit.json"));
  assert.equal(config.officialDocumentDirectory, path.join(root, "var", "data", "official-documents"));
  assert.equal(config.officialDocumentTextDirectory, path.join(root, "var", "data", "official-document-text"));
  assert.equal(config.officialDocumentExtractionFile, path.join(root, "var", "data", "official-document-extractions.json"));
  assert.equal(config.financialReconciliationFile, path.join(root, "var", "data", "financial-reconciliations.json"));
  assert.equal(config.financialReconciliationBatchFile, path.join(root, "var", "data", "financial-reconciliation-batches.json"));
  assert.equal(config.disclosureContentVerificationFile, path.join(root, "var", "data", "disclosure-content-verifications.json"));
  assert.equal(config.newsEventVerificationFile, path.join(root, "var", "data", "news-event-verifications.json"));
  assert.equal(config.pdfTemporaryDirectory, path.join(root, "tmp", "pdfs"));
  assert.equal(config.researchCycleFile, path.join(root, "var", "data", "research-cycles.json"));
  assert.equal(config.monitoringFile, path.join(root, "var", "data", "monitoring-reports.json"));
  assert.equal(config.sourceHealthFile, path.join(root, "var", "data", "source-health.json"));
  assert.equal(config.exitPlanFile, path.join(root, "var", "data", "exit-plans.json"));
  assert.equal(config.tradeReviewFile, path.join(root, "var", "data", "trade-reviews.json"));
  assert.equal(config.incidentFile, path.join(root, "var", "data", "incidents.json"));
  assert.equal(config.researchMaxMarketAgeMs, 259200000);
  assert.equal(config.researchMaxFutureSkewMs, 30000);
  assert.equal(config.researchFinancialVerificationLimit, 2);
  assert.equal(config.researchDisclosureVerificationLimit, 2);
  assert.ok(config.auditFile.startsWith(root));
});

test("storage directory controls default file locations", () => {
  const root = tempRoot();
  const config = loadRuntimeConfig({ projectRoot: root, env: { STORAGE_DIR: "local-state" } });
  assert.equal(config.auditFile, path.join(root, "local-state", "audit.json"));
});

test("runtime config rejects live mode and invalid data age", () => {
  const root = tempRoot();
  assert.throws(() => loadRuntimeConfig({ projectRoot: root, env: { APP_MODE: "live" } }), RuntimeConfigError);
  assert.throws(() => loadRuntimeConfig({ projectRoot: root, env: { MAX_DATA_AGE_MS: "0" } }), RuntimeConfigError);
  assert.throws(() => loadRuntimeConfig({ projectRoot: root, env: { AUDIT_FILE: "../outside.json" } }), RuntimeConfigError);
  assert.throws(() => loadRuntimeConfig({ projectRoot: root, env: { OFFICIAL_DOCUMENT_DIR: "../outside" } }), RuntimeConfigError);
  assert.throws(() => loadRuntimeConfig({ projectRoot: root, env: { OFFICIAL_DOCUMENT_TEXT_DIR: "../outside" } }), RuntimeConfigError);
});

test("JSON file store creates directories and replaces files atomically", () => {
  const root = tempRoot();
  const store = new JsonFileStore(path.join(root, "nested", "state.json"), { defaultValue: [] });
  assert.deepEqual(store.read(), []);
  store.write([{ id: "one" }]);
  assert.deepEqual(store.read(), [{ id: "one" }]);
  assert.equal(fs.readdirSync(path.join(root, "nested")).filter((name) => name.endsWith(".tmp")).length, 0);
});
