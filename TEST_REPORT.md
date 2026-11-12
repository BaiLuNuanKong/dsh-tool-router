# 测试状态：0.2.1 兼容范围升级

声明兼容 DSH `>=0.2.1-rc.5 <0.3.0-0`、Cordis `>=4.0.5 <5.0.0-0`、Node.js `>=24`；开发依赖固定为 DSH `0.2.2-rc.1`、Cordis `4.1.0`。上限排除相应大版本的预发布版和正式版。

更新日期：2026-11-05。两组矩阵使用相同代码：

- DSH `0.2.2-rc.1` + Cordis `4.1.0`：`npm test` 109/109 通过。
- DSH `0.2.1-rc.5` + Cordis `4.0.5`：109 项中 107 通过、2 跳过、0 失败；跳过项为旧 API 不具备的新精确作用域执行器冲突测试。
- 两组 `verify:runtime` 均为 2,430 B → 1,985 B。两组 `verify:merged` 均使用真实 DSH LlmRuntime 和官方 MCP 本地只读 stdio fixture：37 个工具、98,554 B → 4 个工具、2,197 B，减少 97.77%，共 4 次请求；未调用外部模型或使用凭据。
- Native 卸载后同一 Agent 的原生执行验证通过；精确 Native 所有权、冷暖态冲突修复仅在新版验证通过。初始 PTC 行为保留，运行中切换模式需要新 Agent。
- 已检查实际 `0.2.2-rc.1` ASAR：没有内置面向模型的 search/load；`when` / `resolve`、`deferLoading` 属于底层能力。

包由通过 SDK 测试的源码构建；以下为打包后的宿主和安装记录：

- 隔离环境通过官方 CLI 安装成功，实际 ASAR 在 Desktop host 达到 ready。探针显示 entryState 2、3 个工具均已注册、2 个 remote 的 snapshot 可读，技能过滤默认为 false；通过 `Loader.import` 确认官方 Native 导出可用。宿主另有两条无关 telemetry 警告（serviceVersion 缺失、productAnalytics pending）；这不代表完整 Desktop UI 验收通过。
- 正式环境通过官方 CLI 从 0.2.0 升级至 0.2.1，退出码 0。安装后清单仅 router 依赖变化，bundle 数为 1；`cordis.patch` 和工具设置哈希未变，原本不存在的技能设置仍不存在。
- 安装器同时报告既有 `dsh-ops` 0.4.4 被 runtime 0.2.2-rc.1 拒绝；未对其豁免、停用或适配。

2026-11-12 用户反馈：插件在 DSH 0.2.2-rc.2 仍可用。本机 CLI 确认为该版本，自动化矩阵仍为上述两组。正式 GUI、真实 provider 的约 300K 总输入、真实 rerank 服务及 billion-context 兼容性仍待验收。

以下为 0.2.0 历史记录，仅适用于当时记录的环境和构建。

---

# 测试状态：0.2.0 合并版

私有开发，验收未完成。目标环境为 runtime 0.2.1-rc.5、Cordis 4.0.5、Node.js >=24。

- `npm test`：100/100 通过；语法检查覆盖 43 个文件。打包后的真实 Client Remote 验证双命名空间和单页面激活，以及 slot 注册失败后的撤回。revision conflict 错误码丢失已修复，并新增回归测试。
- `npm run verify:merged`：真实 DSH LlmRuntime 经 DeterministicAdapter 组装请求，声明由 37 个工具、98,554 B 降至 4 个工具、2,197 B，减少 97.77%。四步流程完成搜索、加载，再通过原 DSH MCP client SDK 的 stdio 只读 fixture 执行。未调用外部模型或使用凭据，不代表正式环境约 300K 总 token 或缓存情况。
- 合成 benchmark：354 个工具、125 个 REA 工具，185,344 B 降至 5,106 B，减少 97.25%。181 KiB 指整个目录；单条精确 181 KiB schema 在默认 128 KiB 预算下的超额测试 9/9 通过：返回紧凑结果且不含 schema，下一步携带原 schema。
- 实际发布构建的 rc.5 隔离宿主通过官方 CLI 安装 0.2.0 并达到 ready，无 router 加载错误；另有两条无关的产品 telemetry 配置警告。正式 DSH 已退出，六个受影响文件及旧安装包已备份；正式冷启动会话的总输入与缓存待测，安装记录见本轮 progress。
- 目标为工具声明至少减少 70%、冷态不超过 50,000 B，不等同于 token 或速度目标。真实可见 UI 验证受工具阻碍，正式环境测量、真实 rerank 服务和 billion-context 兼容性仍待验证。

