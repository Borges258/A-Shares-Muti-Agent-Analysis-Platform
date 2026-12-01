import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

class OfficialDocumentTextError extends Error {
  constructor(message) {
    super(message);
    this.name = "OfficialDocumentTextError";
  }
}

function assertInsideProject(projectRoot, targetPath) {
  const relative = path.relative(projectRoot, targetPath);
  if (relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) throw new OfficialDocumentTextError("Official document text paths must stay inside the project directory");
}

function sha256File(filePath) {
  return createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");
}

async function runPdfTextExtraction({ pythonExecutable, scriptPath, inputPath, outputPath, timeoutMs }) {
  const { stdout } = await execFileAsync(pythonExecutable, [scriptPath, "--input", inputPath, "--output", outputPath], {
    timeout: timeoutMs,
    windowsHide: true,
    maxBuffer: 1024 * 1024,
    env: { ...process.env, PYTHONIOENCODING: "utf-8" }
  });
  try {
    return JSON.parse(stdout.trim());
  } catch (error) {
    throw new OfficialDocumentTextError(`PDF extractor returned invalid metadata: ${error.message}`);
  }
}

class OfficialDocumentTextExtractor {
  constructor({ projectRoot, directory, temporaryDirectory, manifestStore, pythonExecutable = "python", scriptPath, timeoutMs = 120000, maxTextBytes = 50 * 1024 * 1024, runner = runPdfTextExtraction, clock = () => new Date() } = {}) {
    if (!projectRoot || !directory || !temporaryDirectory || !manifestStore || !scriptPath) throw new OfficialDocumentTextError("projectRoot, directory, temporaryDirectory, manifestStore, and scriptPath are required");
    if (typeof pythonExecutable !== "string" || pythonExecutable.trim().length === 0) throw new OfficialDocumentTextError("pythonExecutable is required");
    if (![timeoutMs, maxTextBytes].every((value) => Number.isSafeInteger(value) && value > 0)) throw new OfficialDocumentTextError("timeoutMs and maxTextBytes must be positive integers");
    this.projectRoot = path.resolve(projectRoot);
    this.directory = path.resolve(directory);
    this.temporaryDirectory = path.resolve(temporaryDirectory);
    this.scriptPath = path.resolve(scriptPath);
    for (const target of [this.directory, this.temporaryDirectory, this.scriptPath]) assertInsideProject(this.projectRoot, target);
    this.manifestStore = manifestStore;
    this.pythonExecutable = pythonExecutable;
    this.timeoutMs = timeoutMs;
    this.maxTextBytes = maxTextBytes;
    this.runner = runner;
    this.clock = clock;
  }

  async extract(archiveEntry) {
    if (typeof archiveEntry?.sourceEvidenceId !== "string" || !/^[a-f\d]{64}$/u.test(archiveEntry?.sha256 ?? "") || typeof archiveEntry?.relativePath !== "string") {
      throw new OfficialDocumentTextError("A valid official document archive entry is required");
    }
    const inputPath = path.resolve(this.projectRoot, archiveEntry.relativePath);
    assertInsideProject(this.projectRoot, inputPath);
    if (!fs.existsSync(inputPath)) throw new OfficialDocumentTextError("Archived official PDF does not exist");
    const actualPdfHash = sha256File(inputPath);
    if (actualPdfHash !== archiveEntry.sha256) throw new OfficialDocumentTextError("Archived official PDF hash does not match its manifest");
    const manifest = this.#readManifest();
    const existing = manifest.find((entry) => entry.documentSha256 === archiveEntry.sha256 && entry.sourceEvidenceId === archiveEntry.sourceEvidenceId);
    if (existing) {
      const existingPath = path.resolve(this.projectRoot, existing.relativePath);
      assertInsideProject(this.projectRoot, existingPath);
      if (fs.existsSync(existingPath) && sha256File(existingPath) === existing.textSha256) return structuredClone(existing);
    }
    fs.mkdirSync(this.directory, { recursive: true });
    fs.mkdirSync(this.temporaryDirectory, { recursive: true });
    const outputPath = path.join(this.directory, `${archiveEntry.sha256}.txt`);
    const temporaryPath = path.join(this.temporaryDirectory, `${archiveEntry.sha256}.${process.pid}.${Date.now()}.txt`);
    let metadata;
    try {
      metadata = await this.runner({ pythonExecutable: this.pythonExecutable, scriptPath: this.scriptPath, inputPath, outputPath: temporaryPath, timeoutMs: this.timeoutMs });
      if (!fs.existsSync(temporaryPath)) throw new OfficialDocumentTextError("PDF extractor did not create a text output file");
      const stats = fs.statSync(temporaryPath);
      if (stats.size > this.maxTextBytes) throw new OfficialDocumentTextError(`Extracted PDF text exceeds ${this.maxTextBytes} bytes`);
      if (!Number.isSafeInteger(metadata?.pageCount) || metadata.pageCount <= 0 || !Number.isSafeInteger(metadata?.pagesWithText) || metadata.pagesWithText < 0 || metadata.pagesWithText > metadata.pageCount || !Array.isArray(metadata.pageCharacterCounts) || metadata.pageCharacterCounts.length !== metadata.pageCount) {
        throw new OfficialDocumentTextError("PDF extractor metadata is incomplete");
      }
      if (fs.existsSync(outputPath)) fs.unlinkSync(outputPath);
      fs.renameSync(temporaryPath, outputPath);
    } catch (error) {
      if (fs.existsSync(temporaryPath)) fs.unlinkSync(temporaryPath);
      if (error instanceof OfficialDocumentTextError) throw error;
      throw new OfficialDocumentTextError(`Official PDF text extraction failed: ${error.message}`);
    }
    const text = fs.readFileSync(outputPath, "utf8");
    const entry = Object.freeze({
      sourceEvidenceId: archiveEntry.sourceEvidenceId,
      documentSha256: archiveEntry.sha256,
      textSha256: createHash("sha256").update(text).digest("hex"),
      relativePath: path.relative(this.projectRoot, outputPath),
      status: text.trim().length > 0 ? "COMPLETE" : "NO_TEXT_LAYER",
      extractionScope: "TEXT_LAYER_ONLY",
      pageCount: metadata.pageCount,
      pagesWithText: metadata.pagesWithText,
      pageCharacterCounts: metadata.pageCharacterCounts,
      characterCount: text.length,
      engine: metadata.engine,
      engineVersion: metadata.engineVersion,
      parserVersion: metadata.parserVersion,
      ocrPerformed: false,
      numericVerification: false,
      extractedAt: this.clock().toISOString()
    });
    const updated = manifest.filter((candidate) => !(candidate.documentSha256 === entry.documentSha256 && candidate.sourceEvidenceId === entry.sourceEvidenceId));
    this.manifestStore.write([...updated, entry]);
    return structuredClone(entry);
  }

  #readManifest() {
    const value = this.manifestStore.read();
    if (!Array.isArray(value)) throw new OfficialDocumentTextError("Official document extraction manifest must be an array");
    return value;
  }
}

export { OfficialDocumentTextError, OfficialDocumentTextExtractor, assertInsideProject, runPdfTextExtraction, sha256File };
