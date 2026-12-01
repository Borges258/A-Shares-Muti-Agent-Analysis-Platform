import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { JsonFileStore } from "../storage/json_file_store.js";
import { OfficialDocumentTextExtractor } from "../data/official_document_text.js";

test("official document text extraction verifies hashes, persists diagnostics and is idempotent", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "quant-pdf-text-"));
  const documentDirectory = path.join(root, "documents");
  fs.mkdirSync(documentDirectory, { recursive: true });
  const bytes = Buffer.from("%PDF-1.7\nfixture\n%%EOF", "ascii");
  const documentSha256 = createHash("sha256").update(bytes).digest("hex");
  const documentPath = path.join(documentDirectory, `${documentSha256}.pdf`);
  fs.writeFileSync(documentPath, bytes);
  const store = new JsonFileStore(path.join(root, "data", "extractions.json"), { defaultValue: [] });
  let calls = 0;
  const runner = async ({ outputPath }) => {
    calls += 1;
    fs.writeFileSync(outputPath, "营业收入 100\n归属于母公司股东的净利润 20", "utf8");
    return { engine: "fixture", engineVersion: "1", parserVersion: "1", pageCount: 2, pagesWithText: 2, pageCharacterCounts: [8, 10], characterCount: 28, ocrPerformed: false };
  };
  const extractor = new OfficialDocumentTextExtractor({ projectRoot: root, directory: path.join(root, "data", "text"), temporaryDirectory: path.join(root, "tmp", "pdfs"), manifestStore: store, scriptPath: path.join(root, "scripts", "extract.py"), runner, clock: () => new Date("2026-11-12T00:00:00Z") });
  const archiveEntry = { sourceEvidenceId: "official-1", sha256: documentSha256, relativePath: path.relative(root, documentPath) };
  const first = await extractor.extract(archiveEntry);
  const second = await extractor.extract(archiveEntry);
  assert.equal(first.status, "COMPLETE");
  assert.equal(first.extractionScope, "TEXT_LAYER_ONLY");
  assert.equal(first.numericVerification, false);
  assert.equal(first.pagesWithText, 2);
  assert.equal(first.textSha256, second.textSha256);
  assert.equal(calls, 1);
  assert.equal(store.read().length, 1);
});

test("official document text extraction rejects a tampered archived PDF", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "quant-pdf-tamper-"));
  const documentPath = path.join(root, "document.pdf");
  fs.writeFileSync(documentPath, "%PDF-tampered", "utf8");
  const store = new JsonFileStore(path.join(root, "manifest.json"), { defaultValue: [] });
  const extractor = new OfficialDocumentTextExtractor({ projectRoot: root, directory: path.join(root, "text"), temporaryDirectory: path.join(root, "tmp", "pdfs"), manifestStore: store, scriptPath: path.join(root, "extract.py"), runner: async () => ({}) });
  await assert.rejects(() => extractor.extract({ sourceEvidenceId: "official-1", sha256: "a".repeat(64), relativePath: "document.pdf" }), /hash does not match/u);
});
