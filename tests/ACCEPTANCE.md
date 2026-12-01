# 本地系统验收索引

## AUTO-CHAIN-FIX-001 / 2026-12-01

178份JavaScript语法检查通过；全量342/342功能测试通过（原325项及新增17项），失败/跳过0。`tests/autonomous_paper_chain.test.js`覆盖无前端65秒采集→历史日K补齐→刷新报价→已有模型路由→模拟成交、独立慢历史/报价刷新、15分钟自动间隔、持久源TTL/搜索复用及失败退避、更新失败硬阻断且模型0次、准备后暂停阻止收费、UP/DOWN/RANGE情景及缺失/乱序/类型/符号/上界/INSUFFICIENT校验、只读HTTP预测/市场投影与过期。

`scripts/test_web_ui.js`五页/模型路由/双主题/1280px原有回归通过；`scripts/test_paper_ui.js`新增数值+2%及5根日K显示、模拟后台新预测DOWN/-2%自动显示且不增加模型次数、列表同步、主动预测确认前不调用、双主题1280px无横向溢出，既有模拟成交/T+1/暂停/问答/提醒/B/S回归通过。已检查paper-forecast-light-1280.png、paper-forecast-dark-1280.png。所有写入在临时隔离数据根目录，截图在var/web-preview；真实财经/Tavily/LLM调用0。未改用户.env、密钥、持久路由、预算与正式模拟账户，不启动/重启实际服务，不新增评测集或Loss。详细根因、协议/费用、备份、恢复、回滚及未验证项见docs/AUTONOMOUS_PAPER_CHAIN.md。

## DOMAIN-COLLAB-001 / 2026-11-30

按用户要求以七个现有股票职业实现技术要求，不引入主笔/审稿。`npm run check`：175份JavaScript语法检查、325/325功能测试通过，失败/跳过0。新增`tests/collaboration.test.js`23项，覆盖：七角色责任与上一轮疑点修订；同批双规则接受比例；原文摘录不冒充语义真理；独立证据缺失、冲突、未来/到期、无效事件、转载/拒绝、事实角色故障；空材料/全部撤回不假装达成共识；模型财报→事实→策略顺序与上下文传递；未知引文/失败脱敏/不重试；输入超限前不请求；取消阻止后续费用；轮链/最终报告校验及1.2/1.3离线回放；会话持久/重启/去重/坏档；已存分工路由而非固定.env；明确不调用已配置备用；请求前预备记录落盘、持久化失败不开始模型请求；取消后保留单次结果且重启不重放；HTTP显式确认/令牌/异步任务/历史/详情/完整性接口。

`scripts/test_web_ui.js`通过：协同研究默认不勾选模型；提交本地任务后可查看双规则、逐轮记录、核对持久记录完整性；文字简报导出含事实核验员及第2轮；历史可重新打开，双主题/1280px无横向溢出，模型调用计数不增长。既有五页/配置、行情推送/点击/草稿和模块失败恢复回归保留。检查`var/web-preview/collaboration-light.png`、`collaboration-dark.png`；生成的`collaboration-report.txt`仅为合成验收产物，不是实际股票研究。

`scripts/test_paper_ui.js`通过：原模拟资金初始化、手动买卖/T+1、AI托管/自动模拟成交、决策依据、紧急暂停、问答、价格条件和K线B/S。均使用临时隔离工作区/合成行情及模拟模型，真实财经/Tavily/LLM调用0，未改用户.env/密钥/持久分工/额度/模拟账户。不新增评测集、Loss实验或收益评分。

协议1.0.0、协调器1.3.0（兼容1.2回放）、会话JSON v1。普通研究协作为程序复核；仅显式勾选才最多3次已存主路由模型请求，随后程序多轮修订，无付费重试或备用。原单次预测消费协作摘要，旧缓存不自动补费重算；独立风控、七关及实盘隔离不变。功能测试不证明真实提供商兼容、事实真实性或股票预测能力，完整输入输出、备份/恢复、回滚及未覆盖项见`docs/DOMAIN_COLLABORATION.md`。

## MODEL-ROUTE-FIX-001 / 2026-11-30

