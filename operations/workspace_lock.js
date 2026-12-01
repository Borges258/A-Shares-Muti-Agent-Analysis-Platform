import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";

async function withWorkspaceLock(directory, action) {
  fs.mkdirSync(directory, { recursive: true });
  const lockPath = path.join(directory, "workflow.lock");
  const token = randomUUID();
  let lock;
  try { lock = fs.openSync(lockPath, "wx"); }
  catch (error) {
    if (error.code === "EEXIST") throw new Error(`Another workflow or an interrupted run holds ${lockPath}; inspect the lock before recovery`);
    throw error;
  }
  try {
    fs.writeFileSync(lock, JSON.stringify({ token, pid: process.pid, startedAt: new Date().toISOString() }));
    fs.fsyncSync(lock);
    return await action();
  } finally {
    fs.closeSync(lock);
    // Only remove the exact lock acquired here, never someone else's replacement.
    if (fs.existsSync(lockPath) && JSON.parse(fs.readFileSync(lockPath, "utf8")).token === token) fs.unlinkSync(lockPath);
  }
}

export { withWorkspaceLock };
