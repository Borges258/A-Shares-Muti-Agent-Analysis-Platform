# 本地研究与模拟运行手册

最新模拟盘操作与重启恢复见`docs/PAPER_AUTO_TRADING.md`和本文件末尾PAPER-AUTO-001更新；下文保留历史阶段记录，真实资金交易始终不可用。

## MANUAL-OPEN-001 / 2026-11-30（当前人工核验配置，优先于下文历史记录）

本机数据/行情/采集/LLM/Tavily权限现已开放，LLM_UNLIMITED、TAVILY_UNLIMITED、BUSINESS_UNLIMITED均为true。定时计划及自动付费仍需页面明确配置；不是自动开始收费任务。重启 `npm run web` 并 Ctrl+F5 生效。原文中每日3次等约束仅适用于有限模式。网页持久设置优先级、技术保护、真实交易隔离保持不变。详见 `docs/MANUAL_ACCEPTANCE.md`。

## RESEARCH-READY-001 / 2026-11-30（优先于旧版说明）

使用Node24或更新版本。停止旧网页进程后执行`npm run web`，浏览器强制刷新使前后端一起生效。本轮未替用户重启原服务。

网页“显示偏好→采集与研究计划”（或风控中心）可保存行情/情报联网权限、股票、周期和自动付费选择；保存后覆盖对应环境开关，对后续任务生效。工作台“请AI专家解读”仅调用选择的一位角色；“整理研究资料”不调用模型。完整投研流程可停止后续阶段，已发出请求仍可能完成并计费。

本机新增`LLM_UNLIMITED=true`取消模型总调用/每日额度；LLM启用和自动付费选项未改变，Tavily预算独立。单请求输入输出、超时、并发及重复请求保护保留。设false恢复旧额度，不清空用量。

`var/data/product.sqlite`保存偏好、计划和最近100项任务，重启标记中断而非重跑。POST `/api/v1/maintenance/product-backup`（会话令牌、confirm:true）只备份产品库到`var/data/backups`，不含研究JSON/密钥。恢复先停服并另存现库，不在运行中删除锁或WAL文件。详细接口、证据与未关闭项见`docs/PRE_RELEASE_READINESS.md`。

## MODEL-CONFIG-001：网页管理模型

进入“AI智囊团与模型配置”即可编辑Base URL和密钥、保存供应商、主动拉取模型目录或添加自定义模型，并为七位Agent及综合助手分别指派模型。保存不联网，测试须另行确认，最多一次短消息并计入原模型每日预算；目录与测试共用独立每日10次诊断限额，同项至少30秒。

首次保存后STORAGE_DIR/model-settings.json成为提供商、路由和启用状态的统一来源，优先于.env，后续任务直接生效；.env仍控制硬性预算，不会改写。密钥AES-GCM加密，model-vault.key必须单独保护并备份，丢失不可恢复；Windows仍依赖目录ACL，不适用公网多用户。紧急停用应关闭网页模型开关/自动计划或停止服务，有统一配置时单改.env的LLM_ENABLED不生效。备份、接口、安全限制和回.env步骤见docs/MODEL_CONFIGURATION.md。旧章节只读配置与.env回退说明按本更新修正。

## BUSINESS-001：定时投研与预测

网页“定时投研与预测”可查看计划和运行单次流程，所有采集/搜索/模型选项默认不勾选。定时需在.env明确配置COLLECTION_NETWORK_ENABLED=true、BUSINESS_SCHEDULE_ENABLED=true、BUSINESS_SYMBOLS（最多5只），然后重启npm run web并保持进程运行。默认工作区每日总共24次调度，行情/新闻/财报周期15/60/360分钟；无交易日历，非交易日过期数据不会强行预测。

BUSINESS_AUTO_LLM/BUSINESS_AUTO_SEARCH默认false；自动模型还需LLM_ENABLED及用户供应商配置，自动搜索还需Tavily配置。默认各每日3次预算，失败计数、无自动重试。计划不提交订单，方向假设未校准。新增持久business-schedule.json、business-runs.json、forecasts.json应一并备份；中断PENDING/RUNNING和锁先核对，不盲重试。关闭上述计划/付费开关并重启可回滚；保留证据、账本及审计。详见docs/BUSINESS_DELIVERY.md及.env.example。

## COLLECTION-001：手动情报刷新

网页“财报与新闻库”默认只读缓存。需联网时，在用户自己的.env中显式设置`COLLECTION_NETWORK_ENABLED=true`，重启`npm run web`，填六位股票代码并确认刷新；无须开启全市场采集。`TAVILY_API_KEY`只表示配置就绪，未验证余额或连接，只有额外勾选搜索才使用，默认每日3次。

解读另需`LLM_ENABLED=true`及已有模型配置，独立确认后至多一次请求。刷新不调用LLM；相同内容复用已存解读。失败也计预算，不可清空账本绕过限额。中断PENDING/锁需先核对进程和上游结果，不可盲删锁或资料。

默认新增`var/data/collection-cache.json`、`interpretations.json`、`search-budget.json`，沿用`llm-budget.json`。备份含证据与审计；配置关闭不删除资料。接口、限制、回滚与缺口见`docs/COLLECTION_DELIVERY.md`。

