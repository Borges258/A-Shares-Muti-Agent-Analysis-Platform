# 本地持久化 Loop Engineering

PAPER-AUTO-001 / 2026-11-30：paper-account v1把虚拟现金/持仓批次/委托/成交/决策同事务CAS保存；产品库另存条件提醒、问答和路由模板。不迁移或删除旧JSON。revision归SQLite所有，业务payload不能覆盖；对账失败拒绝执行而不重建空账户。已有产品快照包含这些状态但非全工作区备份；恢复/回滚及故障验收见docs/PAPER_AUTO_TRADING.md和tests/ACCEPTANCE.md。

RESEARCH-READY-001 / 2026-11-30：新增Node24内置SQLite产品库v1，WAL/FULL、事务、设置修订比较、任务阶段/中断恢复、产品范围备份及完整性检查；不自动重放付费任务，不删除/迁移旧研究JSON，不包含模型密钥。版本、失败与回滚见docs/PRE_RELEASE_READINESS.md，离线证据见tests/product_readiness.test.js。

- 输入：业务域已校验的可序列化状态、工作目录内路径和预期文件版本。
- 循环：读取校验 → 检测旧版本 → 排他写锁 → 临时文件/刷盘 → 原子替换 → 释放自己的锁 → 重建验证。
- 硬门：损坏文件不当空数据；旧实例不能覆盖新状态；不能删除其他进程的锁；持久化失败不能向调用者返回成功。
- 输出：已提交 JSON、冲突/写入错误、快照哈希与可重建状态。
- 失败行为：保留旧文件并清理本次临时文件；残留锁需要人工检查原进程和数据后恢复，不盲目清理。
- 变更规则：并发、损坏、磁盘故障与恢复路径必须验收；JSON 不提供跨文件事务或真实资金灾备承诺。
- 本轮记录：LOCAL-SYSTEM-002，2026-11-29；新增写锁、内容版本检查、fsync、唯一临时文件及快照工具；证据见 `tests/system_acceptance.test.js`。
