# 命令入口 Loop Engineering

AUTO-CHAIN-FIX-001 / 2026-12-01：离线模拟盘浏览器验收明确选择缓存模式，检查模型百分比与期限、后台新预测轮询更新无新增调用、主动预测确认前不计费，保存1280px明暗截图；临时数据与合成上游，不改真实账户/服务。验收及恢复见tests/ACCEPTANCE.md、docs/AUTONOMOUS_PAPER_CHAIN.md。

DOMAIN-COLLAB-001 / 2026-11-30：扩展test_web_ui.js验证默认零调用协同研究、逐轮简报、持久历史、完整性核对和文字导出，含双主题1280px截图；使用隔离根目录及合成传输，不写用户配置/预算/账户，不新增真实联网入口。费用/失败/恢复与验收见docs/DOMAIN_COLLABORATION.md和tests/ACCEPTANCE.md。

MODEL-ROUTE-FIX-001 / 2026-11-30：离线网页验收扩展分工草稿、八角色应用、重新读取和中文鉴权提示，断言保存/切换不调用模型、诊断只用所选提供商。临时工作区/合成传输，未探测真实接口或改用户配置；实际结果和恢复见tests/ACCEPTANCE.md、docs/MODEL_CONFIGURATION.md。

PAPER-AUTO-001 / 2026-11-30：web入口文案区分显式AI模拟托管与不可用实盘；新增test_paper_ui.js离线浏览器功能验收，临时隔离工作区、合成行情/模型，不写用户模拟账户或调用真实上游。按用户要求不准备评测集/Loss实验，运行/故障边界见docs/PAPER_AUTO_TRADING.md。

- 输入：显式 CLI 参数及校验后的运行配置。
- 循环：校验参数 → 获取所属业务域入口 → 执行有界任务 → 输出摘要/产物路径 → 返回退出状态。
- 硬门：默认入口离线；不自动开启数据网络或 LLM；不覆盖 `.env`；演示/演练写隔离目录；不能在 CLI 内伪造实际授权。
- 输出：状态、原因、稳定对象 ID、报告位置和非零失败退出码。
- 失败行为：关键输入不足、回放不一致或状态损坏时显式失败；不自动刷新端点来掩盖错误。
- 变更规则：新增入口同步维护 package.json、运行手册及必要验收；领域规则保留在领域模块。
- 本轮记录：LOCAL-SYSTEM-002，2026-11-29；新增 start/status/demo/replay/research:offline/exercise:paper，保留原有显式采集入口并接入网络策略。