版本：0.2.0；生效日期：2026-11-29。适用单工作目录、本地单用户研究和隔离模拟。使用 Node.js 22+；本次实际验收运行时为 Node.js 24.18.0，无 npm 运行依赖。

## 启动与日常运行

```powershell
npm run setup
npm run status
npm start
```

`setup` 仅在 `.env` 不存在时复制示例，已有供应商密钥不会被覆盖。`status` 只读取本地状态。`start` 默认执行离线研究：本地行情质量分区 → 候选发现 → 证据档案 → 七个 Agent → 七关缺口说明 → 快照回放 → JSON 与 HTML 报告。它不会调用采集接口或提交订单。

默认输出 `var/data/workflow-report.json`、`var/data/workflow-report.html`。HTML 可直接用浏览器打开；没有外部字体、脚本、图片或遥测。`COMPLETE` 表示工作流完成，Agent 的 `OBSERVE`、缺失证据和七关阻断仍有效，不代表获得交易许可。

没有缓存、行情超过研究时效、全部标的异常时，工作流生成 `BLOCKED` 报告并返回退出码 1。不要通过改时间戳、放宽时效或伪造核验来绕过。命令输出的 `failureSample` 和 HTML 诊断给出原因。

## 无数据也能验收

```powershell
npm run demo
npm run exercise:paper
npm run check
```

`demo` 在 `var/demo/run-*` 下生成合成行情、待核验证据、研究状态策略和历史 bar，执行完整离线研究与回放。所有输入明确标为合成数据，不写入正式 `var/data`，不把模拟财务数值升级成真实事实。

`exercise:paper` 在 `var/exercises/paper-*` 下运行券商故障演练，包括相同意图幂等、部分成交、UNKNOWN 停机、核对后撤单、T+1 退出保留、S3 分阶段恢复、缺决策快照复盘和重启恢复。它直接演练合成券商接口，不审批任何实际机会或策略；输出 `drill-report.json`。

测试运行器会启动本机回环 HTTP 测试服务器和模拟传输，不向真实数据源或模型供应商发送请求。

## 本地数据契约

`MARKET_SNAPSHOT_FILE` 默认指向 `var/data/market-snapshot.json`。必须包含 `asOf`、`collectedAt`、`sourceId`、`dataHealthy=true` 和 `rows`；行至少提供六位 `symbol`、正数 `lastPrice`、非负 `turnover`、`industry` 以及完整 `marketTimestamp`。时点必须来自原始资料，不能用导入时间替代。缺行业可为 `UNKNOWN`，但不能通过组合风险检查。

`BARS_FILE` 默认 `var/data/bars.json`，结构为证券代码到 bar 数组的映射：

```json
{"600000":[{"timestamp":"2026-11-27T07:00:00Z","open":10,"high":10.2,"low":9.9,"close":10.1,"volume":100000,"turnover":1010000}]}
```

时间严格递增、OHLC 自洽；默认至少 20 根才计算描述性量化指标。bar 不足、收益预测未校准、缺成本/退出/容量评估会明确阻断，历史涨幅不充当预期收益。

已有证据、核验记录及策略继续使用现有存储契约。不要直接手工将 `PENDING` 改为 `VERIFIED`；原始字段或发布时间发生变化时，旧核验自动失效并重新待核验。

## 模型配置与额度

保留已有 `.env` 中的 `LLM_BASE_URL`、`LLM_API_KEY`、`LLM_MODEL`，或兼容的 `baseurl`、`apikey` / `apiky`、`model`。多供应商和任务路由例子见 `.env.example`。

```powershell
npm run llm:status
npm run analyze:symbol -- 600000
```

以上均不会调用 LLM。只有配置 `LLM_ENABLED=true` 并显式运行 `npm start -- run --llm` 或 `npm run analyze:symbol -- 600000 --llm` 才允许调用配置好的供应商。研究周期对同一证券最多请求一次 LLM 综合摘要，结果单独标记为未可信研究文本。

默认每实例最多 3 次请求、每请求最多 512 个输出 token / 12000 输入字节；默认每日每工作目录最多 3 次、24000 个保守预留 token。每日账本为 `LLM_BUDGET_FILE`，按 Asia/Shanghai 自然日统计，重启不重置，失败和超时不退款。它不等于货币计费上限，也不覆盖其他工作目录或绕过运行时直接使用的供应商客户端。不要删除账本来重试失败请求。

## 网络策略

`DATA_NETWORK_ENABLED=false` 为默认值，运行时的行情、新闻、公告与 PDF 下载传输会在发请求前拒绝。数据网络和 LLM 启用相互独立；离线研究始终跳过数据采集。旧采集命令只在用户另行允许并显式配置数据网络后使用，本轮未执行外部采集。

## 回放与审计

```powershell
npm run replay -- <analysis-id>
```

只使用记录内的证据、证券行情、历史 bar、策略和正文核验摘要，在原始决策时点重算；不访问当前数据源，不重放 LLM。输入哈希、决策哈希或语义输出不同返回 `MISMATCH`；缺快照/不支持版本返回 `UNSUPPORTED`，二者均退出 1。历史版本仍保留，不伪造回放通过。

