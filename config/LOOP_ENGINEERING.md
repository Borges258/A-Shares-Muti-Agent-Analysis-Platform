# 配置 Loop Engineering

DOMAIN-COLLAB-001 / 2026-11-30：新增工作目录内COLLABORATIONS_FILE及示例，默认var/data/collaborations.json。协作读取既有已存逐角色分工及共享用量，不改用户.env/密钥/额度/路由；本工作流显式剔除备用，物理请求至多3次。兼容、失败及回滚见docs/DOMAIN_COLLABORATION.md。

MODEL-ROUTE-FIX-001 / 2026-11-30：运行配置显式输出workspace/env来源和revision，已存提供商/启用/分工继续优先，不自动改写用户八路由或.env；v1加密文件兼容。验收与恢复见docs/MODEL_CONFIGURATION.md的1.1.0及tests/ACCEPTANCE.md。

PAPER-AUTO-001 / 2026-11-30：统一模型配置新增可选fallback路由引用，不默认备用；校验提供商/目录/凭据及禁止同模型自回退。备用目标参与研究缓存指纹，仍不暴露密钥；模拟参数只在产品库保存，不改.env或真实预算。版本兼容/失败/回滚及验收见docs/PAPER_AUTO_TRADING.md。

MANUAL-OPEN-001 / 2026-11-30：本机.env显式开放手动联网权限，默认加载器仍支持离线与紧急停用；新增base_url兼容、TAVILY_UNLIMITED/BUSINESS_UNLIMITED显式解除累计总量限制。网页已保存设置继续优先；不更换密钥，不自动开启计划。见docs/MANUAL_ACCEPTANCE.md。

RESEARCH-READY-001 / 2026-11-30：用户明确授权取消LLM总额度；增加LLM_UNLIMITED显式开关，本机设为true，保留单请求保护/并发/超时/去重和用量留存，不扩大付费启用或资金权限。网页确认后的产品服务设置覆盖对应采集/调度环境项，带版本冲突检查，未保存仍读环境默认。详见docs/PRE_RELEASE_READINESS.md。

- 输入：用户提供的 `.env`、显式环境变量及业务域规定的参数。
- 循环：读取 → 校验类型/路径/引用 → 构造只读配置 → 离线诊断 → 有界运行 → 复核变更。
- 硬门：密钥不序列化或打印；缺配置不猜供应商/模型；数据网络默认关闭；任何真实资金模式拒绝启动。
- 输出：只读运行配置、无密钥的路由/额度状态、明确配置错误。
- 失败行为：无效路径/限额/供应商引用立即失败，不进行网络探测来修复。
- 变更规则：配置接入必须有 `.env.example`、离线验收及兼容性说明；生产风险参数仍由所属业务域批准。
- 本轮记录：LOCAL-SYSTEM-002，2026-11-29；新增离线工作流文件、数据网络开关和持久化每日 LLM 限额，未修改用户 `.env`。
