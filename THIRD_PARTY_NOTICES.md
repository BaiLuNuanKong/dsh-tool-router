# 参考与归属

本插件参考下列 MIT 项目的公开设计；不是上述项目的官方版本，也不依赖它们同时安装。

- pan17/dsh-tool-manager：https://github.com/pan17/dsh-tool-manager 。参考按 Preset 管理、分组和会话隔离思路。
- Letter2025/dsh-tool-search：https://github.com/Letter2025/dsh-tool-search 。参考搜索、描述与渐进发现流程，以及专用 rerank 协议。
- DeepSeek Harness：https://github.com/deepseek-ai/deepseek-harness 。通过公开 Cordis、ToolRuntime、SystemPrompt、Credentials 与页面插槽接口运行；宿主依赖不打入分发包。

本目录实现为独立编写；没有复制上述项目的实现文件。Node.js 和 DSH 运行时由使用者提供，开发工具的许可见各自 npm 包。

合并版技能发现保留宿主原生技能执行接口；具体兼容性以本版本测试报告为准。
