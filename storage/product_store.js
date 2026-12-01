import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

// Single-user product state. Financial/risk registries retain their existing gates.
class ProductStore {
  constructor(file) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    this.db = new DatabaseSync(file);
    this.db.exec("PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=3000;");
    const version = this.db.prepare("PRAGMA user_version").get().user_version;
    if (version > 1) { this.db.close(); throw new Error("Unsupported product database version"); }
    this.db.exec(`CREATE TABLE IF NOT EXISTS jobs (id TEXT PRIMARY KEY, created TEXT NOT NULL, payload TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS jobs_created ON jobs(created);
      CREATE TABLE IF NOT EXISTS settings (id TEXT PRIMARY KEY, revision INTEGER NOT NULL, payload TEXT NOT NULL);
      PRAGMA user_version=1;`);
    this.file = file; this.db.close(); this.db = null;
  }
  access(action) {
    if (this.db) return action();
    this.db = new DatabaseSync(this.file);
    try { this.db.exec("PRAGMA synchronous=FULL; PRAGMA busy_timeout=3000;"); return action(); }
    finally { this.db.close(); this.db = null; }
  }
  jobs() { return this.access(() => this.db.prepare("SELECT payload FROM jobs ORDER BY created DESC, rowid DESC LIMIT 100").all().map((r) => JSON.parse(r.payload))); }
  saveJob(job) {
    return this.access(() => {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db.prepare("INSERT INTO jobs VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload").run(job.jobId, job.createdAt, JSON.stringify(job));
      this.db.exec("DELETE FROM jobs WHERE id NOT IN (SELECT id FROM jobs ORDER BY created DESC, rowid DESC LIMIT 100); COMMIT;");
    } catch (error) { this.db.exec("ROLLBACK"); throw error; }
    });
  }
  recoverJobs(now) {
    for (const job of this.jobs()) if (["RUNNING", "QUEUED"].includes(job.status)) {
      this.saveJob({ ...job, status: "INTERRUPTED", completedAt: now, stage: "上次任务被中断，请核对已有结果后重新发起；不会自动重复付费请求" });
    }
    return this.jobs();
  }
  settings(id, fallback) {
    return this.access(() => {
    const row = this.db.prepare("SELECT revision,payload FROM settings WHERE id=?").get(id);
    return row ? { ...JSON.parse(row.payload), revision: row.revision } : { ...structuredClone(fallback), revision: 0 };
    });
  }
  saveSettings(id, input, revision) {
    const { revision: ignoredRevision, ...payload } = input;
    return this.access(() => {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const old = this.db.prepare("SELECT revision FROM settings WHERE id=?").get(id);
      if ((old?.revision || 0) !== revision) throw Object.assign(new Error("Settings changed"), { code: "CONFLICT" });
      this.db.prepare("INSERT INTO settings VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET revision=excluded.revision,payload=excluded.payload").run(id, revision + 1, JSON.stringify(payload));
      this.db.exec("COMMIT"); return { ...payload, revision: revision + 1 };
    } catch (error) { this.db.exec("ROLLBACK"); throw error; }
    });
  }
  close() { this.db?.close(); this.db = null; }
  backup(file) {
    if (fs.existsSync(file)) throw new Error("Backup target already exists");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    this.access(() => this.db.prepare("VACUUM INTO ?").run(file));
    const check = new DatabaseSync(file, { readOnly: true });
    try { if (Object.values(check.prepare("PRAGMA integrity_check").get())[0] !== "ok") throw new Error("Backup integrity failed"); }
    finally { check.close(); }
    return { verified: true };
  }
}
function readProductSettings(file, id) {
  if (!fs.existsSync(file)) return null;
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    if (db.prepare("PRAGMA user_version").get().user_version !== 1) throw new Error("Unsupported product settings version");
    const row = db.prepare("SELECT payload FROM settings WHERE id=?").get(id);
    return row ? JSON.parse(row.payload) : null;
  } finally { db.close(); }
}
export { ProductStore, readProductSettings };
