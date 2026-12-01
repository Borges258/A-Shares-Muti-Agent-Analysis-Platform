# PAPER-AUTO-001：AI模拟交易功能交付

日期：2026-11-30。基于0.2.0，新增虚拟账户/条件提醒/问答协议v1。授权依据：用户要求完善功能并跑通验收，不准备评测集或Loss实验；自动交易先使用模拟盘，预留真实A股接口。本说明更新此前“网页不能模拟下单、问答/备用模型未接入”的历史状态，不扩大真实资金权限。

## 当前可用链路

程序定时/手动采集新闻财报公告 → 持久情报缓存 → 独立最新报价与K线 → 固定时点七Agent规则研究 → 已配置synthesis模型产生方向假设 → 独立模拟风控 → 虚拟委托撮合 → 现金/持仓/成交原子落库 → 网页持仓、盈亏、K线B/S与决策依据。

普通投研计划和自动模拟交易是两个独立入口：投研任务本身不下单；只有明确开启模拟托管，或单独确认人工/价格条件模拟委托，才能改变虚拟账户。七个规则Agent不等于七次收费模型推理；按需专家使用各自路由。

## 使用

1. Node.js 24+，在项目目录运行 `npm run web`。旧服务需先在原终端按Ctrl+C，再启动新版；浏览器Ctrl+F5重新加载。
2. 本机打开 `http://127.0.0.1:3210`，顶部交易模式 → 确认初始化模拟资金。初始化后禁止覆盖旧账户，不连接真实券商。
3. “我的持仓与交易”可模拟买卖、撤销当日限价挂单、刷新账户并查看成交依据。
4. “AI托管设置”分别填写允许AI买入、允许AI卖出的股票，设置间隔、单笔限额、单股/总仓位、止盈止损；需要新资料时勾选程序采集，Tavily另行勾选。两步确认后才自动运行。
5. 顶部、持仓页或风控页“紧急暂停”停用AI交易、撤销未成交AI挂单并暂停条件清仓。人工挂单不自动撤销，需单独撤单。已发出的模型请求可能继续收费。
6. 重启后AI托管自动关闭，保留账户全部记录。条件清仓也暂停，需重新创建确认；不重放停机期间的模型工作。

不会替用户初始化正式工作区模拟资金或自动启用付费托管。本轮测试只初始化临时隔离账户。

## 交易与成本边界

- 模拟时钟按北京时间。仅周一至周五9:30–11:30、13:00–15:00连续时段撮合；休市日期可人工配置，不含完整官方交易日历和集合竞价。
- 报价要求当日、非未来、60秒内、非失败/过期状态，且有正价格与成交量；不满足则拒绝，不用旧缓存假装成交。持仓缺有效估值时不增加风险。
- 买入按100股整数手，科创板至少200股；卖出按T+1可卖数量及挂单冻结检查。此为保守模拟规则，非完整证券规则引擎。
- 市价为带可配置滑点的即时快照模拟委托，不满足则失效；限价挂单当日有效，可撤单，后续新报价满足才成交。
- 涨跌限制优先采用来源上/下限字段，否则用主板/ST/创业板科创板/北交所近似；涨停买入、跌停卖出不假设成交。未覆盖新股无涨跌限制、逐标的特殊规则。
- 全量快照撮合，不模拟盘口排队、逐笔流动性、部分成交或真实市场冲击。佣金、最低佣金、卖出税费、滑点是可配置实验假设，不声称等同券商账单。
- AI的UP仅允许买入授权列表；DOWN、止盈止损仅允许卖出托管列表。RANGE/INSUFFICIENT及缺资料均不买入。止盈止损仍受T+1和交易条件限制。
- 每轮对买入/托管列表并集逐股处理，各列表最多5只；每股通常一次synthesis主模型预测，只有显式配置备用且网络/超时/429/5xx错误时再尝试一次。两次均可能收费；无效模型输出不切换，无循环重试。Tavily为额外选择。
- 默认不改变用户总额度设置；仍保留输入/输出大小、超时、去重和有限并发保护。后台自动模拟与网页研究任务互斥，避免两套流程同时请求模型。不同时间的新输入可能产生新收费请求，应自行设置合适的股票数及检查间隔。

## 持久化、对账、失败恢复

`PRODUCT_DATABASE_FILE`所指SQLite产品库中，`paper-account`保存账户v1：initialCash/cash/positions(lots)/orders/fills/decisions/attempts/settings/epoch。整份账户状态在同一SQLite事务中比较revision后提交，防止资金成功但持仓未保存；未知委托或对账不一致拒绝新交易。数据库revision为保留字段，不接受业务payload覆盖。旧研究JSON和旧正式模拟演练券商不迁移、不删除。

clientOrderId持久幂等，同ID不同委托内容拒绝；AI使用forecastId构造稳定下单键，重复预测不会重复成交。慢模型返回后重新获取行情、核对账户、配置epoch和模型revision；暂停或配置变化使旧结果失效。故障不会清空账户重建。重启将未结束模拟尝试和决策标为中断/已知订单状态，不自动重复收费或猜测成交。

