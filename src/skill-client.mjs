const STYLE_ID = 'dsh-skill-router-client-style';
const styleText = `
.dsr-page{display:flex;flex-direction:column;gap:16px;max-width:1120px;color:var(--dsw-alias-label-primary,inherit);font:inherit;line-height:1.45}
.dsr-page *{box-sizing:border-box}.dsr-header{display:flex;align-items:flex-start;justify-content:space-between;gap:16px;flex-wrap:wrap}
.dsr-title{margin:0;font-size:20px;font-weight:600;line-height:1.3}.dsr-intro,.dsr-help,.dsr-muted{color:var(--dsw-alias-label-secondary,rgba(128,128,128,.9));font-size:13px}
.dsr-intro{margin:5px 0 0;max-width:780px}.dsr-panel{min-width:0;padding:16px;border:1px solid var(--dsw-alias-line-primary,rgba(128,128,128,.24));border-radius:8px;background:var(--dsw-alias-bg-primary,transparent)}
.dsr-panel h2{margin:0;font-size:15px;font-weight:600}.dsr-row{display:flex;gap:12px;align-items:center;flex-wrap:wrap}.dsr-stack{display:flex;flex-direction:column;gap:12px}
.dsr-field{display:flex;flex-direction:column;gap:6px;min-width:0}.dsr-field>span{font-size:13px;font-weight:500}.dsr-select,.dsr-native-input{width:100%;min-width:0;min-height:36px;padding:7px 10px;border:1px solid var(--dsw-alias-line-primary,rgba(128,128,128,.32));border-radius:7px;background:var(--dsw-alias-bg-primary,transparent);color:inherit;font:inherit}
.dsr-select:focus-visible,.dsr-native-input:focus-visible,.dsr-pin:focus-visible{outline:2px solid var(--dsw-alias-interactive-primary,#388bfd);outline-offset:2px}
.dsr-message{padding:10px 12px;border-radius:7px;background:var(--dsw-alias-bg-secondary,rgba(128,128,128,.08));font-size:13px}.dsr-message[role=alert]{border:1px solid var(--dsw-alias-status-error,#d33)}.dsr-warning{border:1px solid var(--dsw-alias-status-warning,#b7791f)}
.dsr-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,190px),1fr));gap:10px}.dsr-metric{padding:10px 12px;border-radius:7px;background:var(--dsw-alias-bg-secondary,rgba(128,128,128,.07));display:flex;flex-direction:column;gap:3px;min-width:0}.dsr-metric strong{font-size:15px;font-variant-numeric:tabular-nums}.dsr-metric span{font-size:12px;color:var(--dsw-alias-label-secondary,rgba(128,128,128,.9))}
.dsr-skills{display:flex;flex-direction:column;gap:8px}.dsr-skill{display:flex;align-items:flex-start;gap:10px;padding:10px 11px;border:1px solid var(--dsw-alias-line-primary,rgba(128,128,128,.2));border-radius:7px}.dsr-pin{margin-top:2px;accent-color:var(--dsw-alias-interactive-primary,#388bfd);width:16px;height:16px;flex:0 0 auto}.dsr-skill-main{min-width:0;display:flex;flex-direction:column;gap:3px}.dsr-skill-name{font-size:13px;font-weight:600;overflow-wrap:anywhere}.dsr-skill-description,.dsr-skill-when{font-size:12px;color:var(--dsw-alias-label-secondary,rgba(128,128,128,.9));white-space:pre-wrap;overflow-wrap:anywhere}
.dsr-footer{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}.dsr-button-row{display:flex;align-items:center;gap:8px;flex-wrap:wrap}.dsr-button{min-height:34px;padding:6px 12px;border:1px solid var(--dsw-alias-line-primary,rgba(128,128,128,.32));border-radius:7px;background:var(--dsw-alias-bg-primary,transparent);color:inherit;font:inherit;cursor:pointer}.dsr-button[disabled]{opacity:.55;cursor:not-allowed}.dsr-button-primary{background:var(--dsw-alias-button-primary-bg,var(--dsw-alias-interactive-primary,#388bfd));color:var(--dsw-alias-button-primary-label,#fff);border-color:transparent}
`;

