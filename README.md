# DSH Tool Router

> 私有开发快照 0.2.1，调试未完成，尚不适合公开发布。合并版的测试与实际运行证据见 [TEST_REPORT.md](TEST_REPORT.md)。

本包将工具路由与技能发现合并到一个 `dsh-tool-router` 包中，声明兼容 DSH runtime `>=0.2.1-rc.5 <0.3.0-0`、Cordis `>=4.0.5 <5.0.0-0` 和 Node.js `>=24`；上限排除相应大版本的所有预发布版和正式版。开发依赖固定为 DSH `0.2.2-rc.1` 和 Cordis `4.1.0`。工具路由默认开启；技能过滤默认关闭，需由用户主动开启。

`tool_router_search` 搜索当前可用工具，`tool_router_load` 按精确名称加载工具；加载后继续通过 DSH 原工具管线执行。`skill_search` 发现技能，原生 `skill` 负责执行。显式禁用设置和宿主权限优先；技能发现不可用时保留原生技能目录。

已安装的 DSH `0.2.2-rc.1` 源码支持通过 `when` / `resolve` 按步骤激活工具，也支持 `deferLoading` 与 provider 历史中的工具追加；它没有内置面向模型的 `tool_search` / `tool_load`。Native `describe` 会投影所有传入的工具定义，MCP 也会直接注册全部工具。

新版 Native 的实现候选由 Agent 持有官方 `NativeToolExecutor` 的子类，仅过滤 `describe`，执行沿用官方 `execute`。插件卸载时清除过滤回调，已有 Agent 继续使用原生声明和执行；管线由 Agent 持有至会话释放。rc.5 保留原有 assembly 路径，初始 PTC 模式跳过路由。该实现候选已通过两组自动化矩阵，构建包已通过隔离宿主安装和 ready 检查，并已通过官方 CLI 完成正式升级；正式 GUI 和真实请求仍待验收，详见测试报告。

已运行的 Agent 切换宿主 Native / PTC 模式后，需要新建会话或重启才能应用对应行为；不使用私有 getter 或代理。

工具设置保存在 `storages/tool-router/settings.json`，技能设置保存在 `storages/skill-router/settings.json`。启动不会重写现有设置。管理接口使用各自的 `toolRouter.invoke`、`skillRouter.invoke`，同一配置页面提供“工具”和“技能”标签。

工具声明预算默认为 128 KiB，仅计工具声明；技能不计入该预算。已有 rerank 默认关闭，已有凭据保留。核心工具按精确名称配置，不能将所有 `ops_*` 一概视为核心工具。在原有核心名单上新增 `ops_bash`、`ops_read_files`、`ops_grep`、`ops_glob`、`ops_inspect_local_file`、`working_directory` 和 `skill_search`。

声明范围内的小版本更新无需仅因版本号变化而重新打包；若宿主 API 变化，仍需针对变化适配。声明范围内的其他版本允许加载，但并未逐版实测；具体测试组合和结果见测试报告。本包不自动下载或自更新，也不豁免大版本兼容限制。

## 安装与恢复

先停止 DSH，备份插件清单、锁文件及上述两个设置文件，再通过官方插件管理器安装合并包，并在隔离环境验证。当前正式 profile 没有独立技能路由插件；其他环境若安装过该插件，应先通过官方管理器停用它并保留设置，再启用合并包。不要使用 HMR 或手工修改宿主文件升级。

旧 rc.2 安装包与 rc.5 不兼容，不能作为 rc.5 的回滚包。需要恢复时停用合并插件，恢复原生行为，或通过官方管理器安装经确认兼容的版本；按备份恢复清单、锁文件和设置。

本项目不推送或发布。接力与待办见 [docs/HANDOFF.md](docs/HANDOFF.md)，历史版本证据见测试报告。
