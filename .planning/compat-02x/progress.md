# 进度日志

## 会话：2026-11-04

### 当前状态
- **阶段：** 1 - 需求与发现
- **开始时间：** 2026-11-04

### 已执行操作
-

### 测试结果
| 测试 | 预期 | 实际 | 状态 |
|------|------|------|------|

### 错误
| 错误 | 解决方案 |
|------|---------|

## 2026-11-04
- 已恢复上一轮计划，旧正式300K/可见UI未测边界保留。
- 只读接口研究已分派；新旧两版本矩阵取代仅改精确版本号。

- 新版精确开发依赖安装完成，发布依赖改为范围；原版rc.5开发依赖保留用于同代码回归。
- 官方CLI已创建隔离profile；用户确认退出且进程核验通过，受影响文件与0.2.0包已备份。
- 合同研究确认宿主semver含预发布；上界<0.3.0-0阻止0.3.0预发布越界。

## 2026-11-05 继续
- 新版selectExecutor在公开类型中为private，已排除直接调用方案；生产以最终公开schema呈现判别模式，旧版保留modeFor。
- 新版native/PTC执行由官方独立executor提供，现有测试host需要挂载官方executor并使用批调用；与源码适配分开在独立树完成。
- 不增加自定义loader、宿主修改或供应商特有声明。

- 新版原始100项回归已定位为85通过/15失败：旧package精确版本断言1项，其余14项为已移除的测试宿主mode配置；先按官方executor更新夹具。
- 研究结束：Cordis4.1的本插件Service/注入/fiber状态未发现破坏；核心差异为工具呈现与批执行契约。
- 模式检测最终采用公开装配结果与registry schema匹配，不调用private selectExecutor；未知呈现保留原声明并说明未启用。

- 受限子进程PATH无python，已用PowerShell原生文件API完成精确白名单编辑，不安装工具或调整系统环境。

## 真实SDK边界阻塞
- 独立review与真实106项测试一致确认：新版system-prompt/assemble只允许改PromptPresentation，tools在hook后附加；当前模式适配不能在真实请求中生效。
- 新版完整回归95/106，11项技能/路由真实失败；合成模式测试8项通过不足以验收。
- 兼容代码与fixture保留在隔离分支，尚未打包或写入正式profile。
- 已向用户提出官方Native扩展方案，仅重载schema声明、继承官方execute，等待是否调整原不引入执行器边界的选择。

## 2026-11-05 用户追问与恢复
- 用户要求继续，并确认新官方是否支持 tool-search 渐进加载；已用实际 ASAR 和同版本依赖复核，结论为有底层条件/延迟接口、没有默认完整工具搜索加载功能。
- 源码查询 Electron GUI 标准输出不可见，改为只读结果写到忽略的 qa/compat-02x/native-search-shipped.txt，未启动桌面。
- 旧 rc.5 矩阵：105/106，唯一失败为测试 PTC helper 缺 systemPrompt 注入；verify:runtime 与 verify:merged 通过，后者98554B降至2197B（97.77%）。尚不能将新版95/106失败包发布。
- 用户先前已批准官方 Native 扩展，继续收敛其公共配置路径。

## 2026-11-05 Native 扩展验证
- 集成源码提交 4dcadee/a223431，使用 Agent 注入上下文持有官方 Native 子类；不覆盖 execute，不改宿主和用户 patch。
- 定向真实请求：停用后同会话恢复声明与执行、技能搜索/原生加载、显式技能、缺入口回退和初始 PTC 共9项通过。
- verify:merged 新版通过：37工具98554B → 4工具2197B，97.77%降幅，4次确定性请求，官方 DSH MCP 客户端和本地只读 stdio fixture。未使用外部模型或凭据。
- 完整新版回归104/107：其余3项为 skill-host 的假 Agent 无 inject，并非真实请求链路失败，正在换为公开 Cordis 作用域夹具。
- 独立代码复核发现 P1：已有 exact-scope Native 执行器会发生重复注册；新增冷态/热挂载回归均准确失败，修复按 Agent 跳过，不能用宽 catch 隐藏其他错误。
- verify:runtime 的真实作用域脚本修订 bb0526a（工作者验证2430B→1985B），根分支后续与最终源码一并验收。

## 最终自动化矩阵
- 新版 DSH0.2.2-rc.1 / Cordis4.1.0：109/109通过，0失败。
- 同源码 cf276b6 的旧版 rc.5 / Cordis4.0.5：107通过、2项新版自有执行器冲突用例跳过，0失败；verify:runtime 和 verify:merged 均通过。
- 新版 verify:runtime 再验通过2430B→1985B；项目语法检查48文件通过。
- 已有 exact-scope Native 的两项冷态/热挂载失败修复提交3e7ba06，其他会话继续路由；无宽 catch。
- 正式 profile 升级前当前5个已存在受影响文件另存 install-backup-final；尚未写正式配置。

## 打包与宿主激活
- 包已生成 dsh-tool-router-0.2.1.tgz（25文件），通过官方 dsh plugin 命令装入隔离 profile。
- 实际安装目录的 ASAR 后台宿主 ready；探针确认路由 entryState=2、3个入口注册、两个管理命名空间可读、skills默认关闭、loader.import可取得官方Native类。
- 直接启动隔离 desktop-host 时遥测条目缺serviceVersion，连带product-analytics pending；不属于路由插件，未调整，不能把此探针称为完整桌面UI验收。
- 正式进程门禁第一版误匹配了含查询文本的pwsh.exe自身，正式安装未开始；已限定真实DeepSeek程序/node宿主进程，确认无目标进程后才启动官方升级。

## 交付检查点
- 正式官方升级退出码0，已安装0.2.1，依赖变化只有dsh-tool-router，bundle仍仅1项；用户patch与工具策略hash不变，原无技能配置文件仍无该文件。
- 可安装包位于规范源码目录；完整源码及自动化报告保留本地提交，不推送、不发布。
- 用户最新明确：dsh-ops由用户检查更新，必要时自行暂时禁用，本轮停止该插件相关处理。
- 未启动正式GUI或真实provider验收；约300K总上下文、实际缓存/耗时、真实rerank与billion-context兼容继续列为未测，不能宣布300K已解决。

## 规范工作区收尾
- 已将适配分支快进合并到规范 main，保留既有未推送提交；不推送远端。
- 同步开发依赖时发现 group1.0.5 的Cordis~4.0.5 peer冲突；只读核对实际宿主为group1.1.0/Cordis4.1.0后，精确对齐group1.1.0。严格peer解析安装成功，规范工作区完整109/109与verify:merged再次通过。
- 最终可安装包：artifacts/dsh-tool-router-0.2.1.tgz。正式profile此前安装的0.2.1包继续保留；其19个运行文件与最终源码全部hash相同，最终包仅同步开发依赖元数据及交付文档，不重复打扰正式profile。
- 两份安装包都保留在本地，已安装包路径不被覆盖，避免旧lock完整性记录失效。
- 曾出现PowerShell foreach直接接管道的解析错误，改为先收集结果后汇总；未发生正式写入。
- 下一步仍仅为用户正式冷启动/真实provider的UI、总输入及缓存验收；dsh-ops完全交由用户处理。