`npm run check`：171份JavaScript语法、302/302功能测试通过。新增五项模型配置用例，覆盖新增后不自动改路由、显式切换后重启/环境变更不回.env、诊断目标/凭据/模型隔离、HTTP错误分类与鉴权失败不收费备用、短推理只验证连接且研究仍拒绝截断、DNS/TLS/安全失败脱敏；状态来源/版本及测试结果也有HTTP断言。原模型路由配置测试改用临时根目录，避免读取用户已保存配置导致环境测试污染。

`scripts/test_web_ui.js`通过：未保存分析开关/专家分工在提供商保存后保留，卡片区分未指派与已应用，批量应用八角色后可单独调整并重新读取，测试确实使用所选提供商密钥/地址/默认模型，鉴权失败中文提示；五页/双主题/1280px回归。`scripts/test_paper_ui.js`通过既有模拟资金、AI托管、暂停、问答及K线功能。真实财经/Tavily/模型调用0，正式工作区配置及预算未写；检查team-1280.png。操作、生效、失败、版本与回滚见docs/MODEL_CONFIGURATION.md的1.1.0记录，未验证真实提供商可用性，不构造评测集或收益评分。

## PAPER-AUTO-001 / 2026-11-30

本轮按用户要求仅验收功能通路和故障行为，不新增评测集、Loss实验或预测质量评分。`npm run check`：171份JavaScript语法检查、297/297测试通过，失败/跳过0；新增虚拟账户/AI模拟交易与支持链路用例，以及配置备用和SQLite保留revision回归。

证据覆盖：初始化/禁止覆盖资金、费用/现金/持仓/T+1、限价冻结/撤单/匹配、持久委托幂等、仓位限额与行情/时段拒绝、AI买入及次日卖出、在途暂停、采集阶段暂停、重启停用且不丢资金、对账/损坏失败关闭、今日盈亏、A股模拟适配与真实适配拒绝、受保护HTTP异步任务、一次性提醒/条件清仓、持久问答、显式备用一次且无效JSON不切换、完整本地研究→配置模型预测→模拟资金成交、路由模板和配置持久化/指纹。

`scripts/test_web_ui.js`：五页/双主题/1280px、供应商编辑/模型目录/逐角色路由/连接测试/密钥保护通过；`scripts/test_paper_ui.js`：初始化→人工买入→AI托管/自动模拟成交→决策依据→紧急暂停、问答、价格条件/取消、K线B/S及纯报价变化后资产盈亏更新通过。均为临时隔离工作区、模拟上游和合成资金，真实财经/Tavily/LLM请求0，未初始化用户正式工作区模拟资金。已检查paper-portfolio-1280.png和paper-workbench-1280.png。功能通过不代表真实数据源稳定、预测质量或实盘准入。

新接口、账户v1、费用/撮合假设、恢复/备份范围、回滚及未覆盖证券规则见`docs/PAPER_AUTO_TRADING.md`。真实交易与部署不在本轮范围。

MANUAL-OPEN-001 / 2026-11-30：`npm run check`通过162份JavaScript语法检查、274/274测试。新增五项离线人工核验配置用例；五页/双主题/1280px及模型配置交互离线浏览器回归通过，未调用真实行情、搜索或LLM接口。见 `tests/manual_acceptance.test.js` 和 `docs/MANUAL_ACCEPTANCE.md`。

RESEARCH-READY-001 / 2026-11-30：最终`npm run check`通过161个JavaScript语法检查、269/269测试；新增12项product_readiness用例验证实时行情进入HTTP分析与预测、输入不可变/损坏拒绝、LLM无总额度仍去重及单次保护、逐专家路由、SQLite冲突/恢复/产品备份、指数批量/失败/旧值/重启、流程停止及网页配置持久化。最终离线浏览器五页/双主题/1280px通过，新增普通风控不显示诊断、网页保存计划、提醒入口、未实现问答折叠、移除无效交易按钮；保留慢研究不阻塞行情、推送期间点击/草稿、模块失败恢复回归。已检查工作台截图；真实财经/Tavily/模型调用0，未重启用户原服务。不能据此声明真实源稳定或预测有效，边界和未关闭项见docs/PRE_RELEASE_READINESS.md。

## MODEL-CONFIG-001 / 2026-11-29

