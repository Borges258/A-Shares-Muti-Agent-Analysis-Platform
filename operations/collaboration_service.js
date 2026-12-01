import { JsonFileStore } from "../storage/json_file_store.js";
import { hashSnapshot } from "../storage/snapshot_integrity.js";
import { collaborationInput, runLocalCollaboration, runModelCollaboration, verifyCollaboration } from "../agents/collaboration.js";
import { ModelRouter } from "../agents/model_router.js";
import { LlmBudget } from "../agents/llm_budget.js";
import { routeFingerprint } from "../config/model_settings.js";
import { researchInput } from "./research_input.js";
import { withWorkspaceLock } from "./workspace_lock.js";

const active = new Set();
class CollaborationError extends Error { constructor(code) { super(code); this.code = code; } }
const fail = code => { throw new CollaborationError(code); };
function stateHash(record) { const { integrityHash, ...body } = record; return hashSnapshot(body); }
function verifyRecord(record) {
  if (!record || record.version !== 1 || !/^[a-f0-9]{64}$/u.test(record.sessionId || "") || stateHash(record) !== record.integrityHash || !Array.isArray(record.events)) return false;
  let prior = null;
  for (const event of record.events) {
    const { hash, ...body } = event;
    if (event.previousHash !== prior || hashSnapshot(body) !== hash) return false;
    prior = hash;
  }
  return !record.result || verifyCollaboration(record.result);
}
class CollaborationService {
  constructor({ runtimeFactory, clock = () => new Date(), quoteProvider = () => null, fetchImpl = globalThis.fetch, router = null }) {
    Object.assign(this, { runtimeFactory, clock, quoteProvider, fetchImpl, router });
  }
  store(rt) { return new JsonFileStore(rt.config.collaborationsFile, { defaultValue: { version: 1, items: [] } }); }
  read(rt = this.runtimeFactory()) {
    const value = this.store(rt).read();
    if (value?.version !== 1 || !Array.isArray(value.items) || value.items.some(r => !verifyRecord(r))) fail("COLLABORATION_STORE_INVALID");
    return value;
  }
  present(record) { return record.status === "RUNNING" && !active.has(record.sessionId) ? { ...record, status: "INTERRUPTED", interrupted: true } : record; }
  list(symbol) { return this.read().items.filter(r => !symbol || r.symbol === symbol).map(r => this.present(r)); }
  get(id) { if (!/^[a-f0-9]{64}$/u.test(id || "")) fail("COLLABORATION_INPUT"); const result = this.read().items.find(r => r.sessionId === id); if (!result) fail("COLLABORATION_NOT_FOUND"); return this.present(result); }
  verify(id) { this.get(id); return verifyRecord(this.read().items.find(r => r.sessionId === id)); }
  validate(input) {
    if (!input || Object.keys(input).some(k => !["kind", "symbol", "useLlm", "confirm", "policy", "maxRounds"].includes(k)) || input.confirm !== true || !/^\d{6}$/u.test(input.symbol || "")
      || typeof input.useLlm !== "boolean" || !["strict", "relaxed"].includes(input.policy || "strict") || !Number.isSafeInteger(input.maxRounds ?? 3) || (input.maxRounds ?? 3) < 2 || (input.maxRounds ?? 3) > 3) fail("COLLABORATION_INPUT");
  }
  async run(input, stage = () => {}, signal) {
    this.validate(input);
    const first = this.runtimeFactory();
    return withWorkspaceLock(first.config.storageDirectory, async () => {
      const rt = this.runtimeFactory(), captured = researchInput({ runtime: rt, symbol: input.symbol, clock: this.clock, quoteProvider: this.quoteProvider });
      if (input.useLlm && (!rt.config.llm.enabled || captured.metadata.quoteStale || captured.metadata.quoteUnavailable || !captured.metadata.barsValid || !captured.snapshot.rows.length)) fail("COLLABORATION_UNAVAILABLE");
      const analysis = rt.multiAgent.analyzeSymbol({ symbol: input.symbol, snapshot: captured.snapshot, evidence: rt.evidence.list(), strategies: rt.strategies.list(), barsBySymbol: { [input.symbol]: captured.bars } }, { persist: false, collaborative: false });
      const material = collaborationInput(analysis), policy = input.policy || "strict", maxRounds = input.maxRounds ?? 3;
      // Capture time alone must not make a repeated click pay again.
      const routing = input.useLlm ? Object.fromEntries(["fundamental", "fact", "strategy"].map(t => [t, routeFingerprint(rt.config.llm, t)])) : null;
      const stable = { ...material, asOf: null, analysisInputHash: null,
        reports: material.reports.map(({ generatedAt, asOf, ...r }) => r) };
      const sessionId = hashSnapshot({ version: 1, input: stable, policy, maxRounds, useLlm: input.useLlm, routing });
      const saved = this.read(rt), old = saved.items.find(r => r.sessionId === sessionId);
      if (old) return { ...this.present(old), reused: true };
      const record = { version: 1, sessionId, symbol: input.symbol, createdAt: this.clock().toISOString(), status: "RUNNING", useLlm: input.useLlm,
        policy, maxRounds, modelConfigurationRevision: rt.config.llm.revision || 0, routing, inputHash: hashSnapshot(material), inputSnapshot: material,
        events: [], rounds: [], modelCalls: [], result: null, tradeAuthorization: false };
      const persist = (type, detail = {}) => {
        const event = { index: record.events.length + 1, type, at: this.clock().toISOString(), previousHash: record.events.at(-1)?.hash || null, detail };
        record.events.push({ ...event, hash: hashSnapshot(event) }); record.integrityHash = stateHash(record);
        this.store(rt).write({ version: 1, items: [record, ...saved.items].slice(0, 100) });
      };
      active.add(sessionId);
      try {
        persist("SESSION_STARTED", { inputHash: record.inputHash, policy, maxRounds, useLlm: input.useLlm });
        if (signal?.aborted) fail("COLLABORATION_CANCELLED");
        if (input.useLlm) {
          // This explicit workflow has three primary requests, with no paid retry/fallback.
          const routes = Object.fromEntries(Object.entries(rt.config.llm.routes).map(([t, r]) => [t, { provider: r.provider, model: r.model }]));
          const router = this.router || new ModelRouter({ config: { ...rt.config.llm, routes }, fetchImpl: this.fetchImpl,
            budget: new LlmBudget({ store: new JsonFileStore(rt.config.llmBudgetFile, { defaultValue: { version: 1, days: {} } }), clock: this.clock,
              maxCalls: rt.config.llm.maxDailyCalls, maxReservedTokens: rt.config.llm.maxDailyReservedTokens, unlimited: rt.config.llm.unlimited }) });
          record.result = await runModelCollaboration(material, { router, policy, maxRounds, maxInputBytes: rt.config.llm.maxInputBytes, signal,
            checkpoint: async event => {
              record.rounds = event.rounds; record.modelCalls = event.modelCalls;
              persist(event.type, { task: event.task || null, number: event.number || null, roundHash: event.rounds.at(-1)?.hash || null,
                model: event.modelCalls.at(-1) || null, draft: event.draft || null });
              stage(event.type === "ROUND_COMPLETED" ? `第${event.number}轮复核完成，已保存疑点与规则判定` : `${({ fundamental: "财报分析师", fact: "事实核验员", strategy: "策略评估员" })[event.task]}${event.type === "MODEL_RESERVED" ? "正在分析" : "本次结果已保存"}；不循环重试`);
            } });
        } else {
          stage("正在逐项核查来源并修订七位专家的研究条件（不调用模型）");
          record.result = runLocalCollaboration(material, { policy, maxRounds });
          for (const round of record.result.rounds) { record.rounds.push(round); persist("ROUND_COMPLETED", { number: round.number, roundHash: round.hash }); }
        }
        if (signal?.aborted) fail("COLLABORATION_CANCELLED");
        record.status = record.result.modelCalls.some(c => c.status !== "COMPLETE") || record.result.finalReport.unresolved.length || ["NO_MATERIALS", "NO_SUPPORTED_CLAIMS"].includes(record.result.stopReason) ? "PARTIAL" : "COMPLETE";
        record.completedAt = this.clock().toISOString(); persist("SESSION_COMPLETED", { resultHash: record.result.hash, status: record.status });
        rt.audit.append({ eventType: "DOMAIN_COLLABORATION_COMPLETED", actorRole: "SYSTEM_OPERATOR", entityType: "COLLABORATION", entityId: sessionId,
          payload: { status: record.status, rounds: record.result.rounds.length, useLlm: input.useLlm, tradeAuthorization: false } });
        return cloneRecord(record);
      } catch (error) {
        record.status = error.code === "COLLABORATION_CANCELLED" ? "CANCELLED" : "FAILED"; record.completedAt = this.clock().toISOString();
        persist(record.status, { reason: error.code === "COLLABORATION_CANCELLED" ? "已停止后续协作，已发出请求可能计费" : "协作中断，已有记录保留，不自动重发模型请求" });
        return cloneRecord(record);
      } finally { active.delete(sessionId); }
    });
  }
}
const cloneRecord = record => structuredClone(record);
export { CollaborationService, CollaborationError, verifyRecord };