从报告中的机会 ID/分析 ID 反查 `opportunities.json`、`agent-analysis.json`、`research-cycles.json`、`audit.json`。完整报告包含研究输入，请按本地数据保密要求保管。

## 故障与恢复

- `workflow.lock`：另一个任务或中断进程占有工作目录。先读取锁中的 PID，确认同机器原进程已经结束，再将该单个锁文件改名归档后重跑。不要在活跃任务期间移除锁。
- `*.json.lock`：文件写入中断。按同样流程核对进程、备份该状态文件及锁，再归档该锁；没有恢复确认时保持阻断。不要递归清理状态目录。
- `Concurrent store update`：检测到旧实例试图覆盖新数据。停止该实例，检查数据后重新构造运行时；不自动合并订单、授权或证据。
- JSON 损坏/磁盘满：停止写入，保留故障原件，从已核对备份恢复；运行时不会自动用默认空状态覆盖损坏文件。
- UNKNOWN 订单：先核对订单累计成交、均价及持仓，再用受信任运营接口 `broker.reconcileOrder` 记录理由。成交/持仓有差异则继续阻断，不能通过修改 key 重下。
- S3：按运营申请、独立风控审批、S3→S2→S1→S0 恢复；阶段恢复不创造新的交易权限。

## 部署边界

这是单用户本地研究和模拟交付。WEB-001新增仅本机访问的本地研究HTTP接口，不开放真实券商、审批或风险配置写入。角色字符串是进程内契约，不是具备身份认证的生产审批系统；JSON 的文件级锁、冲突检测和原子替换也不是跨文件数据库事务。目录矩阵及真实资金阶段的未关闭项见 `docs/DELIVERY.md`，不能将演练通过解释为实盘准入。

## 网页工作台（WEB-001）

WEB-PERF-003更新：行情权限开启时工作台自动连接关注行情；用户暂停会保存在本浏览器，需点“开启行情推送”恢复。K线与报价分开加载，报价失败不会再直接阻止K线；两者各自失败均明确提示。更新后重启原网页服务再刷新，否则旧进程仍使用慢查询路径。诊断证据、延迟样本及真实来源未验收边界见docs/WORKBENCH_FIX.md。

QUOTE-001：独立行情默认由QUOTE_NETWORK_ENABLED控制，本机本轮已启用；重启服务后点“刷新关注行情”或“开启行情推送”，才按当前选股/自选/模拟持仓最多5只查询。报价约5秒、K线60秒，非逐笔行情；来源时点过期会提示，暂停/隐藏页面停止订阅轮询。不调用LLM/Tavily，不修改真实账户。接口、故障及回滚见docs/QUOTE_DELIVERY.md。

更新新增静态资源或后端路由后，需要重启原网页服务进程；只刷新浏览器不会更新内存路由表。若页面一直停在读取资料，先使用“重新打开工作台”；若模型配置提示加载失败，请确认没有运行中任务后，在原服务终端停止并重新运行 `npm run web`。不要清理资料或密钥。故障证据与离线回归见 `docs/WEB_BOOT_FIX.md`。

运行 `npm run web`，打开 `http://127.0.0.1:3210`；可显式设置`WEB_PORT`（1024–65535）。无依赖安装或构建，只绑定127.0.0.1，禁止通过代理公开；退出进程停止服务。

查询只读本地记录，分析/研究/回放任务强制本地数据及`useLlm:false`，不提交订单。没有提供商编辑、试连、外部采集或实盘写路由。已有`workflow.lock`时保留锁并提示失败，按上面的人工恢复流程处理。

任务列表只在进程内，重启清空；已存分析、周期、审计保留。主题、自选、配色仅存浏览器。完整接口与预留功能见`docs/FRONTEND_DELIVERY.md`。

可选浏览器验收：已有Playwright时运行`node scripts/test_web_ui.js`；可将`PLAYWRIGHT_MODULE`设为已安装`playwright/index.mjs`绝对路径。脚本使用本机Edge，无下载，仅存截图，不执行实际工作区研究写任务。
## PAPER-AUTO-001 / 2026-11-30：模拟交易使用更新

当前要求Node.js24+。`npm run web`开放本机网页模拟账户；顶部模式初始化虚拟资金，在持仓页配置AI托管并两次确认后才按计划模拟买卖。真实券商未接入，不执行真实订单。手动下单、挂单撤销、条件清仓、问答、路由模板和显式备用模型现已实现；以下旧阶段的未接入描述不再代表最新状态。

暂停使用页面“紧急暂停”，会停AI、撤AI挂单、暂停条件清仓，不撤人工挂单；停止服务在原终端按Ctrl+C。重启需重新开启AI托管，不重放收费工作。缺行情/资料/T+1可卖量时不成交，资金持仓损坏时保留记录并拒绝新交易。每股每轮一次主模型，已配置备用时可额外一次，两次可能收费。操作、API、数据备份范围、故障恢复及保守撮合限制见`docs/PAPER_AUTO_TRADING.md`。仅本机单用户单实例；不新增评测集或Loss实验。
