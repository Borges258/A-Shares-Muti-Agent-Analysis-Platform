import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";

const DEFAULT_ALLOWED_HOSTS = Object.freeze(["www.sse.com.cn", "static.sse.com.cn", "disc.static.szse.cn", "www.bse.cn", "static.cninfo.com.cn"]);

class OfficialDocumentArchiveError extends Error {
  constructor(message) {
    super(message);
    this.name = "OfficialDocumentArchiveError";
  }
}

function assertInsideProject(projectRoot, targetPath) {
  const relative = path.relative(projectRoot, targetPath);
  if (relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new OfficialDocumentArchiveError("Official document storage must stay inside the project directory");
  }
}

function isLoopbackHost(hostname) {
  return hostname === "127.0.0.1" || hostname === "localhost" || hostname === "::1";
}

class OfficialDocumentArchive {
  constructor({ projectRoot, directory, manifestStore, timeoutMs = 15000, maxBytes = 25 * 1024 * 1024, allowedHosts = DEFAULT_ALLOWED_HOSTS, fetchImpl = globalThis.fetch, clock = () => new Date() } = {}) {
    if (!projectRoot || !directory || !manifestStore) throw new OfficialDocumentArchiveError("projectRoot, directory, and manifestStore are required");
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0 || !Number.isSafeInteger(maxBytes) || maxBytes <= 0) throw new OfficialDocumentArchiveError("timeoutMs and maxBytes must be positive integers");
    this.projectRoot = path.resolve(projectRoot);
    this.directory = path.resolve(directory);
    assertInsideProject(this.projectRoot, this.directory);
    this.manifestStore = manifestStore;
    this.timeoutMs = timeoutMs;
    this.maxBytes = maxBytes;
    this.allowedHosts = new Set(allowedHosts);
    this.fetchImpl = fetchImpl;
    this.clock = clock;
  }

  async archive(evidence) {
    if (evidence?.sourceType !== "EXCHANGE_DISCLOSURE") throw new OfficialDocumentArchiveError("Only official exchange disclosure evidence can be archived");
    if (typeof evidence.evidenceId !== "string" || evidence.evidenceId.length === 0) throw new OfficialDocumentArchiveError("evidenceId is required");
    let url;
    try {
      url = new URL(evidence.canonicalUrl);
    } catch {
      throw new OfficialDocumentArchiveError("Official document URL is invalid");
    }
    this.#validateUrl(url);
    const manifest = this.#readManifest();
    const existing = manifest.find((entry) => entry.sourceEvidenceId === evidence.evidenceId && entry.sourceUrl === url.toString());
    if (existing) {
      const existingPath = path.resolve(this.projectRoot, existing.relativePath);
      assertInsideProject(this.projectRoot, existingPath);
      if (fs.existsSync(existingPath)) return structuredClone(existing);
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    let response;
    try {
      response = await this.fetchImpl(url, { headers: { "User-Agent": "A-Share-Research-Agent/0.1" }, signal: controller.signal });
    } catch (error) {
      throw new OfficialDocumentArchiveError(`Official document request failed: ${error.message}`);
    } finally {
      clearTimeout(timer);
    }
    if (!response.ok) throw new OfficialDocumentArchiveError(`Official document request returned HTTP ${response.status}`);
    if (response.url) this.#validateUrl(new URL(response.url));
    const declaredLength = Number(response.headers.get("content-length"));
    if (Number.isFinite(declaredLength) && declaredLength > this.maxBytes) throw new OfficialDocumentArchiveError(`Official document exceeds ${this.maxBytes} bytes`);
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length === 0 || bytes.length > this.maxBytes) throw new OfficialDocumentArchiveError(`Official document size must be between 1 and ${this.maxBytes} bytes`);
    if (bytes.subarray(0, 5).toString("ascii") !== "%PDF-") {
      const contentType = response.headers.get("content-type") ?? "unknown";
      throw new OfficialDocumentArchiveError(`Official document response is not a PDF file (content-type: ${contentType})`);
    }
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    const filePath = path.join(this.directory, `${sha256}.pdf`);
    assertInsideProject(this.projectRoot, filePath);
    fs.mkdirSync(this.directory, { recursive: true });
    if (!fs.existsSync(filePath)) this.#writeAtomically(filePath, bytes);
    const entry = Object.freeze({
      sourceEvidenceId: evidence.evidenceId,
      sourceUrl: url.toString(),
      sourcePublishedAt: evidence.publishedAt ?? null,
      sha256,
      byteLength: bytes.length,
      contentType: response.headers.get("content-type"),
      relativePath: path.relative(this.projectRoot, filePath),
      archivedAt: this.clock().toISOString(),
      verificationScope: "ARCHIVE_INTEGRITY_ONLY"
    });
    const updated = manifest.filter((candidate) => candidate.sourceEvidenceId !== evidence.evidenceId);
    this.manifestStore.write([...updated, entry]);
    return structuredClone(entry);
  }

  async archiveMany(evidenceRecords) {
    const records = [];
    const failures = [];
    for (const evidence of evidenceRecords) {
      try {
        records.push(await this.archive(evidence));
      } catch (error) {
        failures.push({ evidenceId: evidence?.evidenceId ?? null, message: error.message });
      }
    }
    return { status: failures.length === 0 ? "COMPLETE" : records.length > 0 ? "PARTIAL" : "FAILED", records, failures };
  }

  #readManifest() {
    const value = this.manifestStore.read();
    if (!Array.isArray(value)) throw new OfficialDocumentArchiveError("Official document manifest must be an array");
    return value;
  }

  #validateUrl(url) {
    if (!this.allowedHosts.has(url.hostname)) throw new OfficialDocumentArchiveError(`Official document host is not allowed: ${url.hostname}`);
    if (url.protocol !== "https:" && !(url.protocol === "http:" && isLoopbackHost(url.hostname))) {
      throw new OfficialDocumentArchiveError("Official document URL must use HTTPS");
    }
  }

  #writeAtomically(filePath, bytes) {
    const temporaryPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
    try {
      fs.writeFileSync(temporaryPath, bytes, { flag: "wx" });
      fs.renameSync(temporaryPath, filePath);
    } catch (error) {
      if (fs.existsSync(temporaryPath)) fs.unlinkSync(temporaryPath);
      throw new OfficialDocumentArchiveError(`Cannot persist official document: ${error.message}`);
    }
  }
}

export { DEFAULT_ALLOWED_HOSTS, OfficialDocumentArchive, OfficialDocumentArchiveError };