以下为 0.1.5 历史记录，仅适用于记录的 rc.2 环境，不能作为 0.2.0 通过依据。

---

# 测试状态：0.1.5 私有开发快照

更新日期：2026-10-19。调试未完成，不适合公开发布。
本文件为脱敏摘要；原始会话、profile、截图、备份和日志仅保存在本机，不随仓库上传。

## 环境

- Windows DSH Desktop 44.7.0。
- DSH runtime 0.2.1-rc.2、Cordis 4.0.5、Node.js 24.21.0。
- 路由仅对 Native 模式启用；其他环境没有完成验收。

## 自动化验证

```powershell
npm ci --legacy-peer-deps
npm run build
npm test
npm run check
npm run verify:runtime
npm run benchmark
```

最近确认：37/37 测试通过，源文件语法检查通过，运行时工具管线探针通过。
用例覆盖配置原子保存和修订冲突、按作用域检索、分页、加载、预算淘汰与保护、
rerank 错误回退和取消，以及真实 Cordis/Client Remote 中的客户端激活和撤回。
这些结果不替代用户环境的完整端到端测试。

## 已完成的真实验证

- 真实 Desktop 成功启动，插件组件显示运行中；权限与模型选项栏可见。
- 实际配置页面能通过 Typert 读取工具目录和预算。
- 一次真实首步请求包含 12 个工具，工具声明 JSON 数组为 10,476 B。
- 同一步输入含缓存共 14,675 tokens；未重现此前首轮约 300K 的情况。
- 与之前记录的 345 工具、933,902 B 声明相比，声明体积减少 98.88%。
  不把字节降幅等同于 token、延迟、费用的同比降幅。
- 配置保存后运行中的会话移除 write 的声明；加载返回 loaded 后，下一次请求恢复其 schema。
- 原 write 成功写出报告，原 read 成功回读报告前部。
- 另一延迟工具 ops_bash 也完成加载、下一步声明披露和只读命令执行。
- 大型 REA schema 的离线回放可以搜索并加载：单项 186,183 B，报告 oversize=true。
  这不是对真实 REA 执行的验收。

## 已修复的问题

- 对齐真实宿主的精确 DSH runtime 和 Cordis 版本。
- 去除服务端入口对 profile 无法解析的宿主包静态导入。
- 前端先挂载 Remote，再通过明确注入 remote.toolRouter 的子作用域注册页面；
  修复缺少依赖声明导致的启动失败。回归测试使用打包后的客户端入口与真实 DSH 客户端服务。

## 已知问题与未完成验收

- billion-context 的 compress 返回消息引用解析错误。已确认工具归属和错误返回，
  未定位根因，尚不能排除两插件交互影响；不将其压缩操作算作成功用例。
- 第二轮复用了既有会话，未重复验证重启、恢复和 fork 后的冷态加载集合。
- 真实 MCP 原工具执行、权限审批、取消、图片结果、跨会话隔离仍需补齐端到端验收。
- 真实长会话的预算压力、并发加载和冲突插件组合仍需补测。
- rerank 仅完成模拟协议测试；尚无真实服务凭证验收，默认保持关闭。
- 合成 benchmark 的 181 KiB 是整个目录大小，并非单个工具大小；
  单项大型 schema 的验证采用上述真实目录离线回放。
- 精确版本以外的 DSH 不作兼容承诺。没有发布插件市场或 npm。

## 恢复

停用路由插件可恢复 DSH 的原工具披露方式；插件不注销工具所属插件或 MCP。
卸载前先清除可选 rerank 凭据，备份 profile 自有设置，再停用和卸载。
近期加载集合只保存在内存中。详细使用与停用说明见 README。
