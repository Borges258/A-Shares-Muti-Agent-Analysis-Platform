import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { createLocalRuntime } from "./local_runtime.js";
import { JsonFileStore } from "../storage/json_file_store.js";
import { withWorkspaceLock } from "./workspace_lock.js";
import { replayAnalysis } from "../agents/replay.js";
import { runLocalWorkflow } from "./local_workflow.js";
import { createCollectionService } from "./collection_service.js";
import { CollectionError } from "../data/bounded_fetch.js";
import { BusinessPipeline } from "./business_pipeline.js";
import { BusinessScheduler } from "./business_scheduler.js";
import { ForecastService } from "./forecast_service.js";
import { ModelConfigurationService } from "./model_configuration_service.js";
import { ModelSettingsError } from "../config/model_settings.js";
import { loadRuntimeConfig } from "../config/runtime_config.js";
import { QuoteService, QuoteError, symbolsInput } from "./quote_service.js";
import { IndexService } from "./index_service.js";
import { researchInput } from "./research_input.js";
import { ProductStore } from "../storage/product_store.js";
import { loadBusinessConfig } from "../config/business_config.js";
import { PaperAccountService, PaperAccountError } from "./paper_account_service.js";
import { PriceAlertService } from "./price_alert_service.js";
import { ResearchAssistant } from "./research_assistant.js";
import { CollaborationService, CollaborationError } from "./collaboration_service.js";
import { AutoResearchService } from "./auto_research_service.js";
import { forecastSummary, latestForecasts } from "./forecast_presentation.js";

const AGENT_NAMES = {
  MARKET_ANALYSIS_AGENT: "行情观察员", FUNDAMENTAL_ANALYSIS_AGENT: "财报分析师",
  DISCLOSURE_ANALYSIS_AGENT: "公告解读员", NEWS_ANALYSIS_AGENT: "新闻情报员",
  FACT_VERIFICATION_AGENT: "事实核验员", QUANT_ANALYSIS_AGENT: "量化研究员",
  STRATEGY_ASSESSMENT_AGENT: "策略评估员"
};
const STATUS_NAMES = { READY: "资料就绪", NO_DATA: "暂无资料", STALE: "资料待更新", PENDING_VERIFICATION: "待核验",
  LIMITED_VERIFICATION: "部分核验", INSUFFICIENT_DATA: "资料不足", ERROR: "分析暂不可用", OBSERVE: "保持观察",
  READY_FOR_FORMAL_ADMISSION: "待独立审核", COMPLETE: "已完成", PARTIAL: "部分完成", BLOCKED: "条件不足", FAILED: "未完成",
  PASS: "检查通过", INFO: "提示", PENDING: "待完善", VERIFIED: "已核验", REJECTED: "未通过", DISCOVERED: "新发现" };
const DISCLAIMER = "AI分析仅供参考，不构成绝对投资收益保证";
const ASSETS = { "/": ["index.html", "text/html"], "/app.js": ["app.js", "text/javascript"], "/styles.css": ["styles.css", "text/css"], "/chart.js": ["chart.js", "text/javascript"], "/model-settings.js": ["model_settings.js", "text/javascript"], "/paper-trading.js": ["paper_trading.js", "text/javascript"], "/collaboration.js": ["collaboration.js", "text/javascript"] };
const API_ERROR = { INPUT: [400, "请检查输入内容后重试"], NOT_FOUND: [404, "暂未找到这条记录"], FORBIDDEN: [403, "请在本机工作台内操作"], BUSY: [409, "已有研究任务正在运行，请稍后再试"], CONFLICT: [409, "配置已更新，请重新读取后再保存"], CONFIG_INPUT: [400, "请检查配置：使用公开HTTPS地址、完整模型名称，并为每位专家选择已有提供商和模型"], KEY_REQUIRED: [400, "更换接口地址时请重新输入该提供商的密钥，防止把旧密钥发往新地址"], DIAGNOSTIC_LIMIT: [429, "已达到连接诊断次数限制，请稍后再试"], CONFIG_UNAVAILABLE: [422, "请先保存完整的提供商配置，再确认联网操作"], UNAVAILABLE: [422, "该功能尚未开通，目前仅支持本地研究"], INTERNAL: [503, "本地资料暂时不可用，请稍后重试"] };
class WebError extends Error { constructor(code) { super(code); this.code = code; } }
const label = (status) => STATUS_NAMES[status] ?? "待审核";
const select = (obj, keys) => Object.fromEntries(keys.map((key) => [key, obj?.[key] ?? null]));
const finite = (value) => Number.isFinite(value) ? value : null;
function sourceUrl(value) { try { const u = new URL(value); return ["http:", "https:"].includes(u.protocol) && !u.username && !u.password ? u.href : null; } catch { return null; } }

