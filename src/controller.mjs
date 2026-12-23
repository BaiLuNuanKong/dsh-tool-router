import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { ConfigStore, normalizeSettings, policyFor, isCoreTool } from './config.mjs';
import { RerankClient } from './rerank.mjs';
import { RouterEngine } from './engine.mjs';
import { hostManaged, projectSchema } from './presentation-mode.mjs';

export const CONFLICT_PACKAGES = ['dsh-tool-manager', 'dsh-tool-search', 'dsh-lazy-tools', 'dsh-progressive-tools', 'dsh-mcp-lazy', 'dsh-mcp-adapter', 'dsh-mcp-lens', 'dsh-tool-guardian', 'dsh-mcp-proxy'];
const SUPPORTED_RANGE = 'DSH >=0.3.0-rc.4 <0.4.0-0; Cordis >=4.2.1 <5.0.0-0';
const OTHER_ENTRYPOINTS = new Set(['tool_search', 'tool_describe', 'tool_call', 'tool_list', 'defer_execute_tool', 'search_tools', 'describe_tools', 'mcp_search', 'mcp_call']);
export const schemaBytes = schema => Buffer.byteLength(JSON.stringify(schema), 'utf8');
export function toolSource(name) { return name.startsWith('mcp__') ? (name.split('__')[1] || 'MCP') : '内置/插件'; }
function credentialRef(value) {
  if (typeof value !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]*$/u.test(value)) throw new TypeError(`credential ref "${value}" is invalid`);
  return value;
}

