// Rendered in the tool page so both tabs share one draft, preset and revision.
const modes = {
  auto: ['自动精简', '当本机 Hub 目录和工具参数都匹配时，收起两个重复的 Context7 入口。需要时仍可按名称加载原工具。'],
  guide: ['仅提示', '保留所有可用入口，提示模型如何通过 Magpie 查找和调用工具。'],
  host: ['宿主管理', '沿用宿主的 MCP 工具声明，不添加 Magpie 提示。'],
};

function statusText(mcp) {
  switch (mcp?.status) {
    case 'auto': return mcp.shortcuts.length ? '自动精简' : '已识别 Hub，无需收起入口';
    case 'guide': return '仅提示';
    case 'host': return '由宿主管理';
    case 'ambiguous': return '发现多个 Hub 配置，保留原入口';
    case 'absent': return '未检测到本机 Magpie Hub';
    case 'unavailable': return '入口、权限或目录不完整，保留原入口';
    case 'inactive': return '本会话未启用本地路由';
    default: return '尚未观测';
  }
}

export function renderMcpPanel(h, { Button, Select, controlId, formatBytes, presetId, mode, sessions, enabled, busy, onChange, onRefresh }) {
  const metric = (label, value) => h('div', { className: 'dtr-metric' }, h('strong', null, value), h('span', null, label));
  const active = sessions.filter(row => row.preset === presetId);
  return h('div', { className: 'dtr-stack' },
    h('section', { className: 'dtr-panel dtr-stack' },
      h('div', { className: 'dtr-row' },
        h('label', { htmlFor: controlId('magpie-mode') }, 'Magpie 路由方式'),
        h('div', { style: { minWidth: '12em' } },
          h(Select, { id: controlId('magpie-mode'), value: mode, disabled: busy, onChange: event => onChange(event.target.value) },
            Object.entries(modes).map(([value, [label]]) => h('option', { key: value, value }, label))))),
      h('div', { role: 'status', className: 'dtr-message' }, enabled ? modes[mode][1] : '工具路由已关闭。重新启用后才会应用此设置。'),
      h('div', { className: 'dtr-help' }, '记忆搜索、其他 MCP 和官方 load_tools 保持原有权限。仅在 run_code 可见时提示模型批量执行已获授权的只读操作。插件不会自动调用工具。')),
    h('section', { className: 'dtr-panel dtr-stack' },
      h('div', { className: 'dtr-row', style: { justifyContent: 'space-between' } },
        h('h2', { style: { margin: 0 } }, '当前预设的会话'),
        h(Button, { disabled: busy, onClick: onRefresh }, '刷新状态')),
      h('div', { className: 'dtr-help' }, '策略在保存后生效。用量来自上一次模型请求的 MCP 声明，按 UTF-8 计算，不含提示和结果。'),
      !active.length ? h('div', { className: 'dtr-help' }, '尚未观测到此预设的会话。新建 Native 会话后可刷新查看。') : null,
      active.map(session => {
        const mcp = session.mcp;
        const last = mcp?.last;
        return h('div', { className: 'dtr-session', key: session.id },
          h('div', { className: 'dtr-session-title' }, session.id + ' · ' + session.mode),
          h('div', { className: 'dtr-kv' },
            metric('当前策略', statusText(mcp)),
            metric('上次 MCP 声明', last ? formatBytes(last.bytes) : '尚未观测'),
            metric('模型可见 MCP 工具', last ? last.count + ' 项' : '—'),
            metric('已收起的 Context7 入口', last ? last.folded + ' 项' : '—')),
          mcp?.misaka ? h('div', { className: 'dtr-help' }, 'MisakaNet 在 Hub 菜单中可见。连接和授权状态尚未验证。') : null,
          mcp?.server ? h('div', { className: 'dtr-help' }, mcp.batch ? '已启用只读批处理提示' : '未启用只读批处理提示') : null,
          last?.servers?.length ? h('div', { className: 'dtr-mcp-costs' },
            [...last.servers].sort((a, b) => b.bytes - a.bytes).map(item => h('div', { key: item.name },
              h('strong', null, item.name),
              h('span', null, item.count + ' 项'),
              h('span', null, formatBytes(item.bytes))))) : null);
      })));
}
