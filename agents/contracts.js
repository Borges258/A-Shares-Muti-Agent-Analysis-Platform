import { randomUUID } from "node:crypto";
import { deepFreeze } from "../storage/snapshot_integrity.js";

class AgentReportError extends Error {
  constructor(message) {
    super(message);
    this.name = "AgentReportError";
  }
}

function createAgentReport({ agentId, agentVersion = "1.0.0", symbol, status, asOf, evidenceIds = [], facts = {}, warnings = [], uncertainty = [], clock = () => new Date() }) {
  for (const [field, value] of Object.entries({ agentId, agentVersion, symbol, status })) {
    if (typeof value !== "string" || value.trim().length === 0) throw new AgentReportError(`${field} is required`);
  }
  const timestamp = new Date(asOf ?? clock());
  if (Number.isNaN(timestamp.valueOf())) throw new AgentReportError("asOf must be a valid timestamp");
  return deepFreeze({
    reportId: randomUUID(),
    agentId,
    agentVersion,
    symbol,
    status,
    asOf: timestamp.toISOString(),
    generatedAt: clock().toISOString(),
    evidenceIds: [...new Set(evidenceIds)],
    facts: structuredClone(facts),
    warnings: [...warnings],
    uncertainty: [...uncertainty],
    tradeAuthorization: false
  });
}

function validateAgentReport(report, { symbol, now = new Date(), maxFutureSkewMs = 30000 } = {}) {
  if (!report || report.symbol !== symbol || report.tradeAuthorization !== false) throw new AgentReportError("Invalid report identity or authority");
  for (const field of ["agentId", "agentVersion", "status"]) if (typeof report[field] !== "string" || !report[field].trim()) throw new AgentReportError(`Missing report ${field}`);
  for (const field of ["asOf", "generatedAt"]) {
    const time = new Date(report[field] ?? NaN).valueOf();
    if (!Number.isFinite(time) || time - now.valueOf() > maxFutureSkewMs) throw new AgentReportError(`Invalid/future report ${field}`);
  }
  for (const field of ["evidenceIds", "warnings", "uncertainty"]) if (!Array.isArray(report[field]) || report[field].some((value) => typeof value !== "string" || !value.trim())) throw new AgentReportError(`Invalid report ${field}`);
  return deepFreeze(structuredClone(report));
}

export { AgentReportError, createAgentReport, validateAgentReport };
