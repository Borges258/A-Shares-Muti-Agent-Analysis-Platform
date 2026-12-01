import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { JsonFileStore } from "../storage/json_file_store.js";
import { OfficialDocumentArchive } from "../data/official_document_archive.js";

function tempRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "quant-documents-"));
}

function createServer(handler) {
  const server = http.createServer(handler);
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server)));
}

test("official PDF archive writes a hashed local file and idempotent manifest", async (t) => {
  let requestCount = 0;
  const bytes = Buffer.from("%PDF-1.7\nfixture\n%%EOF", "ascii");
  const server = await createServer((_request, response) => {
    requestCount += 1;
    response.setHeader("content-type", "application/pdf");
    response.setHeader("content-length", String(bytes.length));
    response.end(bytes);
  });
  t.after(() => server.close());
  const root = tempRoot();
  const manifestStore = new JsonFileStore(path.join(root, "data", "manifest.json"), { defaultValue: [] });
  const archive = new OfficialDocumentArchive({ projectRoot: root, directory: path.join(root, "data", "documents"), manifestStore, allowedHosts: ["127.0.0.1"], clock: () => new Date("2026-10-30T00:00:00Z") });
  const evidence = { evidenceId: "official-1", sourceType: "EXCHANGE_DISCLOSURE", canonicalUrl: `http://127.0.0.1:${server.address().port}/report.pdf`, publishedAt: "2026-10-29T00:00:00Z" };
  const first = await archive.archive(evidence);
  const second = await archive.archive(evidence);
  assert.equal(first.sha256, second.sha256);
  assert.equal(first.verificationScope, "ARCHIVE_INTEGRITY_ONLY");
  assert.equal(requestCount, 1);
  assert.equal(manifestStore.read().length, 1);
  assert.deepEqual(fs.readFileSync(path.join(root, first.relativePath)), bytes);
});

test("official PDF archive rejects unapproved hosts and non-PDF responses", async (t) => {
  const root = tempRoot();
  const manifestStore = new JsonFileStore(path.join(root, "manifest.json"), { defaultValue: [] });
  const archive = new OfficialDocumentArchive({ projectRoot: root, directory: path.join(root, "documents"), manifestStore, allowedHosts: ["127.0.0.1"] });
  await assert.rejects(() => archive.archive({ evidenceId: "bad-host", sourceType: "EXCHANGE_DISCLOSURE", canonicalUrl: "https://example.test/a.pdf" }), /host is not allowed/u);
  const server = await createServer((_request, response) => response.end("not a pdf"));
  t.after(() => server.close());
  await assert.rejects(() => archive.archive({ evidenceId: "bad-body", sourceType: "EXCHANGE_DISCLOSURE", canonicalUrl: `http://127.0.0.1:${server.address().port}/a.pdf` }), /not a PDF/u);
  assert.equal(manifestStore.read().length, 0);
});

test("official PDF archive rejects redirect host changes and unsafe manifest paths", async (t) => {
  const bytes = Buffer.from("%PDF-1.7\nfixture\n%%EOF", "ascii");
  const server = await createServer((request, response) => {
    if (request.url === "/redirect") {
      response.statusCode = 302;
      response.setHeader("location", `http://localhost:${server.address().port}/report.pdf`);
      response.end();
      return;
    }
    response.end(bytes);
  });
  t.after(() => server.close());
  const root = tempRoot();
  const sourceUrl = `http://127.0.0.1:${server.address().port}/redirect`;
  const manifestStore = new JsonFileStore(path.join(root, "manifest.json"), { defaultValue: [] });
  const archive = new OfficialDocumentArchive({ projectRoot: root, directory: path.join(root, "documents"), manifestStore, allowedHosts: ["127.0.0.1"] });
  await assert.rejects(() => archive.archive({ evidenceId: "redirect", sourceType: "EXCHANGE_DISCLOSURE", canonicalUrl: sourceUrl }), /host is not allowed/u);
  manifestStore.write([{ sourceEvidenceId: "tampered", sourceUrl, relativePath: "../outside.pdf" }]);
  await assert.rejects(() => archive.archive({ evidenceId: "tampered", sourceType: "EXCHANGE_DISCLOSURE", canonicalUrl: sourceUrl }), /stay inside the project/u);
});
