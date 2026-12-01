const SOURCE_HEALTH_STATES = Object.freeze({
  HEALTHY: "HEALTHY",
  DEGRADED: "DEGRADED",
  FAILED: "FAILED"
});

class SourceHealthError extends Error {
  constructor(message) {
    super(message);
    this.name = "SourceHealthError";
  }
}

function schemaSignature(records) {
  if (!Array.isArray(records) || records.length === 0) return null;
  const fields = new Set();
  for (const record of records.slice(0, 20)) {
    if (!record || typeof record !== "object" || Array.isArray(record)) continue;
    for (const field of Object.keys(record)) fields.add(field);
  }
  return [...fields].sort().join("|") || null;
}

function operationKey(sourceId, operation) {
  return `${sourceId}:${operation}`;
}

function initialState(sourceId, operation) {
  return {
    sourceId,
    operation,
    state: SOURCE_HEALTH_STATES.HEALTHY,
    firstObservedAt: null,
    lastObservedAt: null,
    lastSuccessAt: null,
    lastFailureAt: null,
    totalAttempts: 0,
    successCount: 0,
    failureCount: 0,
    successRate: null,
    consecutiveFailures: 0,
    emptyResponseCount: 0,
    consecutiveEmptyResponses: 0,
    latencyMs: { latest: null, average: null, maximum: null },
    schema: { baseline: null, latest: null, driftCount: 0, lastDriftAt: null },
    recoveryCount: 0,
    lastRecoveredAt: null,
    lastError: null
  };
}

function validateObservation(observation) {
  if (typeof observation?.sourceId !== "string" || observation.sourceId.length === 0) throw new SourceHealthError("sourceId is required");
  if (typeof observation?.operation !== "string" || observation.operation.length === 0) throw new SourceHealthError("operation is required");
  if (typeof observation?.success !== "boolean") throw new SourceHealthError("success must be boolean");
  if (!Number.isFinite(observation?.latencyMs) || observation.latencyMs < 0) throw new SourceHealthError("latencyMs must be a non-negative number");
  if (!Number.isSafeInteger(observation?.recordCount) || observation.recordCount < 0) throw new SourceHealthError("recordCount must be a non-negative integer");
}

class SourceHealthRegistry {
  constructor({ store = null, clock = () => new Date(), historyLimit = 1000, failureThreshold = 3, emptyThreshold = 3, latencyWarningMs = 10000 } = {}) {
    if (![historyLimit, failureThreshold, emptyThreshold, latencyWarningMs].every((value) => Number.isSafeInteger(value) && value > 0)) {
      throw new SourceHealthError("Source health limits must be positive integers");
    }
    this.store = store;
    this.clock = clock;
    this.historyLimit = historyLimit;
    this.failureThreshold = failureThreshold;
    this.emptyThreshold = emptyThreshold;
    this.latencyWarningMs = latencyWarningMs;
    const persisted = store?.read() ?? { version: 1, sources: {}, observations: [] };
    if (persisted?.version !== 1 || !persisted.sources || !Array.isArray(persisted.observations)) throw new SourceHealthError("Persisted source health state is invalid");
    this.state = structuredClone(persisted);
  }