export class RouterController {
  constructor(ctx, profileDir, { store, fetchImpl } = {}) {
    this.ctx = ctx;
    this.store = store ?? new ConfigStore(profileDir);
    this.ref = credentialRef(`DSH_TOOL_ROUTER_${createHash('sha256').update(resolve(profileDir)).digest('hex').slice(0, 12).toUpperCase()}_RERANK_API_KEY`);

    this.runtimeConflicts = [];
    this.rerank = new RerankClient({ getSettings: () => this.store.get(), resolveKey: async () => (await ctx.credentials.resolve(this.ref))?.value, ...(fetchImpl ? { fetchImpl } : {}) });
    this.engine = new RouterEngine({
      getSettings: () => this.store.get(),
      getCatalog: agent => this.catalog(agent).map(schema => ({ ...schema, source: toolSource(schema.name) })),
      getPreset: agent => this.presetOf(agent),
      getMode: agent => this.stateFor(agent)?.mode ?? 'unknown',
      getRoute: agent => this.stateFor(agent)?.route,
      getExempt: agent => this.stateFor(agent)?.exempt,
      getConflicts: agent => this.conflicts(agent),
      rerank: request => this.rerank.rank(request),
    });
  }
  presetOf(agent) {
    return this.ctx.get('agentPresets')?.composedPreset(agent.ctx) ?? agent.preset ?? 'standard';
  }
  conflicts(agent) {
    const found = [...this.runtimeConflicts];
    if (this.store.error) found.push(this.store.error);
    const loader = this.ctx.get('loader');
    if (loader) for (const entry of loader.entries()) {
      const module = entry.options?.name;
      if (typeof module === 'string' && entry.fiber?.state === 2 && CONFLICT_PACKAGES.some(name => module === name || module.endsWith(`/${name}`))) found.push(module);
    }
    if (agent) for (const tool of this.catalog(agent)) if (OTHER_ENTRYPOINTS.has(tool.name)) found.push(`工具发现入口 ${tool.name}`);
    return [...new Set(found)];
  }
  stateFor(agent) { return this.routes?.states.get(agent); }
  catalog(agent) {
    return this.stateFor(agent)?.catalog ?? this.ctx.tools.getAll(agent).map(projectSchema);
  }
  guard(agent, name) {
    const policy = policyFor(this.store.get(), this.presetOf(agent));
    if (policy.tools[name]?.mode === 'disabled') return 'Tool is disabled by the active tool-router preset.';
    return this.engine.guard(agent, name);
  }
  async snapshot({ presetId } = {}) {
    const ids = new Set(['standard', ...Object.keys(this.store.settings.presets)]);
    const presetRegistry = this.ctx.get('agentPresets');
    if (presetRegistry?.list) {
      const listed = await presetRegistry.list();
      for (const item of Array.isArray(listed) ? listed : []) if (typeof item.id === 'string') ids.add(item.id);
    }
    const info = await this.ctx.credentials.describe(this.ref);
    // Read these together after the last await, even when another page saves.
    const revision = this.store.revision;
    const settings = this.store.get();
    const live = [...(this.routes?.states.keys() ?? [])];
    const selected = typeof presetId === 'string' && presetId ? presetId : live.length ? this.presetOf(live[0]) : [...ids][0];
    const policy = policyFor(settings, selected);
    const schemas = new Map();
    const eligible = new Set();
    for (const agent of live) {
      const id = this.presetOf(agent);
      ids.add(id);
      if (id !== selected) continue;
      for (const schema of this.catalog(agent)) schemas.set(schema.name, schema);
      for (const name of this.stateFor(agent)?.route?.magpie?.eligible ?? []) eligible.add(name);
    }
    const tools = [...schemas.values()].map(schema => {
      const setting = policy.tools[schema.name] ?? {};
      return { name: schema.name, ...(eligible.has(schema.name) ? { magpieEligible: true } : {}), hostManaged: hostManaged(schema), description: schema.description ?? '', source: toolSource(schema.name), bytes: schemaBytes(schema), mode: schema.name.startsWith('tool_router_') ? 'eager' : setting.mode ?? (isCoreTool(schema.name) ? 'eager' : 'deferred'), group: setting.group ?? '', aliases: setting.aliases ?? [] };
    }).sort((a, b) => a.name.localeCompare(b.name));
    return { revision, settings, presets: [...ids].map(id => ({ id, name: id })), tools, sessions: this.engine.snapshots(), rerank: { configured: info.configured, enabled: settings.rerank.enabled, ...this.rerank.status, mode: settings.rerank.enabled ? this.rerank.status.mode : 'main' }, compat: { runtime: SUPPORTED_RANGE, supportedRange: SUPPORTED_RANGE, nativeOnly: true, conflicts: this.conflicts(), ...(this.store.error ? { error: this.store.error } : {}) } };
  }
  async invoke(method, args = {}, signal) {
    signal?.throwIfAborted();
    if (!args || typeof args !== 'object' || Array.isArray(args)) throw new Error('请求参数须为对象');
    switch (method) {
      case 'snapshot': return this.snapshot(args);
      case 'save':
        await this.store.replace(args.settings, args.expectedRevision);
        for (const agent of this.routes?.states.keys() ?? []) this.engine.refreshSettings(agent);
        this.routes?.refreshAll();
        break;
      case 'setKey': {
        if (typeof args.apiKey !== 'string' || !args.apiKey.trim() || args.apiKey.length > 16384 || /[\r\n]/.test(args.apiKey)) throw new Error('API Key 无效');
        await this.ctx.credentials.set(this.ref, args.apiKey.trim());
        break;
      }
      case 'clearKey': await this.ctx.credentials.unset(this.ref); break;
      case 'testRerank': {
        const draft = normalizeSettings({ ...this.store.get(), rerank: { enabled: true, endpoint: args.endpoint, model: args.model, timeoutMs: args.timeoutMs ?? 3000 } }).rerank;
        const result = await this.rerank.rank({ query: '查找文件', candidates: [{ name: 'read_file', description: '读取文件' }, { name: 'git_diff', description: '查看 Git 差异' }], limit: 2, config: draft, force: true, signal });
        return { ok: result.mode === 'rerank', ...(result.failure ? { failure: result.failure } : {}), snapshot: await this.snapshot(args) };
      }
      default: throw new Error('未知管理操作');
    }
    return this.snapshot(args);
  }
}