const text = (value) => typeof value === 'string' ? value : '';
const normalizeSettings = (settings) => ({
  enabled: settings?.enabled ?? true,
  maxChars: settings?.maxChars ?? 80,
  budget: settings?.budget ?? 4096,
  pinnedSkills: Array.isArray(settings?.pinnedSkills)
    ? settings.pinnedSkills.filter((name) => typeof name === 'string' && name.trim()).map((name) => name.trim()).filter((name, index, all) => all.indexOf(name) === index)
    : []
});
const sameSettings = (left, right) => {
  const a = normalizeSettings(left);
  const b = normalizeSettings(right);
  return a.enabled === b.enabled && a.maxChars === b.maxChars && a.budget === b.budget && a.pinnedSkills.length === b.pinnedSkills.length && a.pinnedSkills.every((name, index) => name === b.pinnedSkills[index]);
};
const formatBytes = value => Number.isFinite(value) && value >= 0 ? `${value.toLocaleString()} B` : '不可用';

const reasonText = reason => ({
  disabled: '已关闭', conflict: '路由冲突', ptc: '正在使用 PTC', magpie: '正在使用 Magpie',
  absent: '本地精简', 'config-error': '无法读取配置', 'no-session': '暂无会话',
  remote: '远程工作目录，保留原生目录', source: '来源未确认，保留原生目录',
  incomplete: '目录不完整，保留原生目录', unavailable: '无法读取目录，保留原生目录'
})[reason] ?? '暂时无法判断路由状态';

function routeStatus(status) {
  if (status.active) return '已启用 · ' + reasonText(status.reason);
  const base = reasonText(status.detail ?? status.reason);
  const issue = status.sourceIssue;
  if (status.detail !== 'source' || !issue) return base;
  const reason = ({
    metadata: '缺少来源信息', remote: '资源位于远程主机', directory: '仅提供资源目录，无法核验技能文件',
    missingPath: '缺少技能文件路径', unresolved: '无法解析文件路径', layout: '无法识别聚合目录结构',
    routerRoot: '无法解析路由目录',
  })[issue.reason] ?? '来源信息不足';
  return base + '。' + (issue.provider === 'other' ? '未知提供方' : issue.provider) + ' · ' + reason;
}

