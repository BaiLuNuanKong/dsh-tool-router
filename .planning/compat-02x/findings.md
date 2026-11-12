# 发现与决策

## 需求
-

## 研究发现
-

## 技术决策
| 决策 | 理由 |
|------|------|

## 遇到的问题
| 问题 | 解决方案 |
|------|---------|

## 资源
-

## 当前核验
- 干净 main HEAD 9027ab6，保留13个未推送提交；已建立隔离工作树。
- 新宿主 DSH 0.2.2-rc.1、Cordis 4.1.0；现包0.2.0精确依赖rc.5/4.0.5。
- 用户要求同系列小更新免重打包，采用有上界的范围，开发依赖仍精确固定便于复现。
- 用户已表示退出；正式写入前仍核对进程，不自动停止桌面。
- 保持工具路由默认开启、技能过滤默认关闭，保留两份设置和原生执行。

## 新版实际接口差异
- DSH0.2.2移除tools.modeFor，改为selectExecutor(scope)。需要实际执行器类型判别，并兼容旧modeFor，不能仅改版本声明。
- tools/execute、注册、schema和guard保留；研究者与实现者已同步新版契约。
- 模块解析使用普通依赖Junction，不引入自定义loader。

- 官方DSH门禁只验证engines.dsh或DSH peers，Cordis范围属于包管理器peer声明；本轮以实际4.0.5/4.1.0矩阵验证。
- 已准备仅隔离profile用的激活探针，检查实际entry active、三个模型入口和两个管理服务，不改正式patch。

## 必须调整的设计边界
- 新版PromptPresentation只含sections/contexts/variables；最终tools由SystemPrompt在waterfall结束后附回，覆写事件返回的tools。
- ToolsService未公开当前executor getter；公开工具provider只追加声明；llm/stream的循环请求为只读，不能从那里改模型载荷。
- source模式单测可通过，但真实106项有11项路由失败，不能当成新版已适配。
- 可行候选是官方NativeToolExecutor声明扩展（继承官方execute，仅改describe），需要用户确认原no执行器包装边界；不修改宿主/private方法。
- 用户确认前仅继续旧版矩阵与证据记录，正式profile保持0.2.0，不部署不可工作的宽范围包。
- 本次PowerShell中文引号插值失败后改用literal here-string，未写入损坏内容。

## 2026-11-05 官方渐进发现复核
- 用户已采用“官方 Native 声明扩展、继承官方执行”方案，原待批准状态失效。
- 当前实际安装仍为 DSH 0.2.2-rc.1，已只读核对 ASAR 中工具服务、Native 执行器、MCP 注册和默认 bundle。
- 没有官方模型侧 tool_search / search_tools / tool_load 发现与加载入口。Native.describe 对传入可用定义全部 projectToolSchema；MCP listTools 后直接注册全部定义。
- register 的 when/resolve 提供逐步骤条件准入；deferLoading/tool-addition 提供模型相关的延迟声明与缓存历史能力，均不自动执行检索、候选选择或按预算保留。
- 因此继续插件适配；实现前明确官方 Native 扩展的选择、PTC 和撤回生命周期，避免用私有 selectExecutor 或不可用的 assemble.tools 假过滤。

## 新版接入选择
- 采用 Agent 所有的官方 Native 子类，仅覆盖 describe；execute 保持官方实现。注册在 agent/created 的首次模型步骤之前。
- 插件停用时清空声明过滤回调，保留 Agent 所有的 Native 管线直到会话销毁，避免 setExecutor 注销后的 unavailable tombstone 以及在 inactive 插件上下文重建服务。
- 初始 PTC 会话不接管；同一运行中会话在宿主层切换执行器模式没有公开的安全跟踪接口，切换时使用新会话/重启，不能宣称热切换已兼容。
- 模型侧工具候选仍以宿主当前作用域与本步骤准入结果为边界；不改 when、不直接调工具函数体。