// Local phonetic initials only; no online search service or external dictionary.
function initials(name) {
  const normalized = String(name).replace(/银行/gu, "银H").replace(/重庆/gu, "C庆").replace(/长江/gu, "C江").replace(/长沙/gu, "C沙").replace(/长城/gu, "C城");
  const bounds = "阿八嚓搭蛾发噶哈击喀垃妈拿哦啪期然撒塌挖昔压匝";
  const letters = "ABCDEFGHJKLMNOPQRSTWXYZ";
  const compare = new Intl.Collator("zh-CN").compare;
  return [...normalized].map((char) => {
    if (!/[\u4e00-\u9fff]/u.test(char)) return char;
    let i = bounds.length - 1;
    while (i > 0 && compare(char, bounds[i]) < 0) i -= 1;
    return letters[i];
  }).join("").toLowerCase();
}
function paginate(items, params) {
  const page = Number(params.get("page") ?? 1), pageSize = Number(params.get("pageSize") ?? 20);
  if (!Number.isSafeInteger(page) || page < 1 || !Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > 100) throw new WebError("INPUT");
  return { items: items.slice((page - 1) * pageSize, page * pageSize), page, pageSize, total: items.length };
}
function evidenceDto(record) {
  let content = String(record.content ?? "").slice(0, 16000);
  if (record.sourceType === "MARKET_SNAPSHOT" || /^[\s]*[\[{]/u.test(content)) content = "本地结构化资料，需在对应行情或研究面板查看；此处不展示原始报文。";
  return { ...select(record, ["evidenceId", "symbol", "sourceId", "sourceType", "publishedAt", "collectedAt", "status"]),
    title: record.title ?? record.metadata?.title ?? (record.sourceType === "MARKET_SNAPSHOT" ? "本地行情证据" : content.slice(0, 100) || "本地证据记录"), content,
    url: sourceUrl(record.canonicalUrl ?? record.url ?? record.sourceUrl), statusLabel: label(record.status),
    verificationScope: record.verification?.verificationScope ?? null, disclaimer: DISCLAIMER };
}
function analysisDto(record, detail = false) {
  const base = { ...select(record, ["analysisId", "symbol", "generatedAt", "status"]), statusLabel: label(record.status),
    marketAsOf: record.inputSnapshot?.snapshot?.rows?.[0]?.marketTimestamp || null,
    tradeAuthorization: false, disclaimer: DISCLAIMER, blockersCount: record.blockers?.length ?? 0 };
  if (!detail) return base;
  return { ...base, coverage: record.synthesis?.sourceCoverage ?? {},
    summary: record.status === "OBSERVE" ? "现有资料尚不足以形成可执行建议，请先完成证据核验与独立风控审核。" : "研究资料已汇总，仍需完成独立风控和正式授权；当前不可下单。",
    reports: (record.reports ?? []).map((report) => ({ ...select(report, ["agentId", "status", "asOf", "generatedAt", "evidenceIds"]),
      name: AGENT_NAMES[report.agentId] ?? "研究专员", statusLabel: label(report.status),
      summary: agentSummary(report), availableFields: report.agentId === "FUNDAMENTAL_ANALYSIS_AGENT" ? record.synthesis?.latestFinancials ?? null : null,
      disclaimer: DISCLAIMER })),
    llmSummary: record.llmResearch?.status === "AVAILABLE" ? record.llmResearch.content : null,
    llmUnavailable: record.llmResearch?.status === "UNAVAILABLE", collaboration: record.collaboration || null, nextStep: "补齐资料与核验，通过七道准入检查后再申请独立审核" };
}
function agentSummary(report) {
  if (report.status === "ERROR") return "本次分析未完成，可稍后重新运行本地研究。";
  if (report.status === "NO_DATA") return "本地尚无相关资料，暂不作结论。";
  const f = report.facts ?? {};
  if (report.agentId === "MARKET_ANALYSIS_AGENT") return `本地行情记录${f.name ? `：${f.name}` : ""}。${report.status === "STALE" ? "数据已过期或时点待核对，不代表实时价格。" : "仅供行情观察，不是买卖指令。"}`;
  if (report.agentId === "FUNDAMENTAL_ANALYSIS_AGENT") return "已整理本地财务资料；报告存在性核验不等同于财务数值核验，请关注资料完整度。";
  if (report.agentId === "QUANT_ANALYSIS_AGENT") return "历史价格与成交量仅作描述性研究，尚无经校准的收益预测。";
  if (report.agentId === "STRATEGY_ASSESSMENT_AGENT") return "策略适配仍需验证，不能据此直接授权交易。";
  if (report.agentId === "FACT_VERIFICATION_AGENT") return "核对信源与证据状态，缺失、冲突或过期资料不会自动放行。";
  return `已整理相关${report.agentId === "NEWS_ANALYSIS_AGENT" ? "新闻" : "公告"}资料，结论以已核验证据为准，未核验内容保持观察。`;
}

function createWebServer({ projectRoot = process.cwd(), env = process.env, clock = () => new Date(), runtimeFactory = createLocalRuntime, collectionFactory = createCollectionService,
  businessFactory = (options) => new BusinessPipeline(options), forecastFactory = (options) => new ForecastService(options),
  modelConfigurationFactory = (options) => new ModelConfigurationService(options), quoteFactory = (options) => new QuoteService(options),
  indexFactory = (options) => new IndexService(options), paperFactory = (options) => new PaperAccountService(options),
  assistantFactory = options => new ResearchAssistant(options), collaborationFactory = options => new CollaborationService(options) } = {}) {
  const token = randomUUID(), jobs = new Map();
  const cancellations = new Map();
  const product = new ProductStore(loadRuntimeConfig({ projectRoot, env }).productDatabaseFile);
  for (const job of product.recoverJobs(clock().toISOString()).reverse()) jobs.set(job.jobId, job);
  const durableJob = (value) => {
    product.saveJob(value);
    if (jobs.size >= 100) jobs.delete(jobs.keys().next().value);
    return new Proxy(value, { set(target, key, next) {
      target[key] = next;
      if (target.persistenceError) { target.status = "FAILED"; target.stage = "任务记录保存失败，请核对已有结果，勿重复提交"; return true; }
      try { product.saveJob(target); } catch { target.persistenceError = true; target.status = "FAILED"; target.stage = "任务记录保存失败，请核对已有结果，勿重复提交"; }
      return true;
    } });
  };
  const jobStage = (job, stage) => {
    job.stage = stage;
    if (job.persistenceError) throw new Error("Job persistence failed; no further work allowed");
  };
  let activeJob = null;
  const runtime = () => runtimeFactory({ projectRoot, env, clock });
  const quoteProvider = (symbol) => quoteService?.packet(symbol) || null;
  const readyForecast = options => forecastFactory({ ...options, refreshResearchInput: symbol => loadRuntimeConfig({ projectRoot, env }).quotes.networkEnabled ? quotes().prepareResearch([symbol]) : undefined });
  const business = () => businessFactory({ runtimeFactory: runtime, clock, collectionFactory, forecastFactory: readyForecast, quoteProvider });
  const forecasts = () => readyForecast({ runtimeFactory: runtime, clock, quoteProvider });
  const models = (readOnly = false) => modelConfigurationFactory({ runtimeFactory: readOnly ? () => ({ config: loadRuntimeConfig({ projectRoot, env }) }) : runtime, clock });
  const collaborations = (readOnly = false) => collaborationFactory({ runtimeFactory: readOnly ? () => ({ config: loadRuntimeConfig({ projectRoot, env }) }) : runtime, clock, quoteProvider });
  let quoteService;
  const quotes = () => quoteService ??= quoteFactory({ configFactory: () => loadRuntimeConfig({ projectRoot, env }), clock });
  let indexService;
  const indices = () => indexService ??= indexFactory({ configFactory: () => loadRuntimeConfig({ projectRoot, env }), clock });
  const safeIndices = () => { try { return indices().snapshot(); } catch { return { items: [], unavailable: true }; } };
  const refreshIndices = async () => { await indices().refresh(); quoteService?.emit(); };
  const autoResearch = new AutoResearchService({ runtimeFactory: runtime, collectionFactory, clock });
  const paper = paperFactory({ configFactory: () => loadRuntimeConfig({ projectRoot, env }), quoteProvider: symbol => quotes().packet(symbol),
    refreshQuotes: symbols => quotes().refresh(symbols), clock, isBusy: () => Boolean(activeJob) || assistant.running,
    forecastProvider: (symbol, stage) => forecasts().generate({ symbol, useLlm: true }, stage),
    prepareResearch: (symbol, settings, stage) => autoResearch.prepare(symbol, settings, stage) });
  const priceAlerts = new PriceAlertService({ configFactory: () => loadRuntimeConfig({ projectRoot, env }), quoteProvider: symbol => quotes().packet(symbol), refreshQuotes: symbols => quotes().refresh(symbols), paper, clock });
  const assistant = assistantFactory({ runtimeFactory: () => ({ config: loadRuntimeConfig({ projectRoot, env }) }), quoteProvider: symbol => quotes().packet(symbol), clock });
  const serviceSettings = () => {
    const c = loadRuntimeConfig({ projectRoot, env }), b = c.business;
    return product.settings("services", { quoteNetworkEnabled: c.quotes.networkEnabled, collectionNetworkEnabled: c.collection.networkEnabled,
      enabled: b.enabled, symbols: b.symbols, autoLlm: b.autoLlm, autoSearch: b.autoSearch,
      marketIntervalMin: b.marketIntervalMs / 60000, newsIntervalMin: b.newsIntervalMs / 60000, financialIntervalMin: b.financialIntervalMs / 60000 });
  };
  const quoteTickets = new Map(), quoteStreams = new Set();
  const enqueuePipeline = (input) => {
    if (activeJob || paper.running) throw new WebError("BUSY");
    const pipeline = business(); pipeline.validate(input);
    if (jobs.size >= 100) jobs.delete(jobs.keys().next().value);
    const job = durableJob({ jobId: randomUUID(), kind: "pipeline", symbol: input.symbol, status: "QUEUED", stage: "等待完整投研流程", createdAt: clock().toISOString() });
    const controller = new AbortController(); cancellations.set(job.jobId, controller);
    jobs.set(job.jobId, job); activeJob = job.jobId;
    let done;
    const completion = new Promise((resolve) => { done = resolve; });
    setImmediate(async () => {
      job.status = "RUNNING";
      try {
        jobStage(job, "正在准备投研资料");
        job.result = await pipeline.run(input, (stage) => jobStage(job, stage), controller.signal);
        job.status = job.result.status === "COMPLETE" ? "SUCCEEDED" : job.result.status === "PARTIAL" ? "PARTIAL" : "FAILED";
        job.stage = job.status === "SUCCEEDED" ? "投研流程结束，预测和到期回看已保存；未提交订单" : "投研流程部分未完成，请查看资料条件与风险提示；未提交订单";
        if (job.result.status === "CANCELLED") { job.status = "CANCELLED"; job.stage = "已停止后续研究，已取得的资料和当前请求结果保留"; }
      } catch { job.status = "FAILED"; job.stage = "投研流程未完成，请检查资料或正在运行的任务；不会自动重试付费调用"; }
      finally { job.completedAt = clock().toISOString(); activeJob = null; cancellations.delete(job.jobId); done(job.result || { status: "FAILED" }); }
    });
    return { job, completion };
  };
  const scheduler = new BusinessScheduler({ runtimeFactory: () => ({ config: loadRuntimeConfig({ projectRoot, env }) }), clock, isBusy: () => Boolean(activeJob) || paper.running || assistant.running, execute: (input) => enqueuePipeline(input).completion });
  // Read-only HTTP projections must not construct the entire research/execution runtime.
  // Cache by file identity; writes and business operations keep their original fresh-runtime path.
  const readCache = new Map();
  const read = (file, fallback) => {
    const stat = fs.existsSync(file) ? fs.statSync(file) : null;
    const identity = stat ? `${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}` : "missing";
    const saved = readCache.get(file);
    if (saved?.identity === identity) return saved.value;
    const value = stat ? JSON.parse(fs.readFileSync(file, "utf8")) : structuredClone(fallback);
    readCache.set(file, { identity, value }); return value;
  };
  const array = (file) => { const value = read(file, []); if (!Array.isArray(value)) throw new WebError("INTERNAL"); return value; };
  const predictionMap = config => {
    const saved = read(config.forecastsFile, { version: 1, items: [] });
    if (saved?.version !== 1 || !Array.isArray(saved.items)) throw new WebError("INTERNAL");
    return latestForecasts(saved.items);
  };
  const readRuntime = () => {
    const config = loadRuntimeConfig({ projectRoot, env });
    const broker = () => { const value = read(config.brokerFile, { positions: [], orders: [] }); if (!Array.isArray(value.positions) || !Array.isArray(value.orders)) throw new WebError("INTERNAL"); return value; };
    return { config, marketSnapshotStore: { read: () => read(config.marketSnapshotFile, null) }, analysisStore: { read: () => array(config.analysisFile) },
      evidence: { list: () => array(config.evidenceFile) }, opportunities: { list: () => array(config.opportunityFile) },
      broker: { listPositions: () => broker().positions, listOrders: () => broker().orders }, strategies: { list: () => array(config.strategyFile) },
      incidentStore: { read: () => array(config.incidentFile) }, researchCycleStore: { read: () => array(config.researchCycleFile) } };
  };
  const server = http.createServer(async (req, res) => {
    const requestId = randomUUID();
    const send = (code, data) => { res.writeHead(code, { "content-type": "application/json; charset=utf-8" }); res.end(JSON.stringify(data)); };
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Content-Security-Policy", "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; font-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'");
    try {
      const port = server.address()?.port;
      const hosts = [`127.0.0.1:${port}`, `localhost:${port}`];
      if (!hosts.includes(req.headers.host) || (req.headers.origin && !hosts.map((h) => `http://${h}`).includes(req.headers.origin)) || req.headers["sec-fetch-site"] === "cross-site") throw new WebError("FORBIDDEN");
      const url = new URL(req.url, `http://${req.headers.host}`);
      if (req.method === "GET" && Object.hasOwn(ASSETS, url.pathname)) {
        const [file, type] = ASSETS[url.pathname];
        res.writeHead(200, { "content-type": `${type}; charset=utf-8` });
        res.end(fs.readFileSync(path.join(projectRoot, "web", file))); return;
      }
      if (!url.pathname.startsWith("/api/v1/")) throw new WebError("NOT_FOUND");
      let body;
      if (req.method === "POST") {
        if (req.headers["x-workspace-token"] !== token) throw new WebError("FORBIDDEN");
        if (!req.headers["content-type"]?.startsWith("application/json")) throw new WebError("INPUT");
        let raw = "";
        const bodyLimit = url.pathname === "/api/v1/llm/config" ? 131072 : 4096;
        for await (const chunk of req) { raw += chunk; if (Buffer.byteLength(raw) > bodyLimit) throw new WebError("INPUT"); }
        try { body = JSON.parse(raw); } catch { throw new WebError("INPUT"); }
        if (!body || typeof body !== "object" || Array.isArray(body)) throw new WebError("INPUT");
      } else if (req.method !== "GET") throw new WebError("NOT_FOUND");
      const route = url.pathname.slice(7), params = url.searchParams;
      let data, code = 200;
      if (route === "/quotes/stream" && req.method === "GET") {
        const ticket = quoteTickets.get(params.get("ticket"));
        if (!ticket || ticket.expires < clock().valueOf()) throw new WebError("FORBIDDEN");
        res.setHeader("content-type", "text/event-stream; charset=utf-8");
        res.setHeader("connection", "keep-alive"); res.setHeader("X-Accel-Buffering", "no");
        let detach, heartbeat, blockedSince = 0;
        const close = () => { detach?.(); clearInterval(heartbeat); quoteStreams.delete(close); if (!res.destroyed) res.end(); };
        res.on("close", close);
        try {
          detach = quotes().subscribe(ticket.symbols, (value) => {
            if (blockedSince || res.destroyed || res.writableEnded) return;
            if (!res.write(`event: quotes\ndata: ${JSON.stringify({ ...value, indices: safeIndices() })}\n\n`)) {
              blockedSince = Date.now();
              res.once("drain", () => { blockedSince = 0; });
            }
            if (res.writableLength > 1048576) close();
          });
          if (res.writableEnded || res.destroyed) { detach(); return; }
          quoteStreams.add(close);
          void refreshIndices().catch(() => {});
          heartbeat = setInterval(() => {
            if (quotes().status().marketSession) void refreshIndices().catch(() => {});
            if (blockedSince) { if (Date.now() - blockedSince >= 30000) close(); return; }
            if (!res.write(": heartbeat\n\n")) { blockedSince = Date.now(); res.once("drain", () => { blockedSince = 0; }); }
          }, 15000); heartbeat.unref?.();
          res.flushHeaders();
        } catch (error) { res.removeListener("close", close); throw error; }
        return;
      }
      if (route.startsWith("/quotes/")) {
        if (req.method === "POST" && ["/quotes/ticket", "/quotes/refresh"].includes(route)) {
          if (Object.keys(body).some((k) => k !== "symbols")) throw new WebError("INPUT");
          symbolsInput(body.symbols);
          if (route === "/quotes/refresh") data = await quotes().refresh(body.symbols);
          else {
            quotes().validateSubscription(body.symbols);
            for (const [id, item] of quoteTickets) if (item.expires < clock().valueOf()) quoteTickets.delete(id);
            if (quoteTickets.size >= 32) quoteTickets.delete(quoteTickets.keys().next().value);
            const id = randomUUID(); quoteTickets.set(id, { symbols: body.symbols, expires: clock().valueOf() + 600000 });
            data = { ticket: id };
          }
        } else if (req.method === "GET" && route === "/quotes/status") data = quotes().status();
        else if (req.method === "GET" && route === "/quotes/snapshot") data = quotes().snapshot((params.get("symbols") || "").split(","));
        else throw new WebError("NOT_FOUND");
        send(200, { data, meta: { requestId, dataMode: "polling-snapshot", generatedAt: clock().toISOString() } }); return;
      }
      if (req.method === "POST") {
        if (route.startsWith("/paper/")) {
          if (route === "/paper/initialize") {
            if (Object.keys(body).some(k => !["initialCash", "confirm"].includes(k))) throw new WebError("INPUT");
            data = paper.initialize(body);
          } else if (route === "/paper/settings") data = paper.configure(body);
          else if (route === "/paper/pause") { if (Object.keys(body).length) throw new WebError("INPUT"); data = paper.pause(); priceAlerts.pauseTrading(); }
          else if (route === "/paper/orders") data = paper.execute(body);
          else if (route === "/paper/reconcile") { if (Object.keys(body).length) throw new WebError("INPUT"); data = paper.reconcile(); }
          else if (route === "/paper/cancel") { if (Object.keys(body).some(k => !["orderId", "confirm"].includes(k))) throw new WebError("INPUT"); data = paper.cancel(body); }
          else if (route === "/paper/refresh" || route === "/paper/run") {
            if (body.confirm !== true || Object.keys(body).length !== 1) throw new WebError("INPUT");
            if (activeJob || paper.running) throw new WebError("BUSY");
            const job = durableJob({ jobId: randomUUID(), kind: route === "/paper/run" ? "paper-auto" : "paper-refresh", status: "QUEUED", stage: "等待模拟账户处理", createdAt: clock().toISOString() });
            jobs.set(job.jobId, job); activeJob = job.jobId;
            setImmediate(async () => {
              job.status = "RUNNING";
              try { jobStage(job, "正在更新模拟行情与账户"); job.result = route === "/paper/run" ? await paper.cycle({ confirm: true }, stage => jobStage(job, stage)) : await paper.refresh();
                job.status = job.result.results?.some(r => ["FAILED", "BLOCKED"].includes(r.status)) ? "PARTIAL" : "SUCCEEDED"; job.stage = "模拟流程结束，请查看成交及决策依据；未提交真实订单";
              } catch (e) { job.status = "FAILED"; job.stage = e instanceof PaperAccountError ? e.message : "模拟流程未完成，请核对已有记录"; }
              finally { job.completedAt = clock().toISOString(); activeJob = null; }
            }); send(202, { data: job }); return;
          } else throw new WebError("NOT_FOUND");
          send(200, { data }); return;
        }
        if (route === "/price-alerts" || route === "/price-alerts/cancel") {
          if (route.endsWith("/cancel") && Object.keys(body).some(k => !["alertId", "confirm"].includes(k))) throw new WebError("INPUT");
          data = route.endsWith("/cancel") ? priceAlerts.cancel(body) : priceAlerts.create(body); send(200, { data }); return;
        }
        if (route === "/llm/presets") {
          if (Object.keys(body).some(k => !["revision", "key", "routes", "confirm"].includes(k)) || body.confirm !== true || !Number.isSafeInteger(body.revision) || !["quick", "deep", "balanced"].includes(body.key)
            || !body.routes || Array.isArray(body.routes) || typeof body.routes !== "object") throw new WebError("INPUT");
          const m = models(true).get(), tasks = m.roles.map(r => r.task);
          if (Object.keys(body.routes).length !== tasks.length || Object.keys(body.routes).some(k => !tasks.includes(k))) throw new WebError("INPUT");
          const valid = r => r && typeof r === "object" && m.providers.some(p => p.id === r.provider && p.models.includes(r.model));
          for (const r of Object.values(body.routes)) if (!valid(r) || Object.keys(r).some(k => !["provider", "model", "fallback"].includes(k)) || r.fallback && (!valid(r.fallback) || Object.keys(r.fallback).some(k => !["provider", "model"].includes(k)))) throw new WebError("INPUT");
          const saved = product.settings("model-presets", { items: {} });
          data = product.saveSettings("model-presets", { items: { ...saved.items, [body.key]: { routes: body.routes, updatedAt: clock().toISOString() } } }, body.revision);
          send(200, { data }); return;
        }
        if (route === "/chat/ask") {
          if (Object.keys(body).some(k => !["symbol", "question", "requestId", "confirm"].includes(k)) || body.confirm !== true || !/^\d{6}$/u.test(body.symbol || "") || typeof body.question !== "string" || !body.question.trim() || body.question.length > 2000
            || typeof body.requestId !== "string" || !/^[a-zA-Z0-9_-]{8,100}$/u.test(body.requestId)) throw new WebError("INPUT");
          if (activeJob || paper.running || assistant.running) throw new WebError("BUSY");
          const job = durableJob({ jobId: randomUUID(), kind: "chat", symbol: body.symbol, status: "QUEUED", stage: "等待投资助手回答", createdAt: clock().toISOString() });
          jobs.set(job.jobId, job); activeJob = job.jobId;
          setImmediate(async () => { job.status = "RUNNING";
            try { job.result = await assistant.ask(body, stage => jobStage(job, stage)); job.status = job.result.status === "COMPLETE" ? "SUCCEEDED" : "FAILED"; job.stage = job.status === "SUCCEEDED" ? "投资助手回答已保存，未执行交易" : "本次问答未完成，未重复请求付费模型"; }
            catch (e) { job.status = "FAILED"; job.stage = e instanceof PaperAccountError ? e.message : "本次问答未完成，请稍后核对记录"; }
            finally { job.completedAt = clock().toISOString(); activeJob = null; }
          }); send(202, { data: job }); return;
        }
        if (/^\/jobs\/[^/]+\/cancel$/u.test(route)) {
          if (Object.keys(body).length) throw new WebError("INPUT");
          const id = route.split("/")[2], job = jobs.get(id);
          if (!job) throw new WebError("NOT_FOUND");
          if (cancellations.has(id)) { job.cancelRequestedAt = clock().toISOString(); job.stage = "已请求停止，当前请求结束后不再启动后续阶段；已产生费用无法撤销"; cancellations.get(id).abort(); }
          else if (["RUNNING", "QUEUED"].includes(job.status)) throw new WebError("UNAVAILABLE");
          send(200, { data: job }); return;
        }
        if (route === "/services/settings") {
          const keys = ["revision", "quoteNetworkEnabled", "collectionNetworkEnabled", "enabled", "symbols", "autoLlm", "autoSearch", "marketIntervalMin", "newsIntervalMin", "financialIntervalMin"];
          if (Object.keys(body).length !== keys.length || Object.keys(body).some((k) => !keys.includes(k)) || !Number.isSafeInteger(body.revision)
            || ["quoteNetworkEnabled", "collectionNetworkEnabled", "enabled", "autoLlm", "autoSearch"].some((k) => typeof body[k] !== "boolean")
            || !Array.isArray(body.symbols) || body.symbols.some((s) => typeof s !== "string" || s.includes(","))
            || ["marketIntervalMin", "newsIntervalMin", "financialIntervalMin"].some((k) => !Number.isSafeInteger(body[k]))) throw new WebError("INPUT");
          try { loadBusinessConfig({ BUSINESS_SCHEDULE_ENABLED: String(body.enabled), BUSINESS_SYMBOLS: body.symbols.join(","), BUSINESS_AUTO_LLM: String(body.autoLlm), BUSINESS_AUTO_SEARCH: String(body.autoSearch),
            BUSINESS_MARKET_INTERVAL_MIN: String(body.marketIntervalMin), BUSINESS_NEWS_INTERVAL_MIN: String(body.newsIntervalMin), BUSINESS_FINANCIAL_INTERVAL_MIN: String(body.financialIntervalMin) }); }
          catch { throw new WebError("INPUT"); }
          if (body.enabled && !body.collectionNetworkEnabled) throw new WebError("INPUT");
          const { revision, ...settings } = body;
          try { data = product.saveSettings("services", settings, revision); }
          catch (error) { if (error.code === "CONFLICT") throw new WebError("CONFLICT"); throw error; }
          scheduler.stop(); scheduler.start(); send(200, { data }); return;
        }
        if (route === "/maintenance/product-backup") {
          if (body.confirm !== true || Object.keys(body).length !== 1) throw new WebError("INPUT");
          const c = loadRuntimeConfig({ projectRoot, env }), backupId = randomUUID();
          const result = product.backup(path.join(c.storageDirectory, "backups", `product-${backupId}.sqlite`));
          send(200, { data: { backupId, ...result, scope: "product-state", includesPaperAccount: true, includesResearchEvidence: false, includesModelSecrets: false } }); return;
        }
        if (route === "/indices/refresh") { data = await indices().refresh(); send(200, { data }); return; }
        if (route === "/preferences") {
          if (Object.keys(body).some((k) => !["revision", "watch", "theme", "colors"].includes(k)) || !Number.isSafeInteger(body.revision)
            || !Array.isArray(body.watch) || body.watch.length > 100 || new Set(body.watch).size !== body.watch.length
            || body.watch.some((s) => typeof s !== "string" || !/^(?:6\d{5}|[03]\d{5}|[48]\d{5}|92\d{4})$/u.test(s))
            || !["light", "dark"].includes(body.theme) || !["cn", "us"].includes(body.colors)) throw new WebError("INPUT");
          try { data = product.saveSettings("preferences", { watch: body.watch, theme: body.theme, colors: body.colors }, body.revision); }
          catch (error) { if (error.code === "CONFLICT") throw new WebError("CONFLICT"); throw error; }
          send(200, { data }); return;
        }
        if (route === "/llm/config" || /^\/llm\/providers\/[a-z][a-z0-9_]{0,39}\/(?:test|models)$/u.test(route)) {
          if (activeJob || paper.running) throw new WebError("BUSY");
          if (route === "/llm/config") data = await models().save(body);
          else { const parts = route.split("/"); data = await models().remote(parts[3], parts[4], body); }
          send(200, { data, meta: { requestId, dataMode: "local-config" } }); return;
        }
        if (route !== "/jobs") throw new WebError("NOT_FOUND");
        if (body.kind === "pipeline") {
          if (Object.keys(body).some((k) => !["kind", "symbol", "refreshMarket", "scopes", "useLlm", "useSearch"].includes(k))) throw new WebError("INPUT");
          let queued;
          try { queued = enqueuePipeline(body); } catch (e) { if (e instanceof WebError) throw e; throw new WebError(e.code === "COLLECTION_INVALID_INPUT" ? "INPUT" : "UNAVAILABLE"); }
          send(202, { data: queued.job, meta: { requestId, dataMode: "local-cache" } }); return;
        }
        if (["refresh", "interpret"].includes(body.kind)) {
          const allowed = body.kind === "refresh" ? ["kind", "symbol", "scopes", "useSearch", "useLlm"] : ["kind", "symbol", "documentId", "useSearch", "useLlm"];
          if (Object.keys(body).some((key) => !allowed.includes(key))) throw new WebError("INPUT");
          const service = collectionFactory({ runtime: runtime(), clock });
          try { service.validate(body); } catch (error) { throw new WebError(error.code === "COLLECTION_INVALID_INPUT" ? "INPUT" : "UNAVAILABLE"); }
          const key = JSON.stringify({ kind: body.kind, symbol: body.symbol, documentId: body.documentId, scopes: body.scopes ? [...body.scopes].sort() : undefined, useSearch: body.useSearch ?? false, useLlm: body.useLlm ?? false });
          if (activeJob) {
            const active = jobs.get(activeJob);
            if (active.requestKey === key) { send(202, { data: { ...active, requestKey: undefined }, meta: { requestId } }); return; }
            throw new WebError("BUSY");
          }
          if (paper.running) throw new WebError("BUSY");
          if (jobs.size >= 100) jobs.delete(jobs.keys().next().value);
          const job = durableJob({ jobId: randomUUID(), kind: body.kind, symbol: body.symbol, status: "QUEUED", stage: "等待读取资料", createdAt: clock().toISOString() });
          Object.defineProperty(job, "requestKey", { value: key });
          jobs.set(job.jobId, job); activeJob = job.jobId;
          setImmediate(async () => {
            job.status = "RUNNING";
            try {
              jobStage(job, "正在准备资料");
              job.result = await service.run(body, (stage) => jobStage(job, stage));
              job.status = job.result.status === "FAILED" ? "FAILED" : job.result.status === "PARTIAL" ? "PARTIAL" : "SUCCEEDED";
              job.stage = job.status === "FAILED" ? "本次未能取得新资料，已保留旧缓存" : job.status === "PARTIAL" ? "部分来源未更新，已保留旧资料；其他来源已保存" : body.kind === "refresh" ? "采集结束，已保存本地缓存（可能复用冷却期资料）" : job.result.reused ? "已读取保存的解读，未重复请求模型" : "三段式解读已保存，请核对原始来源";
            } catch (error) {
              job.status = "FAILED";
              job.stage = error instanceof CollectionError && error.code === "COLLECTION_NO_DOCUMENTS" ? "暂无可解读资料，请先刷新情报" : error.code?.includes("LIMIT") || error.code?.includes("BUDGET") ? "已达到调用限额，请稍后再试或检查本机预算" : "本次处理未完成，已保留旧资料；不会自动重试付费请求";
            } finally { job.completedAt = clock().toISOString(); activeJob = null; }
          });
          send(202, { data: job, meta: { requestId, dataMode: "local-cache" } }); return;
        }
        if (body.kind === "collaborate") {
          const service = collaborations();
          service.validate(body);
          if (activeJob || paper.running || assistant.running) throw new WebError("BUSY");
          const job = durableJob({ jobId: randomUUID(), kind: "collaborate", symbol: body.symbol, status: "QUEUED", stage: "等待多专家协同研究", createdAt: clock().toISOString() });
          const controller = new AbortController(); cancellations.set(job.jobId, controller);
          jobs.set(job.jobId, job); activeJob = job.jobId;
          setImmediate(async () => {
            job.status = "RUNNING";
            try {
              const result = await service.run(body, value => jobStage(job, value), controller.signal);
              job.result = { sessionId: result.sessionId, symbol: result.symbol, reused: Boolean(result.reused), status: result.status };
              job.status = result.status === "COMPLETE" ? "SUCCEEDED" : result.status === "PARTIAL" ? "PARTIAL" : result.status === "CANCELLED" ? "CANCELLED" : "FAILED";
              job.stage = result.reused ? "已读取相同输入的协作记录，未重发模型请求" : result.status === "CANCELLED" ? "后续协作已停止，已取得的记录保留" : "协作记录已保存，请查看保留结论与未解决分歧；不执行交易";
            } catch { job.status = "FAILED"; job.stage = "协作未开始或中断，请核对资料时效与记录；不会自动重发模型请求"; }
            finally { job.completedAt = clock().toISOString(); activeJob = null; cancellations.delete(job.jobId); }
          });
          send(202, { data: job }); return;
        }
        if (body.kind === "expert") {
          if (Object.keys(body).some((k) => !["kind", "symbol", "task", "confirm"].includes(k)) || body.confirm !== true || !/^\d{6}$/u.test(body.symbol || "")
            || !["market", "fundamental", "disclosure", "news", "fact", "quant", "strategy", "synthesis"].includes(body.task)) throw new WebError("INPUT");
          if (activeJob || paper.running) throw new WebError("BUSY");
          const first = runtime();
          if (!first.config.llm.enabled) throw new WebError("UNAVAILABLE");
          const job = durableJob({ jobId: randomUUID(), kind: "expert", symbol: body.symbol, task: body.task, status: "QUEUED", stage: "等待所选专家分析", createdAt: clock().toISOString() });
          jobs.set(job.jobId, job); activeJob = job.jobId;
          setImmediate(async () => {
            job.status = "RUNNING"; job.stage = "正在核对行情、资料与专家意见";
            try {
              await withWorkspaceLock(first.config.storageDirectory, async () => {
                const rt = runtime(), captured = researchInput({ runtime: rt, symbol: body.symbol, quoteProvider, clock });
                const row = captured.snapshot.rows[0];
                if (!row || captured.metadata.quoteStale || captured.metadata.quoteUnavailable || !captured.metadata.barsValid) { job.status = "BLOCKED"; job.stage = "行情过期或资料异常，请先更新后再分析；未请求模型"; return; }
                jobStage(job, "正在请所选专家解读（一次主模型；仅已配置备用时故障切换一次）");
                const result = await rt.multiAgent.analyzeSymbolWithLlm({ symbol: body.symbol, snapshot: captured.snapshot, evidence: rt.evidence.list(),
                  strategies: rt.strategies.list(), barsBySymbol: { [body.symbol]: captured.bars } }, { task: body.task });
                job.result = { analysisId: result.analysisId, symbol: body.symbol };
                job.status = result.llmResearch?.status === "AVAILABLE" ? "SUCCEEDED" : "FAILED";
                job.stage = job.status === "SUCCEEDED" ? "专家解读已保存，仅供研究参考" : "专家本次未返回结果，未循环重试；仅允许已配置的备用切换";
                rt.audit.append({ eventType: "WEB_EXPERT_ANALYSIS", actorRole: "SYSTEM_OPERATOR", entityType: "ANALYSIS", entityId: result.analysisId, payload: { task: body.task, tradeAuthorization: false } });
              });
            } catch { job.status = "FAILED"; job.stage = "本次解读未完成，请核对资料后再试"; }
            finally { job.completedAt = clock().toISOString(); activeJob = null; }
          });
          send(202, { data: job }); return;
        }
        if (Object.keys(body).some((key) => !["kind", "symbol", "analysisId", "useLlm", "dataMode"].includes(key))) throw new WebError("INPUT");
        // Existing research actions remain offline; only refresh/interpret opt in above.
        if (body.useLlm !== undefined && body.useLlm !== false || body.dataMode !== undefined && body.dataMode !== "local") throw new WebError("UNAVAILABLE");
        if (!["analyze", "research", "replay"].includes(body.kind)) throw new WebError("INPUT");
        if (body.kind === "analyze" && !/^\d{6}$/u.test(body.symbol ?? "")) throw new WebError("INPUT");
        if (body.kind === "replay" && (typeof body.analysisId !== "string" || body.analysisId.length > 100 || !body.analysisId)) throw new WebError("INPUT");
        if (activeJob || paper.running) throw new WebError("BUSY");
        const rt = runtime();
        if (body.kind === "analyze" && !rt.marketSnapshotStore.read()?.rows?.some((r) => r.symbol === body.symbol) && !quoteProvider(body.symbol)?.row) throw new WebError("NOT_FOUND");
        if (body.kind === "replay" && !rt.analysisStore.read().some((a) => a.analysisId === body.analysisId)) throw new WebError("NOT_FOUND");
        if (jobs.size >= 100) jobs.delete(jobs.keys().next().value);
        const job = durableJob({ jobId: randomUUID(), kind: body.kind, status: "QUEUED", stage: "等待本地研究", createdAt: clock().toISOString() });
        jobs.set(job.jobId, job); activeJob = job.jobId;
        setImmediate(async () => {
          job.status = "RUNNING"; job.stage = body.kind === "replay" ? "核对历史分析依据" : "读取本地资料并整理专家意见";
          try {
            if (body.kind === "research") {
              const result = await runLocalWorkflow({ projectRoot, env, clock, useLlm: false, runtimeFactory });
              job.result = { cycleId: result.cycle.cycleId, cycleStatus: result.cycle.status, analysisCount: result.analyses.length };
              if (["BLOCKED", "FAILED"].includes(result.cycle.status)) job.status = "BLOCKED";
            } else {
              await withWorkspaceLock(rt.config.storageDirectory, () => {
                // Reload stores inside the lock; never mutate a stale registry.
                const current = runtime();
                if (body.kind === "replay") {
                  const analysis = current.analysisStore.read().find((a) => a.analysisId === body.analysisId);
                  if (!analysis) throw new WebError("NOT_FOUND");
                  const replay = replayAnalysis(analysis);
                  job.result = { analysisId: body.analysisId, status: replay.status };
                } else {
                  const captured = researchInput({ runtime: current, symbol: body.symbol, quoteProvider, clock });
                  const result = current.multiAgent.analyzeSymbol({ symbol: body.symbol, snapshot: captured.snapshot, evidence: current.evidence.list(),
                    strategies: current.strategies.list(), barsBySymbol: { [body.symbol]: captured.bars } });
                  job.result = { analysisId: result.analysisId, symbol: result.symbol };
                  current.audit.append({ eventType: "WEB_LOCAL_ANALYSIS", actorRole: "SYSTEM_OPERATOR", entityType: "ANALYSIS", entityId: result.analysisId, payload: { useLlm: false, tradeAuthorization: false } });
                }
              });
            }
            if (job.status !== "BLOCKED") job.status = "SUCCEEDED";
            job.stage = job.status === "BLOCKED" ? "资料条件不足，请查看风险提示" : "本地研究已结束";
          } catch { job.status = "FAILED"; job.stage = "研究暂未完成，请检查本地资料或正在运行的任务"; }
          finally { job.completedAt = clock().toISOString(); activeJob = null; }
        });
        data = job; code = 202;
      } else if (route.startsWith("/jobs/")) {
        data = jobs.get(route.slice(6)); if (!data) throw new WebError("NOT_FOUND");
      } else if (route === "/jobs") data = { items: [...jobs.values()].reverse() };
      else if (route === "/collaborations") {
        const symbol = params.get("symbol"); if (symbol && !/^\d{6}$/u.test(symbol)) throw new WebError("INPUT");
        data = { items: collaborations(true).list(symbol).map(r => ({ ...select(r, ["sessionId", "symbol", "status", "createdAt", "completedAt", "useLlm", "policy"]), roundCount: r.rounds.length, summary: r.result?.finalReport.summary || "协作尚未完整结束，已有阶段记录保留", tradeAuthorization: false })) };
      } else if (/^\/collaborations\/[a-f0-9]{64}(?:\/verify)?$/u.test(route)) {
        const record = collaborations(true).get(route.split("/")[2]);
        data = route.endsWith("/verify") ? { matched: collaborations(true).verify(record.sessionId), llmReplayed: false, tradeAuthorization: false } : record;
      }
      else if (route === "/indices") data = indices().snapshot();
      else if (route === "/paper/account") data = paper.snapshot();
      else if (route === "/price-alerts") data = priceAlerts.list();
      else if (route === "/llm/presets") data = product.settings("model-presets", { items: {} });
      else if (route === "/chat/history") { const symbol = params.get("symbol"); if (!/^\d{6}$/u.test(symbol || "")) throw new WebError("INPUT"); data = assistant.history(symbol); }
      else if (route === "/portfolio" && paper.read().connected) data = paper.snapshot();
      else if (route === "/preferences") data = product.settings("preferences", { watch: [], theme: "light", colors: "cn" });
      else if (route === "/services/settings") data = serviceSettings();
      else if (route === "/notifications") {
        const items = [...jobs.values()].filter((j) => !["QUEUED", "RUNNING"].includes(j.status)).reverse().slice(0, 30).map((j) => ({
          notificationId: `job:${j.jobId}`, title: j.status === "SUCCEEDED" ? "研究任务已完成" : j.status === "CANCELLED" ? "研究已停止" : j.status === "INTERRUPTED" ? "上次研究被中断" : "研究需要关注",
          message: j.stage, createdAt: j.completedAt || j.createdAt, severity: j.status === "SUCCEEDED" ? "info" : "warning" }));
        for (const [symbol] of quoteService?.entries || []) {
          const p = quotes().packet(symbol);
          if (p.quoteError || p.historyError) items.unshift({ notificationId: `quote:${symbol}`, title: `${symbol} 行情更新未完成`, message: "保留上次报价或K线，请核对数据时间后刷新。", createdAt: p.receivedAt, severity: "warning" });
        }
        for (const alert of priceAlerts.list().items.filter(a => !["ACTIVE", "CANCELLED", "PAUSED"].includes(a.status))) items.unshift({ notificationId: `price:${alert.alertId}`, title: `${alert.symbol} 价格条件已触发`, message: alert.message || `观察价 ${alert.observedPrice}，${alert.action === "NOTIFY" ? "仅提醒" : "模拟条件已处理，请查看委托"}`, createdAt: alert.triggeredAt, severity: alert.status === "BLOCKED" ? "warning" : "info" });
        const account = paper.snapshot();
        for (const d of account.decisions.slice(0, 10)) items.unshift({ notificationId: `paper:${d.decisionId}`, title: `${d.symbol} AI模拟交易记录`, message: d.error || d.reason || "请查看模拟执行记录", createdAt: d.createdAt, severity: d.status === "BLOCKED" ? "warning" : "info" });
        data = { items: items.slice(0, 50), externalDelivery: false };
      }
      else {
        const lightweight = /^\/(?:predictions|bootstrap|system\/status|market(?:\/sectors)?|symbols\/\d{6}(?:\/bars)?|analyses(?:\/[^/]+)?|evidence(?:\/[^/]+)?|forecasts(?:\/[^/]+)?|business\/(?:status|runs)|collection\/(?:status|documents(?:\/[^/]+)?)|interpretations|portfolio|opportunities|risk|audit|cycles|llm\/(?:status|config))$/u.test(route);
        const rt = lightweight ? readRuntime() : runtime();
        const savedSnapshot = rt.marketSnapshotStore.read();
        const rows = new Map((savedSnapshot?.rows || []).map((row) => [row.symbol, row]));
        for (const [symbol, entry] of quoteService?.entries || []) {
          const previous = rows.get(symbol);
          if (!previous?.marketTimestamp || Date.parse(entry.row.marketTimestamp) >= Date.parse(previous.marketTimestamp)) rows.set(symbol, { ...previous, ...entry.row });
        }
        const snapshot = { ...savedSnapshot, rows: [...rows.values()] };
        if (route === "/bootstrap" || route === "/system/status") {
          // User status is a read projection, not a full runtime/registry validation.
          const dated = snapshot.rows.filter((r) => Number.isFinite(Date.parse(r.marketTimestamp)) && clock() - new Date(r.marketTimestamp) >= 0 && clock() - new Date(r.marketTimestamp) <= rt.config.researchMaxMarketAgeMs);
          const evidenceCount = rt.evidence.list().length, incidentCount = rt.incidentStore.read().filter((i) => i.state !== "CLOSED").length;
          const status = { researchReady: dated.length > 0,
            counts: { evidence: evidenceCount, opportunities: rt.opportunities.list().length, analyses: rt.analysisStore.read().length, strategies: rt.strategies.list().length,
              orders: rt.broker.listOrders().length, positions: rt.broker.listPositions().length },
            checks: [{ id: "market_snapshot", state: dated.length ? "PASS" : "BLOCKED" }, { id: "evidence", state: evidenceCount ? "INFO" : "PENDING" },
              { id: "incidents", state: incidentCount ? "PENDING" : "PASS" }, { id: "execution_readiness", state: "BLOCKED" }] };
          const checks = { mode: "运行模式", data_network: "外部资料采集", market_snapshot: "行情时效与质量", orders: "模拟委托状态", incidents: "风险事件", strategies: "策略验证", evidence: "证据储备", execution_readiness: "真实交易准入" };
          data = { mode: "observation", tradeAuthorization: false, executionReady: false, researchReady: status.researchReady, counts: status.counts,
            asOf: snapshot?.asOf ?? null, brokerConnected: false, activeJob,
            checks: status.checks.map((c) => ({ id: c.id, name: checks[c.id], state: c.state, stateLabel: label(c.state),
              description: c.id === "market_snapshot" ? "以行情自身时间为准；过期资料不视为实时行情" : c.id === "execution_readiness" ? "券商与实盘授权尚未开通，不能自动下单" : c.id === "data_network" ? "默认读取本地缓存；仅确认操作或显式启用的定时计划采集外部资料" : c.id === "strategies" ? "策略需要独立验证，研究结果不会自动批准策略" : "以本地记录及独立审核为准" })),
            capabilities: { localResearch: true, replay: true, paperTrading: true, aiPaperTrading: true, priceAlerts: true, liveTrading: false, chat: true, providerEditing: true, fallbackModels: true, realtime: false, quotePush: true, quoteNetworkEnabled: rt.config.quotes.networkEnabled },
            disclaimer: DISCLAIMER };
          if (route === "/bootstrap") data.sessionToken = token;
        } else if (route === "/business/status") {
          data = { ...scheduler.status(), gates: ["资料与事实核验", "收益预测校准与成本评估", "策略准入", "组合风险", "实时交易条件", "独立正式授权", "订单执行与对账"], tradeAuthorization: false };
        } else if (route === "/business/runs") {
          const saved = read(rt.config.businessRunsFile, { version: 1, items: [] });
          if (saved?.version !== 1 || !Array.isArray(saved.items)) throw new WebError("INTERNAL");
          data = paginate(saved.items.filter((r) => !params.get("symbol") || r.symbol === params.get("symbol")), params);
        } else if (route === "/predictions") {
          const symbols = (params.get("symbols") || "").split(",").filter(Boolean);
          if (symbols.length > 100 || symbols.some(s => !/^\d{6}$/u.test(s))) throw new WebError("INPUT");
          const forecasts = predictionMap(rt.config);
          data = { items: (symbols.length ? [...new Set(symbols)] : [...forecasts.keys()]).map(symbol => ({ symbol,
            ...forecastSummary(forecasts.get(symbol), clock(), rt.config.business.quoteMaxAgeMs) })), tradeAuthorization: false };
        } else if (route === "/forecasts") {
          const saved = read(rt.config.forecastsFile, { version: 1, items: [] });
          if (saved?.version !== 1 || !Array.isArray(saved.items)) throw new WebError("INTERNAL");
          data = paginate(saved.items.filter((r) => !params.get("symbol") || r.symbol === params.get("symbol")), params);
        } else if (/^\/forecasts\/[a-f0-9]{64}$/u.test(route)) {
          const saved = read(rt.config.forecastsFile, { version: 1, items: [] });
          if (saved?.version !== 1 || !Array.isArray(saved.items)) throw new WebError("INTERNAL");
          data = saved.items.find((r) => r.forecastId === route.split("/").at(-1)); if (!data) throw new WebError("NOT_FOUND");
        } else if (route === "/collection/status") {
          data = collectionFactory({ runtime: rt, clock }).status();
        } else if (route === "/collection/documents" || /^\/collection\/documents\/[a-f0-9]{64}$/u.test(route)) {
          const symbol = params.get("symbol");
          if (symbol && !/^\d{6}$/u.test(symbol)) throw new WebError("INPUT");
          const view = collectionFactory({ runtime: rt, clock }).cache.view(symbol);
          if (route === "/collection/documents") data = { ...paginate(view.items, params), sources: view.sources };
          else { data = view.items.find((d) => d.documentId === route.split("/").at(-1)); if (!data) throw new WebError("NOT_FOUND"); }
        } else if (route === "/interpretations") {
          data = paginate(collectionFactory({ runtime: rt, clock }).listInterpretations(params.get("symbol")), params);
        } else if (route === "/market") {
          const q = (params.get("q") ?? "").trim().toLowerCase().slice(0, 80);
          const market = params.get("market") ?? "all";
          let rows = (snapshot?.rows ?? []).filter((r) => (!q || `${r.symbol} ${r.name}`.toLowerCase().includes(q) || initials(r.name).includes(q)) && (market === "all" || r.market === market));
          const focus = new Set(rt.opportunities.list().map((o) => o.symbol));
          const predictions = predictionMap(rt.config);
          if (params.get("focus") === "true") rows = rows.filter((r) => focus.has(r.symbol));
          if (params.get("sort") === "change") rows = [...rows].sort((a, b) => (b.changePercent ?? -Infinity) - (a.changePercent ?? -Infinity));
          data = { ...paginate(rows.map((r) => ({ ...select(r, ["symbol", "name", "market", "industry", "lastPrice", "changePercent", "turnover", "volume", "pe", "pb", "marketTimestamp"]),
            prediction: forecastSummary(predictions.get(r.symbol), clock(), rt.config.business.quoteMaxAgeMs), rating: forecastSummary(predictions.get(r.symbol), clock(), rt.config.business.quoteMaxAgeMs).label, focused: focus.has(r.symbol) })), params), asOf: snapshot?.asOf ?? null };
        } else if (route === "/market/sectors") {
          const groups = new Map();
          for (const row of snapshot?.rows ?? []) if (row.industry && row.industry !== "UNKNOWN" && Number.isFinite(row.changePercent)) {
            const g = groups.get(row.industry) ?? { name: row.industry, sum: 0, count: 0 }; g.sum += row.changePercent; g.count++; groups.set(row.industry, g);
          }
          data = { items: [...groups.values()].map((g) => ({ name: g.name, changePercent: g.sum / g.count, count: g.count })).sort((a, b) => b.changePercent - a.changePercent).slice(0, 24), asOf: snapshot?.asOf ?? null };
        } else if (/^\/symbols\/\d{6}\/bars$/u.test(route)) {
          const symbol = route.split("/")[2]; data = { symbol, items: quoteService?.entries.has(symbol) ? quotes().packet(symbol).bars : (read(rt.config.barsFile, {})[symbol] ?? []).slice(-1000), realtime: false };
        } else if (/^\/symbols\/\d{6}$/u.test(route)) {
          const symbol = route.split("/")[2], row = snapshot?.rows?.find((r) => r.symbol === symbol);
          if (!row) throw new WebError("NOT_FOUND");
          const prediction = forecastSummary(predictionMap(rt.config).get(symbol), clock(), rt.config.business.quoteMaxAgeMs);
          data = { ...select(row, ["symbol", "name", "lastPrice", "changePercent", "changeAmount", "turnover", "volume", "pe", "pb", "marketTimestamp", "industry"]), asOf: snapshot.asOf, rating: prediction.label, prediction };
        } else if (route === "/analyses") {
          data = paginate(rt.analysisStore.read().filter((a) => !params.get("symbol") || a.symbol === params.get("symbol")).sort((a, b) => String(b.generatedAt).localeCompare(String(a.generatedAt))).map((a) => analysisDto(a)), params);
        } else if (route.startsWith("/analyses/")) {
          const record = rt.analysisStore.read().find((a) => a.analysisId === decodeURIComponent(route.slice(10)));
          if (!record) throw new WebError("NOT_FOUND"); data = analysisDto(record, true);
        } else if (route === "/evidence") {
          data = paginate(rt.evidence.list().filter((r) => (!params.get("symbol") || r.symbol === params.get("symbol") || r.metadata?.linkedSymbols?.some((l) => l.symbol === params.get("symbol"))) && (!params.get("sourceType") || (params.get("sourceType") === "intelligence" ? r.sourceType !== "MARKET_SNAPSHOT" : r.sourceType === params.get("sourceType"))))
            .sort((a, b) => String(b.publishedAt).localeCompare(String(a.publishedAt))).map(evidenceDto), params);
        } else if (route.startsWith("/evidence/")) {
          const record = rt.evidence.list().find((r) => r.evidenceId === decodeURIComponent(route.slice(10))); if (!record) throw new WebError("NOT_FOUND"); data = evidenceDto(record);
        } else if (route === "/opportunities") data = paginate(rt.opportunities.list().map((o) => ({ ...select(o, ["opportunityId", "symbol", "state", "createdAt", "evidenceIds"]), stateLabel: label(o.state) })), params);
        else if (route === "/portfolio") {
          data = { mode: "paper", accountConnected: false, totalAssets: null, dailyPnl: null, availableCash: null, positionRatio: null,
            positions: rt.broker.listPositions().map((p) => ({ ...select(p, ["symbol", "quantity"]), averageCost: p.averagePrice ?? null, sellableQuantity: null,
              name: snapshot?.rows?.find((r) => r.symbol === p.symbol)?.name ?? p.symbol, lastPrice: finite(snapshot?.rows?.find((r) => r.symbol === p.symbol)?.lastPrice), managed: false })),
            orders: rt.broker.listOrders().map((o) => ({ ...select(o, ["orderId", "symbol", "side", "quantity", "filledQuantity", "averagePrice", "state", "createdAt"]), analysisId: null })) };
        } else if (route === "/llm/config") {
          data = models(true).get();
        } else if (route === "/llm/status") {
          const config = rt.config.llm;
          const profile = models(true).get();
          const day = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit" }).format(clock());
          const saved = read(rt.config.llmBudgetFile, { days: {} });
          data = { enabled: config.enabled, source: config.source, revision: config.revision, routes: config.routes, providers: Object.values(config.providers).map((p) => ({ id: p.id, name: p.name || p.id, model: p.model || null, configured: Boolean(p.endpoint && p.apiKey && p.model), tested: profile.providers.find(v => v.id === p.id)?.diagnostics?.test?.status === "SUCCESS" })),
            dailyCalls: saved.days?.[day]?.calls ?? 0, unlimited: config.unlimited, maxDailyCalls: config.unlimited ? null : config.maxDailyCalls, day, networkTestAvailable: true, editingAvailable: true };
        } else if (route === "/risk") {
          data = { strategies: rt.strategies.list().map((s) => select(s, ["strategyId", "name", "state", "version"])), incidents: rt.incidentStore.read().map((i) => select(i, ["incidentId", "state", "riskState", "createdAt"])),
            liveTrading: false, limitsConfigured: false, gates: ["事实核验", "量化评估", "策略匹配", "组合风险", "实时条件", "正式授权", "执行检查"] };
        } else if (route === "/audit") data = paginate(read(rt.config.auditFile, []).slice().reverse().map((a) => select(a, ["eventId", "eventType", "timestamp", "entityType", "entityId"])), params);
        else if (route === "/cycles") data = paginate(rt.researchCycleStore.read().slice().reverse().map((c) => ({ ...select(c, ["cycleId", "status", "startedAt", "completedAt"]), statusLabel: label(c.status), analysisCount: c.analyses?.length ?? 0 })), params);
        else throw new WebError("NOT_FOUND");
      }
      send(code, { data, meta: { requestId, generatedAt: clock().toISOString(), dataMode: "local" } });
    } catch (error) {
      if (error instanceof CollaborationError) { send(error.code === "COLLABORATION_INPUT" ? 400 : error.code === "COLLABORATION_NOT_FOUND" ? 404 : 422, { error: { code: error.code, message: "协作资料或记录暂不可用，请检查输入和已有记录，不要重复提交模型请求" }, requestId }); return; }
      if (error instanceof PaperAccountError) { if (!res.headersSent) send(error.code === "CONFLICT" || error.code === "PAPER_BUSY" ? 409 : 422, { error: { code: error.code, message: error.message }, requestId }); else res.end(); return; }
      const configurationCodes = { MODEL_CONFIG_INVALID: "CONFIG_INPUT", MODEL_CONFIG_CONFLICT: "CONFLICT", MODEL_KEY_REQUIRED_FOR_NEW_ADDRESS: "KEY_REQUIRED", MODEL_PROVIDER_INCOMPLETE: "CONFIG_UNAVAILABLE", MODEL_DIAGNOSTIC_LIMIT: "DIAGNOSTIC_LIMIT" };
      const errorCode = error instanceof WebError || error instanceof QuoteError || error.code === "CONFLICT" ? error.code : error instanceof ModelSettingsError ? configurationCodes[error.code] || "INTERNAL" : "INTERNAL";
      const [code, message] = ({ QUOTE_DISABLED: [422, "行情联网尚未开启，请先启用本机行情权限"], QUOTE_LIMIT: [429, "行情刷新较频繁或订阅已满，请稍后重试"] })[errorCode] || API_ERROR[errorCode] || API_ERROR.INTERNAL;
      if (!res.headersSent) send(code, { error: { code: errorCode, message }, requestId });
      else res.end();
    }
  });
  server.requestTimeout = 10000;
  server.headersTimeout = 10000;
  server.on("listening", () => { try { scheduler.start(); paper.start(); priceAlerts.start(); } catch { scheduler.lastError = "SCHEDULER_NEEDS_REVIEW"; } });
  server.on("close", () => {
    scheduler.stop();
    paper.stop();
    priceAlerts.stop();
    if (!activeJob) product.close();
    else { const timer = setInterval(() => { if (!activeJob) { clearInterval(timer); product.close(); } }, 100); timer.unref(); }
  });
  const normalClose = server.close.bind(server);
  server.close = (...args) => { quoteService?.close(); for (const close of [...quoteStreams]) close(); quoteTickets.clear(); return normalClose(...args); };
  return server;
}

export { createWebServer, initials, paginate, analysisDto, evidenceDto };