全量npm run check通过：153份JavaScript语法检查、246/246测试，失败/跳过0。新增tests/model_configuration.test.js共18项，覆盖统一加密保存/重启、八独立路由、密钥不回传/保留及地址变更保护、版本与并发冲突、目录和短消息诊断、共享推理预算/独立诊断额度、损坏配置/缺密钥失败关闭、HTTPS/DNS钉住/内网与跳转拒绝/限时限字节、HTTP保护，以及研究缓存按目标区分且不因无关保存失效。

scripts/test_web_ui.js在临时工作区使用合成股票和模拟供应商，验证新增/编辑、自定义模型、目录勾选保存、新闻Agent路由保存、一次连接测试、密钥显示/隐藏及旧密钥不回填、五页双主题和1280px无横向溢出；真实外部请求0，正式配置/预算未写。人工检查team.png、team-1280.png、provider-editor.png。供应商真实兼容性未验收，不扩大实盘权限。说明见docs/MODEL_CONFIGURATION.md。

## BUSINESS-001 / 2026-11-29

全量npm run check通过：148份JavaScript语法检查、228/228测试，失败/跳过0。新增tests/business_pipeline.test.js共12项，覆盖有界调度预留/重启/互斥/额度、单股行情时间及日K、一次配置模型与持久复用、非法引用、过期阻断、未来隔离/到期回看、缓存失败隔离、PENDING中断阻断及HTTP保护。scripts/test_web_ui.js强制关闭用户调度/网络/LLM，五页、双主题、1280px布局和新投研抽屉验收通过，四个采集/搜索/模型选项默认不选；未提交真实采集。人工检查var/web-preview/business-plan.png及workbench-1280.png。真实财经/Tavily/LLM调用0；资金权限未变化。接口、配置、恢复及未关闭项见docs/BUSINESS_DELIVERY.md。

## COLLECTION-001 / 2026-11-29

新增`tests/collection.test.js`覆盖权限/预算、限次限时限字节、Tavily无重试、缺日期、持久缓存去重与失败留存、新闻关联、待核验证据、用户配置模型一次调用、重启复用、不可信搜索上下文、非法输出抑制、API写保护及任务合并；同时覆盖真实适配器的模拟接线、报告期不能冒充发布日期、同源修订只取最新版本。`scripts/test_web_ui.js`新增缓存抽屉与刷新确认，搜索默认不选，不提交真实采集。真实源生产验收仍未执行。全量回归216项通过，142份JS语法检查通过，五页本地浏览器验收通过。

交付版本 0.2.0；日期 2026-11-29；变更 LOCAL-SYSTEM-002。

## 可执行证据

| 范围 | 用例 / 命令 | 通过条件 |
|---|---|---|
| 多 Agent 契约与故障隔离 | `multi_agent.test.js`、`system_acceptance.test.js` | 七 Agent、失败生成 ERROR、无越权、输入隔离 |
| 事实与来源变更 | `evidence.test.js`、`system_acceptance.test.js` | 未来/过期/反证/缺独立证据阻断；字段变更撤销核验 |
| 时钟和回放 | `system_acceptance.test.js`、`npm run replay -- <analysis-id>` | 移动时钟也固定一次；篡改拒绝；旧版不伪造通过 |
| 数据与模型网络约束 | `model_router.test.js`、`system_acceptance.test.js` | 默认不请求；只访问显式配置供应商；失败不重试、不泄露密钥 |
| LLM 日预算 | `system_acceptance.test.js` | 新运行时继承用量；上海自然日切换；失败消耗预留；账本坏时拒绝 |
| 文件持久化 | `local_storage.test.js`、`persistence_recovery.test.js`、`system_acceptance.test.js` | 状态重建；旧写入拒绝；他人锁保留；失败回滚内存 |
| 七关、授权与幂等 | `admission.test.js`、`authorization.test.js`、`paper_trading_engine.test.js`、`system_acceptance.test.js` | 严格数量、最新关卡绑定、跨标的拒绝、相同指令不重下 |
| 风控与保护 | `risk_state.test.js`、`portfolio_risk.test.js`、`runtime_monitor.test.js` | 未知状态保护、未知行业/零风险拒绝、独立逐级恢复 |
| 退出、事件、复盘 | `exit_manager.test.js`、`incident_manager.test.js`、`trade_review.test.js`、故障演练 | 保留止损与部分持仓；S3 不跳级；缺快照不可复现 |
| 离线完整工作流 | `system_acceptance.test.js`、`npm start`、`npm run demo` | 报告/机会/分析/回放/审计可追溯，提交订单为零 |
| 故障演练 | `npm run exercise:paper` | 9 个合成断言通过；正式目录/实际授权不变 |
| 全量检查 | `npm run check` | JavaScript 语法与全部测试通过，无真实端点调用 |

