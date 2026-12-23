import { readFileSync } from 'node:fs';
import { mkdir, open, readFile, rename, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';

export const CORE_TOOLS = new Set(['read', 'read_file', 'write', 'write_file', 'edit', 'edit_file', 'apply_patch', 'bash', 'pwsh', 'glob', 'grep', 'web_search', 'web_fetch', 'skill', 'ask_user_question', 'ops_bash', 'ops_read_files', 'ops_grep', 'ops_glob', 'ops_inspect_local_file', 'working_directory', 'tool_router_search', 'tool_router_load']);
export const isCoreTool = name => CORE_TOOLS.has(name);
export const defaultSettings = () => ({ version: 1, routingEnabled: true, budgetBytes: 128 * 1024, rerank: { enabled: false, endpoint: '', model: '', timeoutMs: 3000 }, presets: {} });
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
function fields(value, allowed, label) {
  if (!object(value) || Object.keys(value).some(key => !allowed.includes(key))) throw new Error(`${label} 包含无效字段`);
}
function text(value, label, max = 500) {
  if (typeof value !== 'string' || value.length > max) throw new Error(`${label} 无效`);
  return value.trim();
}
export function normalizeSettings(input = defaultSettings()) {
  fields(input, ['version', 'routingEnabled', 'budgetBytes', 'rerank', 'presets'], '设置');
  if (input.version !== 1) throw new Error('不支持的配置版本');
  const { routingEnabled = true } = input;
  if (typeof routingEnabled !== 'boolean') throw new Error('本地备选工具开关无效');
  if (!Number.isSafeInteger(input.budgetBytes) || input.budgetBytes < 1024 || input.budgetBytes > 16 * 1024 * 1024) throw new Error('预算须为 1 KiB 至 16 MiB 的整数');
  const rerank = input.rerank;
  fields(rerank, ['enabled', 'endpoint', 'model', 'timeoutMs'], 'rerank');
  if (typeof rerank.enabled !== 'boolean') throw new Error('rerank 开关无效');
  const endpoint = text(rerank.endpoint, 'Endpoint', 2048);
  if (endpoint) {
    let url;
    try { url = new URL(endpoint); } catch { throw new Error('Endpoint 须为完整 HTTP(S) URL'); }
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.hash) throw new Error('Endpoint 须为不含账号、密码和片段的 HTTP(S) URL');
  }
  const model = text(rerank.model, '模型名称');
  if (rerank.enabled && (!endpoint || !model)) throw new Error('启用 rerank 时须填写 Endpoint 和模型名称');
  if (!Number.isSafeInteger(rerank.timeoutMs) || rerank.timeoutMs < 100 || rerank.timeoutMs > 30000) throw new Error('rerank 超时须为 100–30000 毫秒');
  if (!object(input.presets)) throw new Error('预设设置无效');
  const presets = Object.create(null);
  for (const [id, policy] of Object.entries(input.presets)) {
    if (!id || id.length > 300) throw new Error('预设标识无效');
    fields(policy, ['tools', 'groups', 'magpieMode'], '预设策略');
    const { magpieMode = 'auto' } = policy;
    if (!['auto', 'guide', 'host'].includes(magpieMode)) throw new Error('Magpie 路由方式无效');
    if (!object(policy.tools) || !Array.isArray(policy.groups)) throw new Error('工具或分组设置无效');
    const groups = policy.groups.map(group => {
      fields(group, ['id', 'name', 'description'], '分组');
      const value = { id: text(group.id, '分组标识'), name: text(group.name, '分组名称'), description: text(group.description ?? '', '分组说明', 2000) };
      if (!value.id || !value.name) throw new Error('分组标识和名称不能为空');
      return value;
    });
    if (new Set(groups.map(g => g.id)).size !== groups.length) throw new Error('分组标识不能重复');
    const tools = Object.create(null);
    for (const [name, setting] of Object.entries(policy.tools)) {
      if (!name || name.length > 500) throw new Error('工具名称无效');
      fields(setting, ['mode', 'group', 'aliases'], '工具设置');
      if (!['eager', 'deferred', 'disabled'].includes(setting.mode)) throw new Error('工具状态无效');
      if (!Array.isArray(setting.aliases) || setting.aliases.some(alias => typeof alias !== 'string' || alias.length > 300)) throw new Error('工具别名无效');
      const group = text(setting.group ?? '', '所属分组');
      if (group && !groups.some(g => g.id === group)) throw new Error('工具引用了不存在的分组');
      tools[name] = { mode: name.startsWith('tool_router_') ? 'eager' : setting.mode, ...(group ? { group } : {}), aliases: [...new Set(setting.aliases.map(a => a.trim()).filter(Boolean))] };
    }
    presets[id] = { tools, groups, ...(magpieMode === 'auto' ? {} : { magpieMode }) };
  }
  return { version: 1, routingEnabled, budgetBytes: input.budgetBytes, rerank: { enabled: rerank.enabled, endpoint, model, timeoutMs: rerank.timeoutMs }, presets };
}
export const policyFor = (settings, presetId) => settings.presets[presetId] ?? { tools: {}, groups: [] };

/** Profile-owned document; never writes a composition or patch file. */
export class ConfigStore {
  constructor(profileDir) {
    this.path = join(profileDir, 'storages', 'tool-router', 'settings.json');
    this.revision = 0;
    this.settings = defaultSettings();
    this.error = undefined;
    this.queue = Promise.resolve();
    try { this.accept(JSON.parse(readFileSync(this.path, 'utf8'))); }
    catch (error) { if (error.code !== 'ENOENT') this.error = '工具路由配置无法读取，请修复配置文件后重启；当前不进行工具过滤。'; }
  }
  accept(document) {
    fields(document, ['revision', 'settings'], '配置文档');
    if (!Number.isSafeInteger(document.revision) || document.revision < 0) throw new Error('配置修订无效');
    const settings = normalizeSettings(document.settings);
    this.settings = settings;
    this.revision = document.revision;
  }
  get() { return structuredClone(this.settings); }
  replace(settings, expectedRevision) {
    const next = normalizeSettings(settings);
    const operation = this.queue.then(async () => {
      if (this.error) throw new Error(this.error);
      if (expectedRevision !== this.revision) throw new Error('配置已被其他页面修改，请刷新后重新保存');
      await mkdir(dirname(this.path), { recursive: true });
      const lockPath = `${this.path}.lock`;
      let lock;
      try { lock = await open(lockPath, 'wx', 0o600); }
      catch { throw new Error('配置正在被其他进程保存，请稍后重试'); }
      const temp = `${this.path}.${process.pid}.${crypto.randomUUID()}.tmp`;
      try {
        let diskRevision = 0;
        try { diskRevision = JSON.parse(await readFile(this.path, 'utf8')).revision; }
        catch (error) { if (error.code !== 'ENOENT') throw new Error('磁盘配置无效，未覆盖原文件'); }
        if (diskRevision !== expectedRevision) throw new Error('磁盘配置已更新，请刷新后重新保存');
        const document = { revision: this.revision + 1, settings: next };
        const file = await open(temp, 'wx', 0o600);
        try { await file.writeFile(`${JSON.stringify(document, null, 2)}\n`); await file.sync(); }
        finally { await file.close(); }
        await rename(temp, this.path);
        this.accept(document);
      } finally {
        await rm(temp, { force: true }).catch(() => {});
        await lock.close();
        await rm(lockPath, { force: true });
      }
    });
    this.queue = operation.catch(() => {});
    return operation;
  }
}