  record({ sourceId, operation, success, latencyMs, recordCount = 0, records = [], error = null }) {
    validateObservation({ sourceId, operation, success, latencyMs, recordCount });
    const persisted = this.#read();
    const key = operationKey(sourceId, operation);
    const previous = persisted.sources[key] ?? initialState(sourceId, operation);
    const observedAt = this.clock().toISOString();
    const signature = success ? schemaSignature(records) : null;
    const schemaDrift = Boolean(signature && previous.schema.baseline && signature !== previous.schema.baseline);
    const recovered = success && previous.consecutiveFailures > 0;
    const totalAttempts = previous.totalAttempts + 1;
    const successCount = previous.successCount + (success ? 1 : 0);
    const emptyResponse = success && recordCount === 0;
    const average = previous.latencyMs.average === null
      ? latencyMs
      : ((previous.latencyMs.average * previous.totalAttempts) + latencyMs) / totalAttempts;
    const current = {
      ...previous,
      state: SOURCE_HEALTH_STATES.HEALTHY,
      firstObservedAt: previous.firstObservedAt ?? observedAt,
      lastObservedAt: observedAt,
      lastSuccessAt: success ? observedAt : previous.lastSuccessAt,
      lastFailureAt: success ? previous.lastFailureAt : observedAt,
      totalAttempts,
      successCount,
      failureCount: previous.failureCount + (success ? 0 : 1),
      successRate: successCount / totalAttempts,
      consecutiveFailures: success ? 0 : previous.consecutiveFailures + 1,
      emptyResponseCount: previous.emptyResponseCount + (emptyResponse ? 1 : 0),
      consecutiveEmptyResponses: emptyResponse ? previous.consecutiveEmptyResponses + 1 : 0,
      latencyMs: {
        latest: latencyMs,
        average,
        maximum: Math.max(previous.latencyMs.maximum ?? 0, latencyMs)
      },
      schema: {
        baseline: previous.schema.baseline ?? signature,
        latest: signature ?? previous.schema.latest,
        driftCount: previous.schema.driftCount + (schemaDrift ? 1 : 0),
        lastDriftAt: schemaDrift ? observedAt : previous.schema.lastDriftAt
      },
      recoveryCount: previous.recoveryCount + (recovered ? 1 : 0),
      lastRecoveredAt: recovered ? observedAt : previous.lastRecoveredAt,
      lastError: success ? null : String(error?.message ?? error ?? "unknown source failure")
    };
    if (current.consecutiveFailures >= this.failureThreshold) current.state = SOURCE_HEALTH_STATES.FAILED;
    else if (!success || current.consecutiveEmptyResponses >= this.emptyThreshold || schemaDrift || latencyMs >= this.latencyWarningMs) current.state = SOURCE_HEALTH_STATES.DEGRADED;
    const observation = {
      observedAt,
      sourceId,
      operation,
      success,
      recordCount,
      emptyResponse,
      latencyMs,
      schemaSignature: signature,
      schemaDrift,
      recovered,
      state: current.state,
      error: success ? null : current.lastError
    };
    const next = {
      version: 1,
      sources: { ...persisted.sources, [key]: current },
      observations: [...persisted.observations, observation].slice(-this.historyLimit)
    };
    this.state = structuredClone(next);
    this.store?.write(next);
    return structuredClone({ source: current, observation });
  }

  report() {
    const persisted = this.#read();
    const sources = Object.values(persisted.sources).sort((left, right) => operationKey(left.sourceId, left.operation).localeCompare(operationKey(right.sourceId, right.operation)));
    const failedCount = sources.filter((source) => source.state === SOURCE_HEALTH_STATES.FAILED).length;
    const degradedCount = sources.filter((source) => source.state === SOURCE_HEALTH_STATES.DEGRADED).length;
    return Object.freeze({
      generatedAt: this.clock().toISOString(),
      state: failedCount > 0 ? SOURCE_HEALTH_STATES.FAILED : degradedCount > 0 ? SOURCE_HEALTH_STATES.DEGRADED : SOURCE_HEALTH_STATES.HEALTHY,
      sourceCount: sources.length,
      healthyCount: sources.length - failedCount - degradedCount,
      degradedCount,
      failedCount,
      sources: structuredClone(sources),
      recentObservations: structuredClone(persisted.observations.slice(-50))
    });
  }

  runtimeDataSnapshot({ criticalOperations = ["market_snapshot"] } = {}) {
    if (!Array.isArray(criticalOperations) || criticalOperations.some((operation) => typeof operation !== "string" || operation.length === 0)) {
      throw new SourceHealthError("criticalOperations must be an array of operation names");
    }
    const report = this.report();
    const criticalSources = report.sources.filter((source) => criticalOperations.includes(source.operation));
    const healthyCriticalSources = criticalSources.filter((source) => source.state === SOURCE_HEALTH_STATES.HEALTHY);
    return Object.freeze({
      healthy: report.sourceCount > 0 && report.state === SOURCE_HEALTH_STATES.HEALTHY,
      criticalHealthy: healthyCriticalSources.length > 0,
      sourceHealthState: report.state,
      observedSourceCount: report.sourceCount,
      criticalSourceCount: criticalSources.length,
      healthyCriticalSourceCount: healthyCriticalSources.length,
      degradedSourceCount: report.degradedCount,
      failedSourceCount: report.failedCount
    });
  }

  #read() {
    return this.store ? this.store.read() : structuredClone(this.state);
  }
}

export { SOURCE_HEALTH_STATES, SourceHealthError, SourceHealthRegistry, operationKey, schemaSignature };
