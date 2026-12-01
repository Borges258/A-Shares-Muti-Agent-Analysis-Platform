import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";

class LocalStoreError extends Error {
  constructor(message) {
    super(message);
    this.name = "LocalStoreError";
  }
}

class JsonFileStore {
  #filePath;
  #defaultValue;
  #revision;

  constructor(filePath, { defaultValue = {} } = {}) {
    if (typeof filePath !== "string" || filePath.length === 0) throw new LocalStoreError("filePath is required");
    this.#filePath = path.resolve(filePath);
    this.#defaultValue = structuredClone(defaultValue);
    this.#revision = this.#diskRevision();
  }

  get filePath() {
    return this.#filePath;
  }

  exists() {
    return fs.existsSync(this.#filePath);
  }

  read() {
    try {
      const raw = this.exists() ? fs.readFileSync(this.#filePath, "utf8") : null;
      const value = raw === null ? structuredClone(this.#defaultValue) : JSON.parse(raw);
      this.#revision = this.#hash(raw);
      return value;
    } catch (error) {
      throw new LocalStoreError(`Cannot read JSON store ${this.#filePath}: ${error.message}`);
    }
  }

  write(value) {
    const directory = path.dirname(this.#filePath);
    fs.mkdirSync(directory, { recursive: true });
    const temporaryPath = `${this.#filePath}.${randomUUID()}.tmp`;
    const lockPath = `${this.#filePath}.lock`;
    let lock;
    let temporary;
    try {
      lock = fs.openSync(lockPath, "wx");
      if (this.#diskRevision() !== this.#revision) throw new LocalStoreError("Concurrent store update detected; reload state before retrying");
      const serialized = JSON.stringify(value, null, 2);
      if (serialized === undefined) throw new LocalStoreError("Store value must be JSON serializable");
      const raw = `${serialized}\n`;
      temporary = fs.openSync(temporaryPath, "wx");
      fs.writeFileSync(temporary, raw, "utf8");
      fs.fsyncSync(temporary);
      fs.closeSync(temporary);
      temporary = undefined;
      fs.renameSync(temporaryPath, this.#filePath);
      this.#revision = this.#hash(raw);
    } catch (error) {
      if (temporary !== undefined) fs.closeSync(temporary);
      if (fs.existsSync(temporaryPath)) fs.unlinkSync(temporaryPath);
      throw new LocalStoreError(`Cannot write JSON store ${this.#filePath}: ${error.message}`);
    } finally {
      if (lock !== undefined) { fs.closeSync(lock); fs.unlinkSync(lockPath); }
    }
  }

  #hash(raw) { return raw === null ? null : createHash("sha256").update(raw).digest("hex"); }

  #diskRevision() { return this.#hash(fs.existsSync(this.#filePath) ? fs.readFileSync(this.#filePath, "utf8") : null); }
}

export { JsonFileStore, LocalStoreError };
