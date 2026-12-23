import { renderMcpPanel } from './client-mcp.mjs';

export const TOOL_ROUTER_BUNDLE_ID = 'dsh-tool-router';
export const TOOL_ROUTER_CONFIG_SLOT = 'plugins.bundle.config';

const STYLE_ID = 'dsh-tool-router-client-style';
const DEFAULT_API = async () => { throw new Error('客户端传输尚未接入'); };
let configuredRuntime;

const css = `
.dtr-page{display:flex;flex-direction:column;gap:18px;max-width:1440px;color:var(--dsw-alias-label-primary,inherit);font:inherit;line-height:1.45}
.dtr-editor{display:flex;flex-direction:column;gap:18px;padding:0;margin:0;border:0;min-width:0}
.dtr-mcp-costs{display:grid;gap:4px;font-size:13px;font-variant-numeric:tabular-nums}
.dtr-mcp-costs>div{display:grid;grid-template-columns:minmax(0,1fr) auto auto;align-items:center;gap:16px;border-top:1px solid var(--dsw-alias-line-primary,rgba(128,128,128,.2));padding:8px 0}
.dtr-mcp-costs strong{overflow-wrap:anywhere}.dtr-mcp-costs span:last-child{text-align:right;min-width:7em}
.dtr-page *{box-sizing:border-box}.dtr-header{display:flex;align-items:flex-start;justify-content:space-between;gap:16px;flex-wrap:wrap}
.dtr-title{margin:0;font-size:20px;font-weight:600;line-height:1.3}.dtr-intro,.dtr-help,.dtr-muted{color:var(--dsw-alias-label-secondary,rgba(128,128,128,.9));font-size:13px}
.dtr-intro{margin:5px 0 0;max-width:860px}.dtr-panel{min-width:0;padding:16px;border:1px solid var(--dsw-alias-line-primary,rgba(128,128,128,.24));border-radius:8px;background:var(--dsw-alias-bg-primary,transparent)}
.dtr-panel h2{margin:0 0 12px;font-size:15px;font-weight:600}.dtr-panel h3{margin:0;font-size:14px;font-weight:600}.dtr-row{display:flex;gap:12px;align-items:center;flex-wrap:wrap}.dtr-stack{display:flex;flex-direction:column;gap:12px}
.dtr-field{display:flex;flex-direction:column;gap:5px;min-width:0}.dtr-field>span,.dtr-field>label{font-size:13px;font-weight:500}.dtr-field small,.dtr-help{font-weight:400}.dtr-field small{color:var(--dsw-alias-label-secondary,rgba(128,128,128,.9));font-size:12px}
.dtr-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,220px),1fr));gap:12px}.dtr-input,.dtr-select,.dtr-textarea{width:100%;min-width:0;min-height:34px;padding:6px 9px;border:1px solid var(--dsw-alias-line-primary,rgba(128,128,128,.32));border-radius:6px;background:var(--dsw-alias-bg-primary,transparent);color:inherit;font:inherit}
.dtr-textarea{min-height:66px;resize:vertical}.dtr-input:focus-visible,.dtr-select:focus-visible,.dtr-textarea:focus-visible,.dtr-check:focus-visible{outline:2px solid var(--dsw-alias-interactive-primary,#388bfd);outline-offset:2px}
.dtr-input[aria-invalid=true],.dtr-select[aria-invalid=true],.dtr-textarea[aria-invalid=true]{border-color:var(--dsw-alias-status-error,#d33)}.dtr-check{accent-color:var(--dsw-alias-interactive-primary,#388bfd);width:16px;height:16px;vertical-align:middle}
.dtr-actions{display:flex;gap:8px;align-items:center;flex-wrap:wrap}.dtr-message{padding:9px 11px;border-radius:6px;background:var(--dsw-alias-bg-secondary,rgba(128,128,128,.1));font-size:13px}.dtr-message[role=alert]{border-inline-start:3px solid var(--dsw-alias-status-error,#d33)}.dtr-message[role=status]{border-inline-start:3px solid var(--dsw-alias-interactive-primary,#388bfd)}
.dtr-warning{border-inline-start:3px solid var(--dsw-alias-status-warning,#c88b00)}.dtr-kv{display:flex;gap:8px;flex-wrap:wrap}.dtr-metric{min-width:125px;padding:9px 10px;border-radius:6px;background:var(--dsw-alias-bg-secondary,rgba(128,128,128,.08))}.dtr-metric strong{display:block;font-size:16px;font-variant-numeric:tabular-nums}.dtr-metric span{color:var(--dsw-alias-label-secondary,rgba(128,128,128,.9));font-size:12px}
.dtr-table-wrap{width:100%;overflow:auto;border:1px solid var(--dsw-alias-line-primary,rgba(128,128,128,.2));border-radius:6px}.dtr-table{width:100%;min-width:1120px;border-collapse:collapse;text-align:left;font-size:13px}.dtr-table th,.dtr-table td{padding:8px 9px;vertical-align:top;border-bottom:1px solid var(--dsw-alias-line-primary,rgba(128,128,128,.16))}.dtr-table th{position:sticky;top:0;z-index:1;background:var(--dsw-alias-bg-primary,Canvas);font-size:12px;font-weight:600;white-space:nowrap}.dtr-table tbody tr:last-child td{border-bottom:0}.dtr-table .dtr-col-check{width:38px;text-align:center}.dtr-tool-name{max-width:230px;overflow-wrap:anywhere;font-weight:600}.dtr-tool-desc{max-width:280px;min-width:180px;white-space:pre-wrap;overflow-wrap:anywhere;color:var(--dsw-alias-label-secondary,rgba(128,128,128,.9))}.dtr-tool-source{max-width:150px;overflow-wrap:anywhere}.dtr-tool-aliases{min-width:160px}.dtr-tool-group{min-width:145px}.dtr-tool-mode{min-width:135px}.dtr-group-list{display:flex;flex-direction:column;gap:10px}.dtr-group-card{padding:12px;border:1px solid var(--dsw-alias-line-primary,rgba(128,128,128,.2));border-radius:7px}.dtr-group-card summary{cursor:pointer;color:var(--dsw-alias-label-secondary,rgba(128,128,128,.9));font-size:12px}.dtr-members{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,260px),1fr));gap:5px 12px;margin-top:9px;max-height:240px;overflow:auto}.dtr-member{display:flex;gap:7px;align-items:flex-start;font-size:12px;overflow-wrap:anywhere}.dtr-pill{display:inline-block;margin:2px 4px 2px 0;padding:2px 7px;border-radius:999px;background:var(--dsw-alias-bg-secondary,rgba(128,128,128,.12));font-size:12px}.dtr-session{padding:10px 0;border-top:1px solid var(--dsw-alias-line-primary,rgba(128,128,128,.16))}.dtr-session:first-of-type{border-top:0}.dtr-session-title{font-size:13px;font-weight:600}.dtr-footer{display:flex;justify-content:flex-end;align-items:center;gap:10px;position:sticky;bottom:0;padding:10px 0;background:var(--dsw-alias-bg-primary,Canvas);border-top:1px solid var(--dsw-alias-line-primary,rgba(128,128,128,.2))}
@media(max-width:640px){.dtr-panel{padding:12px}.dtr-header{display:block}.dtr-header>.dtr-field{margin-top:12px}.dtr-footer{justify-content:stretch}.dtr-footer>*{flex:1}.dtr-metric{min-width:105px}.dtr-table{min-width:1020px}}
`;

