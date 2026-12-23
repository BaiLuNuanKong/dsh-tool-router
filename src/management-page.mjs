import { createToolRouterPage } from './client.mjs';
import { createSkillRouterPage } from './skill-client.mjs';

const STYLE_ID = 'dsh-tool-router-management-style';
const styleText = `
.dmp-page{display:flex;flex-direction:column;gap:14px;max-width:1440px;color:var(--dsw-alias-label-primary,inherit);font:inherit;line-height:1.45}
.dmp-page *{box-sizing:border-box}.dmp-tabs{display:flex;flex-wrap:wrap;gap:4px;padding:4px;border:1px solid var(--dsw-alias-line-primary,rgba(128,128,128,.24));border-radius:8px;background:var(--dsw-alias-bg-secondary,rgba(128,128,128,.06))}
.dmp-tab{min-width:88px;padding:7px 14px;border:0;border-radius:6px;background:transparent;color:inherit;font:inherit;cursor:pointer}.dmp-tab[aria-selected=true]{background:var(--dsw-alias-bg-primary,Canvas);box-shadow:0 1px 3px rgba(0,0,0,.12);font-weight:600}.dmp-tab:focus-visible{outline:2px solid var(--dsw-alias-interactive-primary,#388bfd);outline-offset:2px}
.dmp-panel{min-width:0}.dmp-panel[hidden]{display:none}.dmp-page .dtr-page,.dmp-page .dsr-page{max-width:none}
`;

export function createManagementPage(React, components = {}, toolApi, skillApi) {
  if (!React?.createElement || typeof React.useState !== 'function' || typeof React.useRef !== 'function') {
    throw new TypeError('管理页面需要 React');
  }
  const h = React.createElement;
  const ToolPage = createToolRouterPage(React, components, toolApi);
  const SkillPage = createSkillRouterPage(React, components, skillApi);

  function ManagementPage() {
    const instanceId = React.useId();
    const controlId = name => `${instanceId}-${name}`;
    const [activeTab, setActiveTab] = React.useState('tools');
    const toolsTabRef = React.useRef(null);
    const skillsTabRef = React.useRef(null);
    const mcpTabRef = React.useRef(null);
    const tabs = [
      { id: 'tools', label: '工具', ref: toolsTabRef },
      { id: 'mcp', label: 'MCP 路由', ref: mcpTabRef },
      { id: 'skills', label: '技能', ref: skillsTabRef },
    ];

    const handleKeyDown = (event, index) => {
      let nextIndex;
      if (event.key === 'ArrowRight') nextIndex = (index + 1) % tabs.length;
      else if (event.key === 'ArrowLeft') nextIndex = (index + tabs.length - 1) % tabs.length;
      else if (event.key === 'Home') nextIndex = 0;
      else if (event.key === 'End') nextIndex = tabs.length - 1;
      if (nextIndex === undefined) return;
      event.preventDefault();
      const next = tabs[nextIndex];
      setActiveTab(next.id);
      next.ref.current?.focus();
    };

    const current = tabs.find(tab => tab.id === activeTab) ?? tabs[0];
    const style = h('style', { key: STYLE_ID }, styleText);

    return h('div', { className: 'dmp-page' },
      style,
      h('div', { className: 'dmp-tabs', role: 'tablist', 'aria-label': '工具与技能管理' },
        tabs.map((tab, index) => h('button', {
          key: tab.id,
          ref: tab.ref,
          type: 'button',
          className: 'dmp-tab',
          role: 'tab',
          id: controlId(`dmp-tab-${tab.id}`),
          'aria-selected': tab.id === current.id,
          'aria-controls': controlId(tab.id === 'skills' ? 'dmp-panel-skills' : 'dmp-panel-tools'),
          tabIndex: tab.id === current.id ? 0 : -1,
          onClick: () => setActiveTab(tab.id),
          onKeyDown: event => handleKeyDown(event, index),
        }, tab.label))),
      h('section', {
        className: 'dmp-panel',
        role: 'tabpanel',
        id: controlId('dmp-panel-tools'),
        'aria-labelledby': controlId(current.id === 'mcp' ? 'dmp-tab-mcp' : 'dmp-tab-tools'),
        tabIndex: 0,
        hidden: current.id === 'skills',
      }, h(ToolPage, { panel: current.id === 'mcp' ? 'mcp' : 'tools' })),
      h('section', {
        className: 'dmp-panel',
        role: 'tabpanel',
        id: controlId('dmp-panel-skills'),
        'aria-labelledby': controlId('dmp-tab-skills'),
        tabIndex: 0,
        hidden: current.id !== 'skills',
      }, h(SkillPage)));
  }

  return ManagementPage;
}