资金、费用、持仓批次、数量与成交记录检查失败时保留资料并拒绝执行，请停服核对。今日盈亏使用前收价及当日成交/费用重建，累计盈亏含虚拟费用；行情不足显示未知，不编造收益。

其他产品状态：`price-alerts`保存一次性价格提醒/模拟条件清仓，`chat:<symbol>`保存最近100条问答，`model-presets`保存quick/deep/balanced用户自定义路由模板（不存API Key、不猜测模型能力）。密钥仍使用原加密配置和本机vault key。

已有ProductStore数据库快照覆盖上述SQLite状态；它不是全工作区备份。研究JSON、行情/情报缓存、预测输入、预算、审计、`.env`及model-vault.key仍需停服后一并安全备份。恢复应先复制到独立目录验证，不覆盖原档；本轮没有新增未经验证的整库备份/一键恢复界面。回滚先暂停AI及条件清仓并停服，保留整个数据目录；旧版不理解新模拟账户时不得当空账户继续交易。

## 后端接口

均以`/api/v1`为前缀；POST要求本机Origin、JSON和x-workspace-token，会返回中文可处理错误，不向页面回传密钥。

| 方法 / 路径 | 功能 |
| --- | --- |
| GET /paper/account | 模拟资金、持仓、委托、成交、近200决策、设置、真实适配器能力 |
| GET /portfolio | 初始化后投影新模拟账户，未初始化保持明确空状态 |
| POST /paper/initialize | initialCash、confirm:true；一次性初始化 |
| POST /paper/settings | 完整设置、revision、confirm:true；保存模拟权限/风控 |
| POST /paper/orders | symbol/side/quantity/type/clientOrderId/confirm:true；限价另需limitPrice |
| POST /paper/cancel | orderId、confirm:true；撤销未成交虚拟委托 |
| POST /paper/pause | 空对象；暂停AI和条件清仓，不等待模型 |
| POST /paper/reconcile | 空对象；核对模拟现金、持仓和成交状态 |
| POST /paper/refresh | confirm:true；异步刷新行情、匹配挂单、更新估值 |
| POST /paper/run | confirm:true；已授权模拟托管运行一轮异步任务 |
| GET /price-alerts | 价格条件及触发/阻断状态 |
| POST /price-alerts | symbol/direction(ABOVE或BELOW)/price/action(NOTIFY或PAPER_SELL_ALL)/confirm:true |
| POST /price-alerts/cancel | alertId、confirm:true |
| GET /chat/history?symbol= | 股票问答留档 |
| POST /chat/ask | symbol/question/requestId/confirm:true；异步一次问答，不执行交易 |
| GET /llm/presets | 路由模板及revision |
| POST /llm/presets | revision/key/routes/confirm:true；校验模型目录引用后保存 |

异步入口返回202和jobId，用既有GET /jobs/:id查看实际阶段。行情仍走独立/quotes快照/SSE链路；交易页面读持久账户并关联最新报价，不把新闻缓存当作实时行情。

交易时段有持仓或挂单时，模拟账户后台约10秒独立刷新报价，不依赖开启AI，也不调用LLM；前端约10秒重新读取本地估值，单纯报价变化同样刷新资产和盈亏，不要求订单revision变化。页面编辑/弹窗/按键过程中推迟重绘，避免吞掉操作。上游冷却、延迟、失败仍以实际来源时点为准，非交易所逐笔实时服务。模型调用前失败的尝试也在模拟执行记录显示，不把无委托误报为已成交。

## 真实A股接入预留

`execution/broker_contract.js`定义account、positions、orders、fills、submit、cancel、reconcile及幂等、累计成交、UNKNOWN禁止重试和独立真实授权要求。PaperAshareBroker实现该契约；LiveAshareBroker全部执行方法明确抛出LIVE_DISABLED，连接/可执行能力始终false。没有真实券商传输，也没有网页实盘开关。

正式七关准入、证据核验与真实资金风控原样保留；实验模拟账户不会伪造通过这些门禁。真实券商适配、完整交易日历、除权企业行动、官方数据商业授权、多用户安全和部署灾备属于后续独立范围，不能将本轮跑通视为已完成生产上线。

## 验收口径

只验业务能否跑通及失败时能否可靠停止，不新增评测集、模型质量基准、Loss计算、自动调参或收益承诺。原有预测到期机械回看保留，不扩展成评测实验。测试传输、供应商密钥、行情与资金均为合成隔离输入，真实外部请求为0。

核心证据：tests/ai_paper_account.test.js、tests/paper_support_flows.test.js、tests/model_configuration.test.js、tests/product_readiness.test.js；网页证据：scripts/test_paper_ui.js及scripts/test_web_ui.js，截图位于var/web-preview。最终结果见tests/ACCEPTANCE.md。