function installStyles() {
  if (typeof document === 'undefined' || document.getElementById(STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = css;
  document.head.appendChild(style);
}

const clone = value => value == null ? value : structuredClone(value);
const asArray = value => Array.isArray(value) ? value : [];
const cleanError = (error, secret = '') => {
  let message = error instanceof Error ? error.message : String(error ?? '操作失败');
  if (secret) message = message.split(secret).join('[已隐藏]');
  return message || '操作失败';
};
const formatBytes = value => Number.isFinite(value) ? `${new Intl.NumberFormat('zh-CN').format(Number(value))} B` : '不可用';
const isSnapshot = value => value && typeof value === 'object' && Number.isSafeInteger(value.revision) && value.settings && typeof value.settings === 'object';
const unwrap = value => {
  if (value?.ok === false) throw new Error(value.error?.message ?? value.error ?? value.message ?? '操作失败');
  if (value?.data !== undefined) return value.data;
  return value;
};

function validateSettings(settings) {
  const errors = {};
  if (!Number.isSafeInteger(Number(settings?.budgetBytes)) || Number(settings.budgetBytes) < 1024 || Number(settings.budgetBytes) > 16 * 1024 * 1024) {
    errors.budgetBytes = '预算须为 1 KiB 至 16 MiB 的整数。';
  }
  const rerank = settings?.rerank ?? {};
  if (!Number.isSafeInteger(Number(rerank.timeoutMs)) || Number(rerank.timeoutMs) < 100 || Number(rerank.timeoutMs) > 30000) {
    errors.timeoutMs = '超时须为 100–30000 毫秒的整数。';
  }
  if (rerank.enabled) {
    let endpoint;
    try { endpoint = new URL(String(rerank.endpoint ?? '')); } catch { errors.endpoint = '启用 rerank 时须填写完整 HTTP(S) URL。'; }
    if (endpoint && (!['http:', 'https:'].includes(endpoint.protocol) || endpoint.username || endpoint.password || endpoint.hash)) errors.endpoint = 'Endpoint 不得包含账号、密码或片段。';
    if (!String(rerank.model ?? '').trim()) errors.model = '启用 rerank 时须填写模型名称。';
  }
  for (const [presetId, policy] of Object.entries(settings?.presets ?? {})) {
    const groups = asArray(policy?.groups);
    const ids = new Set();
    for (const group of groups) {
      if (!String(group?.id ?? '').trim()) errors.groups = '每个分组都需要标识。';
      if (!String(group?.name ?? '').trim()) errors.groups = '每个分组都需要名称。';
      if (ids.has(group.id)) errors.groups = '分组标识不能重复。';
      ids.add(group.id);
    }
    for (const setting of Object.values(policy?.tools ?? {})) {
      if (setting?.group && !ids.has(setting.group)) errors.groups = '有工具引用了已删除的分组。';
    }
    if (!presetId) errors.groups = '预设标识不能为空。';
  }
  return errors;
}

function toolSettingFor(draft, presetId, tool) {
  return draft?.presets?.[presetId]?.tools?.[tool.name] ?? {
    mode: tool.mode ?? 'deferred',
    ...(tool.group ? { group: tool.group } : {}),
    aliases: asArray(tool.aliases),
  };
}

function displayMode(tool, setting) {
  if (tool.magpieEligible && setting.mode === 'deferred') return 'hub';
  if (tool.hostManaged && setting.mode !== 'disabled') return 'host';
  return setting.mode ?? 'deferred';
}

function withToolUpdate(current, presetId, tool, update) {
  const next = clone(current);
  next.presets ??= {};
  const policy = next.presets[presetId] ?? { tools: {}, groups: [] };
  policy.tools ??= {};
  const previous = toolSettingFor(next, presetId, tool);
  const setting = { ...previous, ...update };
  if (!setting.group) delete setting.group;
  setting.aliases = asArray(setting.aliases).map(value => String(value).trim()).filter(Boolean);
  policy.tools[tool.name] = setting;
  next.presets[presetId] = policy;
  return next;
}

function groupId(name, groups) {
  const stem = String(name).normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/gu, '-').replace(/^-|-$/gu, '').slice(0, 28) || 'group';
  let candidate = stem;
  let suffix = 2;
  while (groups.some(group => group.id === candidate)) candidate = `${stem}-${suffix++}`;
  return candidate;
}

export function createToolRouterPage(React, components = {}, api = DEFAULT_API) {
  if (!React?.createElement || !React?.useState || !React?.useEffect || !React?.useRef) throw new TypeError('createToolRouterPage 需要 React');
  if (typeof api !== 'function') throw new TypeError('api 须为 api(method, args) 函数');
  const h = React.createElement;
  const DshButton = components.Button;
  const DshInput = components.Input;

  function Button({ children, variant = 'outline', ...props }) {
    const finalProps = { type: 'button', size: 'sm', variant, ...props, children };
    return DshButton ? h(DshButton, finalProps) : h('button', finalProps, children);
  }

  function Input({ className = '', ...props }) {
    const classes = `dtr-input ${className}`.trim();
    return DshInput ? h(DshInput, { ...props, className: classes }) : h('input', { ...props, className: classes });
  }

  function Field({ id, label, help, error, children }) {
    return h('div', { className: 'dtr-field' },
      h('label', { htmlFor: id }, label),
      children,
      help ? h('small', null, help) : null,
      error ? h('small', { role: 'alert' }, error) : null);
  }

  function Select({ id, className = '', children, ...props }) {
    return h('select', { id, className: `dtr-select ${className}`.trim(), ...props }, children);
  }

  function ToolRouterPage({ panel = 'tools' } = {}) {
    const mcpPanel = panel === 'mcp';
    const instanceId = React.useId();
    const controlId = name => `${instanceId}-${name}`;
    const [snapshot, setSnapshot] = React.useState(null);
    const [draft, setDraft] = React.useState(null);
    const [presetId, setPresetId] = React.useState('');
    const [loading, setLoading] = React.useState(true);
    const [saving, setSaving] = React.useState(false);
    const [busy, setBusy] = React.useState('');
    const [error, setError] = React.useState('');
    const [notice, setNotice] = React.useState('');
    const [conflict, setConflict] = React.useState(false);
    const [fieldErrors, setFieldErrors] = React.useState({});
    const [query, setQuery] = React.useState('');
    const [sourceFilter, setSourceFilter] = React.useState('');
    const [statusFilter, setStatusFilter] = React.useState('');
    const [selectedTools, setSelectedTools] = React.useState(() => new Set());
    const [keyInput, setKeyInput] = React.useState('');
    const [rerankResult, setRerankResult] = React.useState('');
    const [newGroupName, setNewGroupName] = React.useState('');
    const [newGroupDescription, setNewGroupDescription] = React.useState('');
    const selectAllRef = React.useRef(null);

    const dirty = Boolean(snapshot && draft && JSON.stringify(snapshot.settings) !== JSON.stringify(draft));
    const presets = asArray(snapshot?.presets);
    const tools = asArray(snapshot?.tools);
    const selectedPreset = draft?.presets?.[presetId] ?? { tools: {}, groups: [] };
    const groups = asArray(selectedPreset.groups);
    const sources = [...new Set(tools.map(tool => String(tool.source ?? '')).filter(Boolean))].sort((a, b) => a.localeCompare(b));
    const visibleTools = tools.filter(tool => {
      const setting = toolSettingFor(draft, presetId, tool);
      const searchText = `${tool.name ?? ''} ${tool.description ?? ''} ${tool.source ?? ''} ${setting.group ?? ''} ${setting.aliases.join(' ')}`.toLocaleLowerCase();
      if (query.trim() && !searchText.includes(query.trim().toLocaleLowerCase())) return false;
      if (sourceFilter && tool.source !== sourceFilter) return false;
      if (statusFilter && displayMode(tool, setting) !== statusFilter) return false;
      return true;
    });
    const visibleSelected = visibleTools.filter(tool => selectedTools.has(tool.name)).length;
    const allVisibleSelected = visibleTools.length > 0 && visibleSelected === visibleTools.length;

    React.useEffect(() => {
      installStyles();
      let active = true;
      setLoading(true);
      Promise.resolve().then(() => api('snapshot', {})).then(unwrap).then(next => {
        if (!active || !isSnapshot(next)) return;
        const availablePresets = asArray(next.presets);
        const currentPreset = asArray(next.sessions).find(session => session?.preset)?.preset;
        const firstPreset = currentPreset ?? availablePresets[0]?.id ?? Object.keys(next.settings?.presets ?? {})[0] ?? '';
        setSnapshot(next);
        setDraft(clone(next.settings));
        setPresetId(firstPreset);
        setError('');
      }).catch(reason => {
        if (active) setError(cleanError(reason, keyInput));
      }).finally(() => {
        if (active) setLoading(false);
      });
      return () => { active = false; };
    }, [api]);

    React.useEffect(() => {
      if (typeof window === 'undefined' || !dirty) return undefined;
      const warn = event => {
        event.preventDefault();
        event.returnValue = '';
      };
      window.addEventListener('beforeunload', warn);
      return () => window.removeEventListener('beforeunload', warn);
    }, [dirty]);

    React.useEffect(() => {
      if (!selectAllRef.current) return;
      selectAllRef.current.indeterminate = visibleSelected > 0 && !allVisibleSelected;
    }, [visibleSelected, allVisibleSelected]);

    const call = async (method, args) => unwrap(await api(method, { presetId, ...args }));
    const acceptSnapshot = (next, { resetDraft = false } = {}) => {
      const value = next?.snapshot ?? next;
      if (!isSnapshot(value)) return false;
      if (!resetDraft && dirty && value.revision !== snapshot.revision) {
        setConflict(true);
        throw new Error('配置已被其他页面修改，当前草稿仍保留。');
      }
      setSnapshot(value);
      if (resetDraft) setDraft(clone(value.settings));
      return true;
    };

    const setSetting = (key, value) => {
      setDraft(current => ({ ...current, [key]: value }));
      setFieldErrors(current => ({ ...current, [key]: undefined }));
      setError('');
      setNotice('');
    };

    const updateMagpie = mode => {
      setDraft(current => {
        const policy = { ...(current.presets[presetId] ?? { tools: {}, groups: [] }) };
        if (mode === 'auto') delete policy.magpieMode;
        else policy.magpieMode = mode;
        return { ...current, presets: { ...current.presets, [presetId]: policy } };
      });
      setNotice('');
      setError('');
    };

    const updateRerank = (key, value) => {
      setDraft(current => ({ ...current, rerank: { ...current.rerank, [key]: value } }));
      setFieldErrors(current => ({ ...current, [key]: undefined }));
      setError('');
      setNotice('');
    };

    const changeTool = (tool, update) => {
      setDraft(current => withToolUpdate(current, presetId, tool, update));
      setFieldErrors(current => ({ ...current, groups: undefined }));
      setError('');
      setNotice('');
    };

    const changeGroup = (groupIdValue, update) => {
      setDraft(current => {
        const next = clone(current);
        next.presets ??= {};
        const policy = next.presets[presetId] ?? { tools: {}, groups: [] };
        policy.groups = asArray(policy.groups).map(group => group.id === groupIdValue ? { ...group, ...update } : group);
        next.presets[presetId] = policy;
        return next;
      });
      setError('');
      setNotice('');
    };

    const toggleMembership = (tool, group, checked) => {
      const currentSetting = toolSettingFor(draft, presetId, tool);
      if (checked) changeTool(tool, { group: group.id });
      else if (currentSetting.group === group.id) changeTool(tool, { group: '' });
    };

    const addGroup = () => {
      const name = newGroupName.trim();
      if (!name) {
        setFieldErrors(current => ({ ...current, newGroupName: '请输入分组名称。' }));
        return;
      }
      setDraft(current => {
        const next = clone(current);
        next.presets ??= {};
        const policy = next.presets[presetId] ?? { tools: {}, groups: [] };
        policy.groups = asArray(policy.groups);
        policy.groups.push({ id: groupId(name, policy.groups), name, description: newGroupDescription.trim() });
        next.presets[presetId] = policy;
        return next;
      });
      setNewGroupName('');
      setNewGroupDescription('');
      setFieldErrors(current => ({ ...current, newGroupName: undefined }));
      setNotice('');
    };

    const removeGroup = group => {
      if (typeof window !== 'undefined' && !window.confirm(`删除分组「${group.name}」并清除其工具成员关系？`)) return;
      setDraft(current => {
        const next = clone(current);
        const policy = next.presets?.[presetId];
        if (!policy) return next;
        policy.groups = asArray(policy.groups).filter(item => item.id !== group.id);
        for (const setting of Object.values(policy.tools ?? {})) if (setting.group === group.id) delete setting.group;
        return next;
      });
      setNotice('');
    };

    const reloadSnapshot = async ({ discard = false, targetPreset = presetId } = {}) => {
      setBusy('snapshot');
      setError('');
      setNotice('');
      try {
        const next = await call('snapshot', targetPreset ? { presetId: targetPreset } : {});
        if (!acceptSnapshot(next, { resetDraft: discard })) throw new Error('Host 返回的配置快照无效。');
        setPresetId(targetPreset || asArray(next.sessions).find(session => session?.preset)?.preset || asArray(next.presets)[0]?.id || '');
        setSelectedTools(new Set());
        setConflict(false);
      } catch (reason) {
        setError(cleanError(reason, keyInput));
      } finally {
        setBusy('');
      }
    };

    const choosePreset = async nextId => {
      if (!nextId || nextId === presetId) return;
      if (dirty && typeof window !== 'undefined' && !window.confirm('当前修改尚未保存。切换预设会丢弃这些修改，是否继续？')) return;
      await reloadSnapshot({ discard: true, targetPreset: nextId });
    };

    const save = async () => {
      if (!snapshot || !draft || saving) return;
      const errors = validateSettings(draft);
      setFieldErrors(errors);
      if (Object.keys(errors).length) {
        setError('请先修正标出的字段。');
        return;
      }
      setSaving(true);
      setConflict(false);
      setError('');
      setNotice('');
      try {
        const next = await call('save', { expectedRevision: snapshot.revision, settings: draft });
        if (!acceptSnapshot(next, { resetDraft: true })) throw new Error('Host 返回的保存结果无效。');
        setNotice('设置已保存。');
        setFieldErrors({});
      } catch (reason) {
        const message = cleanError(reason, keyInput);
        setError(message);
        if (reason?.status === 409 || reason?.code === 'CONFLICT' || /revision|版本|并发|其他页面修改|配置已被/u.test(message)) setConflict(true);
      } finally {
        setSaving(false);
      }
    };

    const bulkMode = mode => {
      if (!selectedTools.size) return;
      setDraft(current => {
        let next = current;
        for (const tool of tools) {
          if (!selectedTools.has(tool.name) || tool.name.startsWith('tool_router_')) continue;
          if (tool.hostManaged && mode !== 'disabled') continue;
          next = withToolUpdate(next, presetId, tool, { mode });
        }
        return next;
      });
      setSelectedTools(new Set());
      setNotice('');
    };

    const changePreset = (event) => choosePreset(event.target.value);
    const updateBudget = event => {
      const value = event.target.value === '' ? '' : Number(event.target.value);
      setSetting('budgetBytes', value);
    };

    const replaceKey = async () => {
      const apiKey = keyInput.trim();
      if (!apiKey) {
        setError('请输入要替换的 API Key。');
        return;
      }
      setBusy('key');
      setError('');
      setNotice('');
      try {
        const result = await call('setKey', { apiKey });
        if (!acceptSnapshot(result)) throw new Error('Host 未返回更新后的密钥状态。');
        setKeyInput('');
        setNotice('API Key 已替换；服务端不会回传密钥内容。');
      } catch (reason) {
        setError(cleanError(reason, apiKey));
      } finally {
        setBusy('');
      }
    };

    const clearKey = async () => {
      if (typeof window !== 'undefined' && !window.confirm('清除当前保存的 rerank API Key？')) return;
      setBusy('key');
      setError('');
      setNotice('');
      try {
        const result = await call('clearKey', {});
        if (!acceptSnapshot(result)) throw new Error('Host 未返回更新后的密钥状态。');
        setKeyInput('');
        setNotice('已清除保存的 API Key。');
      } catch (reason) {
        setError(cleanError(reason, keyInput));
      } finally {
        setBusy('');
      }
    };

    const testRerank = async () => {
      const rerank = draft?.rerank ?? {};
      const localErrors = {};
      try {
        const endpoint = new URL(String(rerank.endpoint ?? ''));
        if (!['https:', 'http:'].includes(endpoint.protocol) || endpoint.username || endpoint.password || endpoint.hash) localErrors.endpoint = 'Endpoint 须为不含账号、密码和片段的 HTTP(S) URL。';
      } catch { localErrors.endpoint = '请输入完整的 HTTP(S) Endpoint。'; }
      if (!String(rerank.model ?? '').trim()) localErrors.model = '请输入 rerank 模型名称。';
      if (Object.keys(localErrors).length) {
        setFieldErrors(current => ({ ...current, ...localErrors }));
        setError('请先填写有效的 Endpoint 和模型名称。');
        return;
      }
      if (keyInput.trim()) {
        setError('请先替换并保存 API Key；连接测试只使用服务端已保存的密钥。');
        return;
      }
      setBusy('test');
      setError('');
      setNotice('');
      setRerankResult('');
      try {
        const result = await call('testRerank', { endpoint: rerank.endpoint, model: rerank.model, timeoutMs: rerank.timeoutMs });
        if (isSnapshot(result)) acceptSnapshot(result);
        else if (isSnapshot(result?.snapshot)) acceptSnapshot(result.snapshot);
        const outcome = result?.test ?? result?.result ?? result?.rerankTest ?? result;
        const mode = outcome?.mode ?? result?.rerank?.mode;
        const failure = outcome?.failure ?? outcome?.lastFailure ?? result?.rerank?.lastFailure;
        if (mode === 'main' || failure || outcome?.ok === false) {
          const explanation = failure ? `：${cleanError(failure, keyInput)}` : '';
          setRerankResult(`连接未通过，搜索将使用主模型兜底${explanation}`);
        } else if (mode === 'rerank' || outcome?.ok === true || outcome?.success === true) {
          setRerankResult('连接测试通过，rerank 服务可用。');
        } else {
          setRerankResult('测试请求已完成；请查看下方最近状态。');
        }
      } catch (reason) {
        setRerankResult(`连接测试失败：${cleanError(reason, keyInput)}`);
      } finally {
        setBusy('');
      }
    };

    const formatCheckedAt = value => {
      if (!value) return '';
      const date = new Date(value);
      return Number.isNaN(date.getTime()) ? String(value) : date.toLocaleString();
    };

    const renderError = error ? h('div', { className: 'dtr-message', role: 'alert' }, error) : null;
    const renderNotice = notice ? h('div', { className: 'dtr-message', role: 'status' }, notice) : null;

    const renderToolRows = () => visibleTools.map(tool => {
      const setting = toolSettingFor(draft, presetId, tool);
      const pinned = String(tool.name).startsWith('tool_router_');
      const aliases = asArray(setting.aliases).join(', ');
      return h('tr', { key: tool.name },
        h('td', { className: 'dtr-col-check' }, h('input', {
          className: 'dtr-check', type: 'checkbox', checked: selectedTools.has(tool.name),
          'aria-label': `选择工具 ${tool.name}`,
          onChange: event => setSelectedTools(current => {
            const next = new Set(current);
            if (event.target.checked) next.add(tool.name); else next.delete(tool.name);
            return next;
          }),
        })),
        h('td', null, h('div', { className: 'dtr-tool-name' }, tool.name),
          tool.magpieEligible ? h('div', { className: 'dtr-help' }, 'Magpie · 可按需恢复') : null),
        h('td', null, h('div', { className: 'dtr-tool-desc' }, tool.description || '—')),
        h('td', null, h('div', { className: 'dtr-tool-source' }, tool.source || '—')),
        h('td', { title: `${formatBytes(tool.bytes)} schema JSON` }, formatBytes(tool.bytes)),
        h('td', { className: 'dtr-tool-mode' }, h(Select, {
          'aria-label': `工具 ${tool.name} 的模式`, value: pinned ? 'eager' : displayMode(tool, setting), disabled: pinned,
          onChange: event => changeTool(tool, { mode: event.target.value === 'host' ? 'eager' : event.target.value === 'hub' ? 'deferred' : event.target.value }),
        }, [
          ...(tool.magpieEligible ? [h('option', { key: 'hub', value: 'hub' }, 'Magpie 按需')] : []),
          ...(tool.hostManaged ? [h('option', { key: 'host', value: 'host' }, '宿主管理')] : [
            h('option', { key: 'eager', value: 'eager' }, 'Eager · 常驻'),
            h('option', { key: 'deferred', value: 'deferred' }, 'Deferred · 按需'),
          ]),
          h('option', { key: 'disabled', value: 'disabled' }, 'Disabled · 禁用'),
        ]), pinned ? h('div', { className: 'dtr-help' }, '路由入口固定启用') : null),
        h('td', { className: 'dtr-tool-group' }, h(Select, {
          'aria-label': `工具 ${tool.name} 的分组`, value: setting.group ?? '',
          onChange: event => changeTool(tool, { group: event.target.value }),
        }, [h('option', { key: 'none', value: '' }, '无分组'), ...groups.map(group => h('option', { key: group.id, value: group.id }, group.name))])),
        h('td', { className: 'dtr-tool-aliases' }, h(Input, {
          'aria-label': `工具 ${tool.name} 的别名`, value: aliases,
          placeholder: '别名用逗号分隔',
          onChange: event => changeTool(tool, { aliases: event.target.value.split(',').map(value => value.trim()).filter(Boolean) }),
        })));
    });

    const renderGroups = () => groups.length ? h('div', { className: 'dtr-group-list' }, groups.map(group => {
      const memberCount = Object.values(selectedPreset.tools ?? {}).filter(setting => setting?.group === group.id).length;
      return h('section', { className: 'dtr-group-card', key: group.id, 'aria-label': `分组 ${group.name}` },
        h('div', { className: 'dtr-grid' },
          h(Field, { id: controlId(`dtr-group-name-${group.id}`), label: '分组名称', error: fieldErrors.groups }, h(Input, {
            id: controlId(`dtr-group-name-${group.id}`), value: group.name, onChange: event => changeGroup(group.id, { name: event.target.value }),
          })),
          h(Field, { id: controlId(`dtr-group-description-${group.id}`), label: '分组说明', error: null }, h('textarea', {
            id: controlId(`dtr-group-description-${group.id}`), className: 'dtr-textarea', value: group.description ?? '',
            onChange: event => changeGroup(group.id, { description: event.target.value }),
          }))),
        h('div', { className: 'dtr-row', style: { justifyContent: 'space-between', marginTop: '8px' } },
          h('div', null, h('h3', null, group.name || '未命名分组'), h('span', { className: 'dtr-help' }, `${group.id} · ${memberCount} 个成员`)),
          h(Button, { onClick: () => removeGroup(group) }, '删除分组')),
        h('details', null,
          h('summary', null, `编辑成员（当前目录 ${tools.length} 项）`),
          tools.length ? h('div', { className: 'dtr-members' }, tools.map(tool => {
            const setting = toolSettingFor(draft, presetId, tool);
            const checked = setting.group === group.id;
            return h('label', { key: tool.name, className: 'dtr-member' }, h('input', {
              className: 'dtr-check', type: 'checkbox', checked, 'aria-label': `${tool.name} 属于 ${group.name}`,
              onChange: event => toggleMembership(tool, group, event.target.checked),
            }), h('span', null, tool.name));
          })) : h('p', { className: 'dtr-help' }, '当前没有可编辑的工具目录。')));
    })) : h('p', { className: 'dtr-help' }, '此预设还没有手动分组。');

    const renderSessions = () => {
      const sessions = asArray(snapshot?.sessions);
      if (!sessions.length) return h('p', { className: 'dtr-help' }, '暂无使用当前工具目录的活跃会话。选择预设不会额外启动 Agent 或发起模型调用。');
      return sessions.map((session, index) => h('div', { className: 'dtr-session', key: session.id ?? `${session.preset}-${index}` },
        h('div', { className: 'dtr-session-title' }, `${session.id ?? `会话 ${index + 1}`} · ${session.preset ?? '未知预设'} · ${session.mode ?? 'native'}`),
        h('div', { className: 'dtr-kv' },
          ...[
            ['工具路由', session.mcp?.server ? (session.mcp.status === 'guide' ? 'Magpie · 仅提示' : 'Magpie · 自动精简') : ({ disabled: '已关闭', conflict: '路由冲突', ptc: '正在使用 PTC', magpie: '非 MCP 按需 · 正在使用 Magpie', 'magpie-unverified': '非 MCP 按需 · 检测到 Magpie 配置，MCP 由宿主管理', coexist: '非 MCP 按需 · MCP 由宿主管理', absent: '非 MCP 按需 · MCP 由宿主管理', 'config-error': '无法读取配置', 'no-session': '暂无会话' })[session.toolReason] ?? '来源未确认，已保留宿主工具声明'],
            ['注册估算（UTF-8 字节）', formatBytes(session.registeredBytes)], ['实际声明（UTF-8 字节）', formatBytes(session.declaredBytes)],
            ['路由管理', formatBytes(session.managedBytes)], ['预算', formatBytes(session.budgetBytes)],
            ['已加载', `${asArray(session.loaded).length} 项`], ['超出预算', session.oversize ? '是' : '否'],
          ].map(([label, value]) => h('div', { className: 'dtr-metric', key: label }, h('strong', null, value), h('span', null, label))),
        ),
        asArray(session.conflicts).length ? h('p', { className: 'dtr-message dtr-warning', role: 'status' }, `冲突保护已停用：${asArray(session.conflicts).join('；')}`) : null));
    };

    const renderedTable = mcpPanel ? null : h('div', { className: 'dtr-table-wrap' }, h('table', { className: 'dtr-table' },
      h('thead', null, h('tr', null,
        h('th', { className: 'dtr-col-check' }, h('input', { ref: selectAllRef, className: 'dtr-check', type: 'checkbox', checked: allVisibleSelected, 'aria-label': '全选当前筛选结果', onChange: event => {
          setSelectedTools(current => {
            const next = new Set(current);
            for (const tool of visibleTools) if (event.target.checked) next.add(tool.name); else next.delete(tool.name);
            return next;
          });
        } })),
        ...['工具名称', '说明', '来源', 'Schema 字节', '模式', '分组', '别名'].map(name => h('th', { key: name }, name)))),
      h('tbody', null, renderToolRows())));

    return h('main', { className: 'dtr-page' },
      h('header', { className: 'dtr-header' },
        h('div', null, h('h1', { className: 'dtr-title' }, mcpPanel ? 'MCP 路由' : '工具路由'),
          h('p', { className: 'dtr-intro' }, mcpPanel ? '为当前预设选择工具展示方式。与工具页共用一份草稿。' : '管理当前预设的工具发现方式、Schema 字节预算与可选 rerank。只有显式保存才会写入配置。')),
        h(Field, { id: controlId('dtr-preset'), label: '配置预设' }, h(Select, { id: controlId('dtr-preset'), value: presetId, disabled: loading || saving || Boolean(busy), onChange: changePreset }, presets.map(preset => h('option', { key: preset.id, value: preset.id }, preset.name || preset.id))))),
      dirty ? h('div', { className: 'dtr-message dtr-warning', role: 'status' }, '有未保存的修改。保存前离开此页或刷新会提示；切换预设也会先询问。') : null,
      renderError,
      renderNotice,
      conflict ? h('div', { className: 'dtr-message dtr-warning', role: 'alert' },
        '配置版本已变化。你的草稿仍保留；重新读取会放弃草稿并载入服务端当前版本。',
        h('div', { className: 'dtr-actions', style: { marginTop: '8px' } }, h(Button, { disabled: busy === 'snapshot', onClick: () => reloadSnapshot({ discard: true }) }, busy === 'snapshot' ? '正在读取…' : '重新读取当前版本'))) : null,
      loading ? h('div', { className: 'dtr-panel', role: 'status' }, '正在读取工具目录和设置…') : null,
      !loading && !snapshot ? h('div', { className: 'dtr-panel' }, h('p', { className: 'dtr-help' }, '无法读取工具路由配置。检查连接后重试。'), h(Button, { disabled: busy === 'snapshot', onClick: () => reloadSnapshot({ discard: true, targetPreset: '' }) }, '重试')) : null,
      !loading && snapshot && draft ? h(React.Fragment, null,
        h('fieldset', { className: 'dtr-editor', disabled: saving || Boolean(busy) },
        mcpPanel ? renderMcpPanel(h, {
          Button, Select, controlId, formatBytes, presetId, mode: selectedPreset.magpieMode ?? 'auto',
          sessions: asArray(snapshot.sessions), enabled: draft.routingEnabled !== false, busy: saving || Boolean(busy),
          onChange: updateMagpie, onRefresh: () => reloadSnapshot({ discard: !dirty }),
        }) : h(React.Fragment, null,
        h('section', { className: 'dtr-panel dtr-stack', 'aria-labelledby': controlId('dtr-budget-title') },
          h('h2', { id: controlId('dtr-budget-title') }, 'Schema 字节预算'),
          h('div', { className: 'dtr-grid' }, h(Field, { id: controlId('dtr-budget'), label: '预算（字节）', help: '1 KiB–16 MiB；用于保留近期延迟工具的 Schema。', error: fieldErrors.budgetBytes }, h(Input, { id: controlId('dtr-budget'), type: 'number', min: 1024, max: 16777216, step: 1, value: draft.budgetBytes, 'aria-invalid': Boolean(fieldErrors.budgetBytes), onChange: updateBudget }))),
          h('label', { className: 'dtr-row' }, h('input', {
            type: 'checkbox', role: 'switch', checked: draft.routingEnabled ?? true, disabled: saving,
            onChange: event => setSetting('routingEnabled', event.target.checked),
          }), '启用非 MCP 工具按需加载与 Magpie 路由'),
          h('p', { className: 'dtr-help' }, '仅通过本地加载恢复的 Context7 入口计入预算。其他 MCP 和官方按需工具由宿主管理。批量常驻和按需会跳过 MCP。禁用规则始终生效。'),
          renderSessions()),
        h('section', { className: 'dtr-panel dtr-stack', 'aria-labelledby': controlId('dtr-tools-title') },
          h('div', { className: 'dtr-row', style: { justifyContent: 'space-between' } }, h('h2', { id: controlId('dtr-tools-title') }, `工具目录（${tools.length}）`), h('span', { className: 'dtr-help' }, '仅展示当前预设的活动目录；不会读取其他预设的工具清单。')),
          h('div', { className: 'dtr-grid' },
            h(Field, { id: controlId('dtr-search'), label: '搜索工具' }, h(Input, { id: controlId('dtr-search'), type: 'search', value: query, placeholder: '名称、说明、别名或分组', onChange: event => setQuery(event.target.value) })),
            h(Field, { id: controlId('dtr-source'), label: '来源筛选' }, h(Select, { id: controlId('dtr-source'), value: sourceFilter, onChange: event => setSourceFilter(event.target.value) }, [h('option', { key: 'all', value: '' }, '全部来源'), ...sources.map(source => h('option', { key: source, value: source }, source))])),
            h(Field, { id: controlId('dtr-status'), label: '模式筛选' }, h(Select, { id: controlId('dtr-status'), value: statusFilter, onChange: event => setStatusFilter(event.target.value) }, [h('option', { key: 'all', value: '' }, '全部模式'), h('option', { key: 'hub', value: 'hub' }, 'Magpie 按需'), h('option', { key: 'host', value: 'host' }, '宿主管理'), h('option', { key: 'eager', value: 'eager' }, 'Eager · 常驻'), h('option', { key: 'deferred', value: 'deferred' }, 'Deferred · 按需'), h('option', { key: 'disabled', value: 'disabled' }, 'Disabled · 禁用')]))),
          h('div', { className: 'dtr-row' }, h('span', { className: 'dtr-help' }, `${visibleTools.length} 项符合筛选`), h('div', { className: 'dtr-actions', role: 'group', 'aria-label': '批量设置工具模式' },
            h('span', { className: 'dtr-help' }, `${selectedTools.size} 项已选`),
            h(Button, { disabled: !selectedTools.size, onClick: () => bulkMode('eager') }, '批量设为 Eager'),
            h(Button, { disabled: !selectedTools.size, onClick: () => bulkMode('deferred') }, '批量设为 Deferred'),
            h(Button, { disabled: !selectedTools.size, onClick: () => bulkMode('disabled') }, '批量设为 Disabled'))),
          tools.length ? visibleTools.length ? renderedTable : h('p', { className: 'dtr-help' }, '当前筛选没有匹配项。') : h('p', { className: 'dtr-help' }, '当前没有可显示的活动工具目录。工具清单会随使用该预设的会话出现；此页不会启动额外模型调用。')),
        h('section', { className: 'dtr-panel dtr-stack', 'aria-labelledby': controlId('dtr-groups-title') },
          h('div', { className: 'dtr-row', style: { justifyContent: 'space-between' } }, h('h2', { id: controlId('dtr-groups-title') }, '手动分组与成员'), h('span', { className: 'dtr-help' }, '分组用于工具发现；每个工具最多属于一个分组。')),
          renderGroups(),
          h('div', { className: 'dtr-grid' },
            h(Field, { id: controlId('dtr-new-group-name'), label: '新分组名称', error: fieldErrors.newGroupName }, h(Input, { id: controlId('dtr-new-group-name'), value: newGroupName, 'aria-invalid': Boolean(fieldErrors.newGroupName), onChange: event => setNewGroupName(event.target.value) })),
            h(Field, { id: controlId('dtr-new-group-description'), label: '新分组说明' }, h(Input, { id: controlId('dtr-new-group-description'), value: newGroupDescription, onChange: event => setNewGroupDescription(event.target.value) }))),
          h('div', { className: 'dtr-actions' }, h(Button, { disabled: !presetId, onClick: addGroup }, '添加分组')),
          fieldErrors.groups ? h('div', { role: 'alert', className: 'dtr-help' }, fieldErrors.groups) : null),
        h('section', { className: 'dtr-panel dtr-stack', 'aria-labelledby': controlId('dtr-rerank-title') },
          h('div', { className: 'dtr-row', style: { justifyContent: 'space-between' } }, h('h2', { id: controlId('dtr-rerank-title') }, '可选 Rerank'), h('span', { className: 'dtr-help' }, snapshot.rerank?.configured ? '服务端已保存 API Key' : '尚未配置 API Key')),
          h('label', { className: 'dtr-row' }, h('input', { className: 'dtr-check', type: 'checkbox', checked: Boolean(draft.rerank?.enabled), onChange: event => updateRerank('enabled', event.target.checked), 'aria-label': '启用 rerank' }), h('span', null, '启用 rerank（失败时回退到主模型）')),
          h('div', { className: 'dtr-grid' },
            h(Field, { id: controlId('dtr-endpoint'), label: 'Endpoint', error: fieldErrors.endpoint }, h(Input, { id: controlId('dtr-endpoint'), type: 'url', value: draft.rerank?.endpoint ?? '', 'aria-invalid': Boolean(fieldErrors.endpoint), onChange: event => updateRerank('endpoint', event.target.value) })),
            h(Field, { id: controlId('dtr-model'), label: 'Rerank 模型', error: fieldErrors.model }, h(Input, { id: controlId('dtr-model'), value: draft.rerank?.model ?? '', 'aria-invalid': Boolean(fieldErrors.model), onChange: event => updateRerank('model', event.target.value) })),
            h(Field, { id: controlId('dtr-timeout'), label: '超时（毫秒）', error: fieldErrors.timeoutMs }, h(Input, { id: controlId('dtr-timeout'), type: 'number', min: 100, max: 30000, step: 100, value: draft.rerank?.timeoutMs ?? 3000, 'aria-invalid': Boolean(fieldErrors.timeoutMs), onChange: event => updateRerank('timeoutMs', event.target.value === '' ? '' : Number(event.target.value)) }))),
          h(Field, { id: controlId('dtr-api-key'), label: 'API Key', help: snapshot.rerank?.configured ? '已保存的密钥不会回传或显示。留空保留当前密钥；输入新值后明确选择替换。' : '密钥单独保存在服务端凭据存储中，不会写入配置文件。' }, h(Input, {
            id: controlId('dtr-api-key'), type: 'password', autoComplete: 'new-password', value: keyInput,
            placeholder: snapshot.rerank?.configured ? '已配置；输入新密钥以替换' : '输入 API Key',
            onChange: event => setKeyInput(event.target.value),
          })),
          h('div', { className: 'dtr-actions' },
            h(Button, { disabled: saving || Boolean(busy) || !keyInput.trim(), onClick: replaceKey }, busy === 'key' ? '正在保存密钥…' : '替换已保存密钥'),
            h(Button, { disabled: saving || Boolean(busy) || !snapshot.rerank?.configured, onClick: clearKey }, '清除已保存密钥'),
            h(Button, { disabled: saving || Boolean(busy), onClick: testRerank }, busy === 'test' ? '测试中…' : '测试连接')),
          keyInput.trim() ? h('p', { className: 'dtr-help' }, '连接测试使用服务端当前已保存的密钥；请先替换密钥后再测试。') : null,
          rerankResult ? h('div', { className: 'dtr-message', role: 'status' }, rerankResult) : null,
          snapshot.rerank?.lastFailure ? h('div', { className: 'dtr-message dtr-warning', role: 'status' }, `最近失败：${snapshot.rerank.lastFailure}。搜索会回退到主模型。`) : null,
          snapshot.rerank?.mode === 'main' ? h('div', { className: 'dtr-message dtr-warning', role: 'status' }, '最近一次搜索使用了主模型兜底。') : null,
          snapshot.rerank?.lastCheckedAt ? h('p', { className: 'dtr-help' }, `最近检查：${formatCheckedAt(snapshot.rerank.lastCheckedAt)}`) : null,
          h('p', { className: 'dtr-help' }, '测试只提交合成的公开文档，不会添加额外 Agent 或把密钥放入设置快照。')),
        h('section', { className: 'dtr-panel dtr-stack', 'aria-labelledby': controlId('dtr-compat-title') },
          h('h2', { id: controlId('dtr-compat-title') }, '运行兼容性'),
          h('p', { className: 'dtr-help' }, `兼容范围 ${snapshot.compat?.supportedRange ?? snapshot.compat?.runtime ?? '未知'}。工具路由仅在 Native 模式启用。PTC 沿用宿主工具目录。`)))),
        h('div', { className: 'dtr-footer' },
          h('span', { className: 'dtr-help' }, dirty ? '草稿尚未保存' : snapshot.revision != null ? `配置版本 ${snapshot.revision}` : ''),
          h(Button, { variant: 'primary', disabled: !dirty || saving || loading || Boolean(busy), onClick: save }, saving ? '保存中…' : '保存设置')),
      ) : null);
  }

  return ToolRouterPage;
}

/** Set by the DSH client factory wrapper before `apply` is invoked. */
export function setToolRouterClientRuntime(runtime) {
  if (!runtime || !runtime.React || !runtime.components || typeof runtime.api !== 'function') throw new TypeError('客户端运行时需要 React、components 和 api');
  configuredRuntime = runtime;
}

/** Register the bundle configuration page in DSH's keyed plugin configuration slot. */
export function apply(ctx) {
  const runtime = configuredRuntime ?? ctx?.toolRouterClient;
  if (!ctx?.slots?.inject || !ctx?.slots?.register) throw new TypeError('DSH 配置页需要 ctx.slots');
  if (!runtime) throw new Error('DSH 客户端工厂必须先调用 setToolRouterClientRuntime');
  const Page = createToolRouterPage(runtime.React, runtime.components, runtime.api);
  ctx.slots.inject(TOOL_ROUTER_CONFIG_SLOT, () => ctx.slots.register({
    name: TOOL_ROUTER_CONFIG_SLOT,
    key: TOOL_ROUTER_BUNDLE_ID,
  }, Page));
}