`system_acceptance.test.js` 中对全局 fetch 的拦截验证了离线工作流、合成演示和故障演练不会发起网络请求；其余历史适配器测试使用模拟返回或回环服务器。

## 本地实跑记录

- 最终 `npm run check`：129 个 JavaScript 文件语法通过，194/194 测试通过，失败/跳过均为 0。
- 已有缓存：`npm start` 生成 10 个候选、10 个机会引用、10 份新分析；最终运行的 10 份分析全部 MATCHED，真实订单提交 0。既有发现键复用，不因重复运行创建重复机会。
- 移动时钟缺陷：首次本地验收检出毫秒级漂移导致回放不一致，修复为每次分析固定时点并新增专门回归用例；失败历史保留，没有删除或改写旧报告来通过验收。
- 隔离演示：合成数据产生 PRICE_MOMENTUM 和 LOW_VALUATION_WATCH 两类机会，保持研究状态和待核验事实。
- 订单故障演练：9/9 合成断言通过，包含 UNKNOWN→核对→撤单、S3 分阶段恢复、T+1、缺决策快照和状态重建。
- 真实数据源调用 0；真实 LLM 供应商调用 0；未改用户密钥、风险预算、策略审批或真实账户权限。

本索引只关闭本地研究与模拟交付的验收范围；`docs/DELIVERY.md` 中真实资金前置项仍为未关闭，不按测试数量推定已经通过。

## WEB-001 网页验收追加

WEB-PERF-003 / 2026-11-29：156个JS语法及257/257测试通过，离线浏览器新增自动订阅、慢分析不阻塞K线/交互、推送期间按住周期按钮仍成功点击和草稿保留。新增报价失败独立加载历史、只读HTTP不构造整套运行时且按磁盘变化失效测试。真实目录只读采样行情/个股/K线4–42ms（原行情查询约965ms），真实外部及LLM请求0；来源失败仍未联网复验，不宣称实时行情源已畅通，见docs/WORKBENCH_FIX.md。

QUOTE-001 / 2026-11-29：156个JS语法通过，255/255测试通过。新增9项独立行情测试覆盖先推报价/后历史、共享请求、动态日K、分钟量纲、持久化与损坏、来源时间回退、限流及SSE保护/大包背压。离线浏览器验证手动刷新、SSE报价变化、日K/分钟图、草稿保留、失败保留旧价及暂停；已检查quote-push.png布局。真实财经/Tavily/模型调用0；本机仅新增QUOTE_NETWORK_ENABLED=true，完整边界见docs/QUOTE_DELIVERY.md。

WEB-BOOT-002 / 2026-11-29：153个JS语法检查、246/246测试通过；离线浏览器五页与模型配置验收通过，新增配置脚本404、模块加载不完成（10秒中文恢复提示）、主脚本不可用时原生重新打开入口回归。现有3210旧服务上只读验证工作台与主题按钮恢复，无页面脚本异常。零真实外部/模型请求；原因、进程重启边界与回滚见docs/WEB_BOOT_FIX.md。

- `npm run check`：135个JS语法通过，201/201测试通过。
- 新增`web_server.test.js`七项：本地查询/分页/首字母、同源/写保护/Host限制、付费与实盘禁用、密钥脱敏、隔离本地任务与回放、损坏资料中文错误、证据安全与K线计算。
- `scripts/test_web_ui.js`使用已装Playwright/Edge：五页、双主题、搜索联动、配色、抽屉、提供商预留、实盘禁用确认、1280px布局；零外部请求尝试。截图`var/web-preview/`已本地检查。
- 无外部采集/真实LLM调用，无实际资金或策略权限变更；未关闭业务见`docs/FRONTEND_DELIVERY.md`。
# MANUAL-OPEN-001 / 2026-11-30

新增 `tests/manual_acceptance.test.js` 五项离线用例：base_url及八路由、手动权限/自动付费隔离、搜索无限记账含失败、调度无限但遵守周期、非法开关拒绝。未使用真实行情、搜索或LLM接口；说明见 `docs/MANUAL_ACCEPTANCE.md`。