export function createSkillRouterPage(React, components, api) {
  if (!React?.createElement || typeof React.useState !== 'function' || typeof api !== 'function') {
    throw new TypeError('技能路由页面需要 React 与管理 API');
  }

  const h = React.createElement;
  const Button = components?.Button;
  const Input = components?.Input;
  const Switch = components?.Switch;

  function SkillRouterPage() {
    const instanceId = React.useId();
    const controlId = name => `${instanceId}-${name}`;
    const [snapshot, setSnapshot] = React.useState(null);
    const [draft, setDraft] = React.useState(null);
    const [selectedSessionId, setSelectedSessionId] = React.useState('');
    const [query, setQuery] = React.useState('');
    const [loading, setLoading] = React.useState(true);
    const [saving, setSaving] = React.useState(false);
    const [error, setError] = React.useState('');
    const [notice, setNotice] = React.useState('');
    const [revisionConflict, setRevisionConflict] = React.useState(false);
    const snapshotRef = React.useRef(null);
    const draftRef = React.useRef(null);
    const selectedSessionRef = React.useRef('');
    const draftGeneration = React.useRef(0);
    const snapshotGeneration = React.useRef(0);

    const adoptDraft = (settings) => {
      const next = normalizeSettings(settings);
      draftRef.current = next;
      draftGeneration.current += 1;
      setDraft(next);
    };

    const applySnapshot = (next, { discardDraft = false } = {}) => {
      const previous = snapshotRef.current;
      const currentDraft = draftRef.current;
      const wasDirty = Boolean(currentDraft && previous && !sameSettings(currentDraft, previous.settings));
      snapshotRef.current = next;
      setSnapshot(next);
      const selected = typeof next.selectedSessionId === 'string' ? next.selectedSessionId : '';
      selectedSessionRef.current = selected;
      setSelectedSessionId(selected);

      if (!currentDraft || discardDraft || !wasDirty) adoptDraft(next.settings);
      if (discardDraft) setRevisionConflict(false);
      else if (wasDirty && previous && next.revision !== previous.revision) setRevisionConflict(true);
      else if (!wasDirty) setRevisionConflict(false);
    };

    const loadSnapshot = async (sessionId = '', { discardDraft = false } = {}) => {
      const request = ++snapshotGeneration.current;
      setLoading(true);
      setError('');
      try {
        const next = await api('snapshot', sessionId ? { sessionId } : {});
        if (request !== snapshotGeneration.current) return;
        if (!next || !Number.isInteger(next.revision) || !next.settings) throw new TypeError('invalid snapshot');
        applySnapshot(next, { discardDraft });
      } catch {
        if (request === snapshotGeneration.current) setError('无法读取技能路由设置。请检查连接后重试。');
      } finally {
        if (request === snapshotGeneration.current) setLoading(false);
      }
    };

    React.useEffect(() => {
      void loadSnapshot('');
      return () => { snapshotGeneration.current += 1; };
    }, []);

    const updateDraft = (updater) => {
      const current = draftRef.current;
      if (!current) return;
      const next = normalizeSettings(typeof updater === 'function' ? updater(current) : updater);
      draftRef.current = next;
      draftGeneration.current += 1;
      setDraft(next);
      setNotice('');
      setError('');
    };

    const handleSessionChange = (event) => {
      const id = event.target.value;
      selectedSessionRef.current = id;
      setSelectedSessionId(id);
      void loadSnapshot(id);
    };

    const save = async () => {
      if (!draftRef.current || !snapshotRef.current || saving) return;
      const base = snapshotRef.current;
      const savedDraft = normalizeSettings(draftRef.current);
      const savedGeneration = draftGeneration.current;
      const sessionId = selectedSessionRef.current;
      setSaving(true);
      setError('');
      setNotice('');
      try {
        const next = await api('save', {
          settings: savedDraft,
          expectedRevision: base.revision,
          ...(sessionId ? { sessionId } : {})
        });
        if (selectedSessionRef.current === sessionId) {
          if (!snapshotRef.current || next.revision >= snapshotRef.current.revision) {
            applySnapshot(next);
            if (draftGeneration.current !== savedGeneration) {
              // The save succeeded for the submitted draft; keep any newer edits as a new draft.
              const latestDraft = draftRef.current;
              draftRef.current = latestDraft;
              setDraft(latestDraft);
            }
          } else {
            setRevisionConflict(true);
          }
          setNotice(draftGeneration.current === savedGeneration ? '设置已保存。' : '本次设置已保存；保存期间的新修改仍保留为草稿。');
        } else {
          await loadSnapshot(selectedSessionRef.current);
          setNotice('设置已保存；已更新当前参考会话。');
        }
        setRevisionConflict(false);
      } catch (caught) {
        const code = caught?.code;
        if (code === 'REVISION_CONFLICT' || code === 'revision-conflict' || /revision|版本|conflict/i.test(String(caught?.message ?? ''))) {
          setRevisionConflict(true);
          setError('配置版本已变化，草稿仍保留。读取最新版本后，可明确选择用当前版本保存。');
          await loadSnapshot(selectedSessionRef.current);
          setRevisionConflict(true);
        } else if (code === 'PERSIST_FAILED') {
          setError('保存失败，原设置仍保留，请稍后重试。');
        } else {
          setError('无法保存技能路由设置。请检查连接后重试。');
        }
      } finally {
        setSaving(false);
      }
    };

    const dirty = Boolean(draft && snapshot && !sameSettings(draft, snapshot.settings));
    const sessions = Array.isArray(snapshot?.sessions) ? snapshot.sessions : [];
    const skills = Array.isArray(snapshot?.skills)
      ? snapshot.skills.filter((skill) => skill?.invocation?.modelInvocable === true)
      : [];
    const filteredSkills = skills.filter((skill) => {
      const term = query.trim().toLocaleLowerCase();
      if (!term) return true;
      return [skill.name, skill.description, skill.whenToUse].some((value) => text(value).toLocaleLowerCase().includes(term));
    });
    const validLimits = [draft?.maxChars, draft?.budget].every(n => Number.isSafeInteger(n) && n > 0);
    const status = snapshot?.status ?? { active: false, reason: 'no-session' };
    const metrics = snapshot?.metrics ?? {};

    const useButton = (label, onClick, disabled, variant = 'ghost') => Button
      ? h(Button, { type: 'button', variant, disabled, onClick }, label)
      : h('button', { type: 'button', className: `dsr-button${variant === 'primary' ? ' dsr-button-primary' : ''}`, disabled, onClick }, label);

    const renderInput = (props) => Input
      ? h(Input, props)
      : h('input', { ...props, className: `dsr-native-input ${props.className ?? ''}` });

    const limitInput = (key, label) => h('label', { className: 'dsr-field', htmlFor: controlId(key) },
      h('span', null, label), renderInput({
        id: controlId(key), type: 'number', min: 1, max: Number.MAX_SAFE_INTEGER, step: 1,
        value: draft[key], disabled: saving,
        onChange: event => {
          const value = event.target.value;
          updateDraft(current => ({ ...current, [key]: value === '' ? '' : Number(value) }));
        }
      }));

    const enabledControl = draft ? (Switch
      ? h(Switch, {
        checked: draft.enabled,
        disabled: saving,
        label: '启用技能路由',
        onChange: (enabled) => updateDraft((current) => ({ ...current, enabled }))
      })
      : h('label', { className: 'dsr-row' }, h('input', {
        type: 'checkbox', checked: draft.enabled, disabled: saving, role: 'switch',
        onChange: (event) => updateDraft((current) => ({ ...current, enabled: event.target.checked }))
      }), h('span', null, '启用技能路由'))) : null;

    const skillRows = filteredSkills.map((skill) => {
      return h('div', { className: 'dsr-skill', key: skill.name },
        h('div', { className: 'dsr-skill-main' },
          h('span', { className: 'dsr-skill-name' }, skill.name),
          skill.description ? h('span', { className: 'dsr-skill-description' }, skill.description) : null,
          skill.whenToUse ? h('span', { className: 'dsr-skill-when' }, `适用时机：${skill.whenToUse}`) : null));
    });

    const style = h('style', { key: STYLE_ID }, styleText);

    return h('main', { className: 'dsr-page' },
      style,
      h('header', { className: 'dsr-header' },
        h('div', null,
          h('h1', { className: 'dsr-title' }, '技能路由'),
          h('p', { className: 'dsr-intro' }, '列出全部技能名称，并用每项技能说明的第一句话作为摘要。')),
        h('label', { className: 'dsr-field', htmlFor: controlId('dsr-reference-session') },
          h('span', null, '参考会话'),
          sessions.length
            ? h('select', {
              id: controlId('dsr-reference-session'), className: 'dsr-select', value: selectedSessionId,
              disabled: saving, onChange: handleSessionChange,
              'aria-label': '参考会话'
            }, sessions.map((session) => h('option', { key: session.id, value: session.id }, session.label || session.id)))
            : h('div', { className: 'dsr-muted', role: 'status' }, '暂无活跃参考会话'))),
      error ? h('div', { className: 'dsr-message', role: 'alert' }, error) : null,
      notice ? h('div', { className: 'dsr-message', role: 'status' }, notice) : null,
      revisionConflict ? h('div', { className: 'dsr-message dsr-warning', role: 'status' },
        '配置版本已变化。你的草稿仍保留；点击“用最新版本保存草稿”会将草稿应用到当前配置版本。',
        h('div', { className: 'dsr-button-row', style: { marginTop: '8px' } },
          useButton('重新读取并放弃草稿', () => void loadSnapshot(selectedSessionRef.current, { discardDraft: true }), loading || saving))) : null,
      loading && !snapshot ? h('section', { className: 'dsr-panel', role: 'status' }, '正在读取技能目录和设置…') : null,
      snapshot && draft ? h(React.Fragment, null,
        h('section', { className: 'dsr-panel dsr-stack', 'aria-labelledby': controlId('dsr-enable-title') },
          h('div', { className: 'dsr-row', style: { justifyContent: 'space-between' } },
            h('h2', { id: controlId('dsr-enable-title') }, '摘要设置')),
          enabledControl,
          h('div', { className: 'dsr-grid' }, limitInput('maxChars', '每条摘要上限（码点）'), limitInput('budget', '技能目录总预算（码点）')),
          !validLimits ? h('p', { role: 'alert' }, '请输入正安全整数。') : null,
          h('p', { className: 'dsr-help' }, '预算仅计摘要。每条摘要最低缩到 16 个码点，若单条上限更低则取该上限。仍超出时保留全部名称。'),
          status.pendingRefresh ? h('p', { role: 'status' }, '目录待刷新') : null,
          metrics.overBudget ? h('p', { role: 'status' }, '已超出预算') : null,
          h('p', { className: `dsr-message${status.active ? '' : ' dsr-warning'}`, role: 'status' }, routeStatus(status)),
          sessions.length === 0 ? h('p', { className: 'dsr-help' }, '先启动一个会话读取当前技能目录。') : null,
          h('p', { className: 'dsr-help' }, '设置立即写入当前 profile，新建步骤生效。已存在的聊天记录和其中已加载的技能正文不会追溯缩短。')),
        h('section', { className: 'dsr-panel dsr-stack', 'aria-labelledby': controlId('dsr-skills-title') },
          h('div', { className: 'dsr-row', style: { justifyContent: 'space-between' } },
            h('h2', { id: controlId('dsr-skills-title') }, '可用技能'),
            h('span', { className: 'dsr-muted' }, `${skills.length} 项`)),
          h('label', { className: 'dsr-field', htmlFor: controlId('dsr-skill-search') },
            h('span', null, '搜索技能'),
            renderInput({
              id: controlId('dsr-skill-search'), type: 'search', value: query, placeholder: '名称、说明或适用时机',
              onChange: (event) => setQuery(event.target.value), 'aria-label': '搜索技能'
            })),
          skills.length
            ? filteredSkills.length
              ? h('div', { className: 'dsr-skills' }, skillRows)
              : h('p', { className: 'dsr-help' }, '没有符合搜索条件的技能。')
            : h('p', { className: 'dsr-help' }, sessions.length ? '当前参考会话没有可用技能。' : '运行会话后，此处会显示可用技能。')),
        h('section', { className: 'dsr-panel dsr-stack', 'aria-labelledby': controlId('dsr-metrics-title') },
          h('h2', { id: controlId('dsr-metrics-title') }, 'UTF-8 字节统计'),
          h('div', { className: 'dsr-grid' },
            h('div', { className: 'dsr-metric' }, h('strong', null, formatBytes(metrics.metadataBytes)), h('span', null, '技能元数据 JSON（名称、说明与适用时机）')),
            h('div', { className: 'dsr-metric' }, h('strong', null, formatBytes(metrics.baselineBytes)), h('span', null, '原生目录条目估算')),
            h('div', { className: 'dsr-metric' }, h('strong', null, formatBytes(metrics.visibleBytes)), h('span', null, '当前技能目录条目估算'))),
          h('p', { className: 'dsr-help' }, '这些是元数据与目录文字的 UTF-8 字节数，不包含工具 Schema、其他系统提示或后续加载的技能正文。')),
        h('footer', { className: 'dsr-footer' },
          h('span', { className: 'dsr-muted' }, dirty ? '有未保存的修改' : `配置版本 ${snapshot.revision}`),
          useButton(revisionConflict ? '用最新版本保存草稿' : saving ? '保存中…' : '保存设置', save, !dirty || !validLimits || saving || loading, 'primary'))
      ) : null);
  }

  return SkillRouterPage;
}
