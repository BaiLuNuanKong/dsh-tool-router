import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  apply,
  createToolRouterPage,
  setToolRouterClientRuntime,
  TOOL_ROUTER_BUNDLE_ID,
  TOOL_ROUTER_CONFIG_SLOT,
} from '../src/client.mjs';
import { TYPERT_REMOTE } from '../src/remote-schema.mjs';

let createManagementPage;
try {
  ({ createManagementPage } = await import('../src/management-page.mjs'));
} catch (error) {
  if (error?.code !== 'ERR_MODULE_NOT_FOUND') throw error;
}

test('standalone page renders with injected React and transport', () => {
  const api = async method => {
    assert.equal(method, 'snapshot');
    return { revision: 0, settings: { budgetBytes: 131072, rerank: {}, presets: {} }, presets: [], tools: [], sessions: [] };
  };
  const Page = createToolRouterPage(React, {}, api);
  const markup = renderToStaticMarkup(React.createElement(Page));
  assert.match(markup, /工具路由/);
  assert.match(markup, /正在读取工具目录和设置/);
});

test('apply registers the page in the keyed bundle config slot', () => {
  let registered;
  setToolRouterClientRuntime({ React, components: {}, api: async () => ({}) });
  const ctx = {
    slots: {
      inject(name, register) {
        assert.equal(name, TOOL_ROUTER_CONFIG_SLOT);
        register();
      },
      register(options, Component) {
        registered = { options, Component };
      },
    },
  };

  apply(ctx);

  assert.equal(registered.options.name, TOOL_ROUTER_CONFIG_SLOT);
  assert.equal(registered.options.key, TOOL_ROUTER_BUNDLE_ID);
  assert.equal(typeof registered.Component, 'function');
});

test('Remote contribution uses the current strict descriptor contract', () => {
  assert.equal(TYPERT_REMOTE.package, 'dsh-tool-router');
  assert.equal(TYPERT_REMOTE.descriptors.length, 2);
  const tool = TYPERT_REMOTE.descriptors.find(descriptor => descriptor.namespace === 'toolRouter');
  const skill = TYPERT_REMOTE.descriptors.find(descriptor => descriptor.namespace === 'skillRouter');
  assert.equal(tool.id, 'dsh-tool-router#toolRouter/invoke');
  assert.deepEqual(tool.parameters.map(parameter => parameter.wire), ['method', 'payload']);
  assert.equal(skill.id, 'dsh-tool-router#skillRouter/invoke');
  assert.deepEqual(skill.parameters.map(parameter => parameter.wire), ['method', 'payloadJSON']);
  assert([...tool.parameters, ...skill.parameters].every(parameter => parameter.codec.mode === 'strict'));
  assert.equal(tool.result.mode, 'strict');
  assert.equal(skill.result.mode, 'strict');
});

test('the management page switches between the tool and skill faces in one tabbed page', () => {
  assert.equal(typeof createManagementPage, 'function', 'the merged management page should be available');

  const values = [];
  let cursor = 0;
  const fakeReact = {
    Fragment: Symbol('Fragment'),
    createElement(type, props, ...children) {
      return { type, props: { ...props, children: children.length === 1 ? children[0] : children } };
    },
    useState(initial) {
      const index = cursor++;
      if (!(index in values)) values[index] = typeof initial === 'function' ? initial() : initial;
      return [values[index], next => { values[index] = typeof next === 'function' ? next(values[index]) : next; }];
    },
    useEffect() {},
    useRef(current) { return { current }; },
    render(Page) { cursor = 0; return Page(); },
  };
  const Page = createManagementPage(fakeReact, {}, async () => ({}), async () => ({}));
  const find = (node, predicate) => {
    if (!node || typeof node !== 'object') return undefined;
    if (predicate(node)) return node;
    const children = node.props?.children;
    for (const child of Array.isArray(children) ? children : [children]) {
      const result = find(child, predicate);
      if (result) return result;
    }
    return undefined;
  };
  const findAll = (node, predicate, found = []) => {
    if (!node || typeof node !== 'object') return found;
    if (predicate(node)) found.push(node);
    const children = node.props?.children;
    for (const child of Array.isArray(children) ? children : [children]) findAll(child, predicate, found);
    return found;
  };

  let tree = fakeReact.render(Page);
  let panels = findAll(tree, node => node.props?.role === 'tabpanel');
  const tabs = [];
  const collectTabs = node => {
    if (!node || typeof node !== 'object') return;
    if (node.props?.role === 'tab') tabs.push(node);
    const children = node.props?.children;
    for (const child of Array.isArray(children) ? children : [children]) collectTabs(child);
  };
  collectTabs(tree);
  assert.deepEqual(tabs.map(tab => tab.props.children), ['工具', '技能']);
  assert.equal(tabs[0].props['aria-selected'], true);
  assert.equal(panels.length, 2, 'both pages must stay mounted so switching tabs preserves drafts');
  assert.equal(panels[0].props.hidden, false);
  assert.equal(panels[0].props.children.type.name, 'ToolRouterPage');
  assert.equal(panels[1].props.hidden, true);
  assert.equal(panels[1].props.children.type.name, 'SkillRouterPage');

  tabs[1].props.onClick();
  tree = fakeReact.render(Page);
  panels = findAll(tree, node => node.props?.role === 'tabpanel');
  assert.equal(panels.length, 2);
  assert.equal(panels[0].props.hidden, true);
  assert.equal(panels[1].props.hidden, false);
  assert.equal(panels[1].props.children.type.name, 'SkillRouterPage');
});
