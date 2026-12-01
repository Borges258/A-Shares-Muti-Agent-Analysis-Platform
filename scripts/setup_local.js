import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadRuntimeConfig } from "../config/runtime_config.js";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const examplePath = path.join(projectRoot, ".env.example");
const envPath = path.join(projectRoot, ".env");
if (!fs.existsSync(envPath)) fs.copyFileSync(examplePath, envPath);
const config = loadRuntimeConfig({ projectRoot });
fs.mkdirSync(config.storageDirectory, { recursive: true });
process.stdout.write(`Local paper environment ready: ${config.storageDirectory}\n`);
