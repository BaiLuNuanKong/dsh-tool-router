# Implementation contract

Node 24 ESM; no production dependency besides DSH peer services. Do not edit the real DSH profile or installation.

Settings: `{version:1,budgetBytes:131072,rerank:{enabled:false,endpoint:'',model:'',timeoutMs:3000},presets:{[presetId]:{tools:{[toolName]:{mode:'eager'|'deferred'|'disabled',group?:string,aliases:string[]}},groups:[{id,name,description}]}}}`. Missing tool modes use `isCoreTool(name) ? 'eager' : 'deferred'`. Router entrypoints always eager. Configuration contains no API key. Settings are profile-local.

Engine API: `new RouterEngine({getSettings,getCatalog,getPreset,getMode,getConflicts,rerank})`. `getCatalog(agent)` gives current scoped registry schemas (name/description/parameters); `getPreset(agent)` gives id; `getMode(agent)` gives native/ptc; `getConflicts(agent)` gives string[]. `rerank({query,candidates,limit,signal})` returns `{matches,mode:'rerank'|'main',failure?:string}` where candidates are compact entries. Engine exports `SEARCH_TOOL='tool_router_search'`, `LOAD_TOOL='tool_router_load'`; methods `beginStep(agent)`, `assemble(agent,assembly)`, `search(agent,{query?,group?,source?,cursor?,limit?},{signal}={})`, `load(agent,{name})`, `executionStart(agent,name)`, `executionEnd(agent,name)`, `guard(agent,name)` returning deny reason or undefined, `disposeAgent(agent)`, `snapshots()`.

Engine filtering only changes settled prompt assembly, never registry/owner plugin. Search respects the intersection of the last incoming settled assembly and the current scoped registry. Default search page 12, max 40; empty/no match falls back to paginated compact catalog. Search never activates tools. Load returns status, name, bytes, evicted, oversize (never full schema). New loads are pinned through next model step, executing calls pinned until completion; pressure returns budget_blocked if protected items prevent safe admission. A single >budget tool may be admitted after evicting all unprotected deferred tools; if protected others remain, return budget_blocked. Guard enforces disabled and deferred-not-loaded in native mode only. Conflict/PTC fail open: no filter or plugin guard; router entrypoints report inactive.

Each snapshot: `{id,preset,mode,baselineBytes,visibleBytes,managedBytes,budgetBytes,oversize,conflicts,loaded:string[]}`. One agent's state never affects another; no warm-state persistence.

Host UI service contract: snapshot request `{presetId?:string}` yields `{revision,settings,presets:[{id,name}],tools:[{name,description,source,bytes,mode,group,aliases}],sessions:[engine snapshot],rerank:{configured,enabled,mode,lastFailure?,lastCheckedAt?},compat:{runtime:'DSH Desktop 44.7.0',nativeOnly:true}}`. Save request `{expectedRevision,settings}`; key replace `{apiKey}`; key clear `{}`; test rerank `{endpoint,model,timeoutMs?}` (uses stored key, synthetic public documents only). Successful mutations return refreshed snapshot. No endpoint ever returns raw API keys. Native UI entry is plugins.bundle.config with key dsh-tool-router; use current DSH browser factory format. Client receives a transport function `api(method,args)`; methods snapshot/save/setKey/clearKey/testRerank. 两个命名空间通过各自的 `invoke` 方法传输 JSON；技能侧参数名为 `payloadJSON`。


## 合并版约束（0.2.0）

工具路由默认开启，技能过滤默认关闭并由用户启用。保留 `storages/tool-router/settings.json` 和 `storages/skill-router/settings.json`，启动不改写；两个所有者分别使用 `toolRouter.invoke` 和 `skillRouter.invoke`，页面提供工具、技能标签。`skill_search` 只负责发现，原生 `skill` 执行；发现不可用时保留原生目录。显式禁用和宿主权限优先。128 KiB 预算仅用于工具；已有 rerank 默认关闭且凭据保留。核心工具使用精确名称，不对 `ops_*` 整体匹配。原名单之外的精确核心名称为 `ops_bash`、`ops_read_files`、`ops_grep`、`ops_glob`、`ops_inspect_local_file`、`working_directory` 和 `skill_search`。

## 兼容范围（0.2.1）

声明 DSH `>=0.2.1-rc.5 <0.3.0-0`、Cordis `>=4.0.5 <5.0.0-0`、Node.js `>=24`；开发依赖固定为 DSH `0.2.2-rc.1`、Cordis `4.1.0`。实际测试范围见测试报告，声明范围内其他版本未逐版实测。
