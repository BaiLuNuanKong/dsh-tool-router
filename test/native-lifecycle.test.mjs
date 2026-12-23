import test from 'node:test';
import assert from 'node:assert/strict';
import { defineTool } from '@deepseek-ai/dsh-tools';
import { createRuntimeHarness, fixturePlugin, userMessage } from './skill-runtime-harness.mjs';
import { selectPtcToolExecutor, executeToolCall } from './runtime-host.mjs';

function probe(name) {
  return defineTool({ name, description: 'Probe ' + name, parameters: {},
    output: { schema: { type: 'string' }, render: (_, value) => [{ type: 'text', text: value }] },
    execute: () => 'original:' + name });
}
async function capture(h, agent) {
  const before = h.adapter.requests.length;
  agent.followup(userMessage('Check available tools.'));
  await agent.whenIdle();
  assert.equal(h.adapter.requests.length, before + 1);
  return h.adapter.requests.at(-1).tools.map(tool => tool.name);
}
async function fixture(t) {
  const h = await createRuntimeHarness({ withNativeSkill: false, extraPlugins: [{
    order: 'before-router',
    plugin: fixturePlugin('source', ['tools'], ctx => {
      ctx.tools.register(probe('probe_tool'));
      ctx.tools.register(probe('blocked'));
    }),
  }] });
  const router = await import('../src/index.mjs');
  const mount = () => h.root.plugin(fixturePlugin(router.name, router.inject, router.apply));
  t.after(() => h.close());
  return { h, mount };
}

test('cold, load, execute, inherited restrictions, independent agent and unload', async t => {
  const { h, mount } = await fixture(t);
  const a = await h.createAgent({ setup(ctx) { ctx.tools.register(probe('own_probe')); } });
  const before = await capture(h, a);
  const fiber = await mount();
  const b = await h.createAgent({ parentAgent: a });
  const ptc = await h.createAgent({ setup: selectPtcToolExecutor });
  const cold = await capture(h, a);
  assert.ok(cold.includes('own_probe') && cold.includes('tool_router_load'));
  assert.ok(!cold.includes('probe_tool'));
  const controller = h.root.get('toolRouter').controller;
  const row = controller.engine.snapshots().find(row => row.id === a.id);
  assert.equal(row.declaredBytes, Buffer.byteLength(JSON.stringify(h.adapter.requests.at(-1).tools)));
  const call = (name, args) => executeToolCall(h.root, { name, callId: name, args, agent: a });
  assert.equal((await call('own_probe', {})).value, 'original:own_probe');
  const release = a.ctx.tools.restrict({ deny: ['blocked'] });
  assert.equal((await call('tool_router_load', { name: 'blocked' })).value.status, 'not_found');
  assert.equal((await call('tool_router_load', { name: 'probe_tool' })).value.status, 'loaded');
  assert.ok((await capture(h, a)).includes('probe_tool'));
  assert.equal((await call('probe_tool', {})).value, 'original:probe_tool');
  assert.ok(!(await capture(h, b)).includes('probe_tool'));
  assert.deepEqual(await capture(h, ptc), ['run_code']);
  await fiber.dispose();
  assert.deepEqual(await capture(h, a), before.filter(n => n !== 'blocked'));
  release();
  assert.deepEqual(await capture(h, a), before);
});

test('changes to registry, untrusted discovery, manual off and disabled guard', async t => {
  const { h, mount } = await fixture(t);
  const fiber = await mount();
  const agent = await h.createAgent();
  const controller = h.root.get('toolRouter').controller;
  const initial = await capture(h, agent);
  assert.ok(initial.includes('tool_router_search'));
  const added = h.root.tools.register(probe('dynamic'));
  assert.ok(!(await capture(h, agent)).includes('dynamic'));
  assert.equal(controller.engine.load(agent, { name: 'dynamic' }).status, 'loaded');
  added();
  assert.equal(controller.engine.load(agent, { name: 'dynamic' }).status, 'not_found');
  const disconnect = h.root.tools.register(probe('mcp__bird__find_tools'));
  assert.deepEqual(await capture(h, agent), ['mcp__bird__find_tools', 'tool_router_load', 'tool_router_search']);
  disconnect();
  const settings = controller.store.get();
  settings.routingEnabled = false;
  settings.presets.standard = { groups: [], tools: { blocked: { mode: 'disabled', aliases: [] } } };
  await controller.invoke('save', { settings, expectedRevision: 0 });
  assert.deepEqual(await capture(h, agent), ['blocked', 'probe_tool']);
  const result = await executeToolCall(h.root, { name: 'blocked', args: {}, callId: 'blocked', agent });
  assert.equal(result.isError, true);
  assert.match(JSON.stringify(result), /disabled/i);
  await fiber.dispose();
});

test('one running turn releases next-step pins after the promised request', async t => {
  const actions = [
    ['tool_router_load', { name: 'first_probe' }], ['first_probe', {}],
    ['tool_router_load', { name: 'second_probe' }], ['second_probe', {}],
  ];
  const h = await createRuntimeHarness({
    router: true, withNativeSkill: false,
    extraPlugins: [{ order: 'before-router', plugin: fixturePlugin('budget-source', ['tools'], ctx => {
      for (const name of ['first_probe', 'second_probe']) {
        ctx.tools.register({ ...probe(name), description: 'x'.repeat(840) });
      }
    }) }],
    respond: (_request, call) => {
      const action = actions[call - 1];
      return action ? { toolCall: { name: action[0], args: action[1] } } : { text: 'done' };
    },
  });
  t.after(() => h.close());
  const controller = h.root.get('toolRouter').controller;
  await controller.invoke('save', { expectedRevision: 0, settings: { ...controller.store.get(), budgetBytes: 1024 } });
  const agent = await h.createAgent();
  agent.followup(userMessage('Run both probes in one turn.'));
  await agent.whenIdle();
  const { requests } = h.adapter;
  assert.equal(requests.length, 5);
  assert.ok(requests[1].tools.some(t => t.name === 'first_probe'));
  assert.ok(requests[3].tools.some(t => t.name === 'second_probe'));
  assert.ok(!requests[3].tools.some(t => t.name === 'first_probe'));
  assert.match(JSON.stringify(requests[4].messages.at(-1)), /original:second_probe/);
});

test('the first request after a preset switch uses the new policy and drops shared loaded tools', async t => {
  let preset = 'standard';
  const h = await createRuntimeHarness({
    router: true, withNativeSkill: false,
    beforeMount: ({ root }) => {
      root.provide('agentPresets', { composedPreset: () => preset });
      root.tools.register(probe('preset_only'));
      root.tools.register(probe('shared_probe'));
    },
  });
  t.after(() => h.close());
  const controller = h.root.get('toolRouter').controller;
  const settings = controller.store.get();
  settings.presets.other = { groups: [], tools: { preset_only: { mode: 'eager', aliases: [] } } };
  await controller.invoke('save', { expectedRevision: 0, settings });
  const agent = await h.createAgent();
  assert.ok(!(await capture(h, agent)).includes('preset_only'));
  const result = await executeToolCall(h.root, { name: 'tool_router_load', callId: 'load',
    args: { name: 'shared_probe' }, agent });
  assert.equal(result.value.status, 'loaded');
  assert.ok((await capture(h, agent)).includes('shared_probe'));
  preset = 'other';
  const switched = await capture(h, agent);
  assert.ok(switched.includes('preset_only'));
  assert.ok(!switched.includes('shared_probe'));
});

test('static Magpie candidates and disconnection change only MCP declarations', async t => {
  const config = { serverName: 'renamed', transport: 'streamable-http', url: 'http://localhost/mcp/magpie/hub/dsh' };
  const entry = { options: { name: '@deepseek-ai/dsh-mcp-client', config }, fiber: { state: 2 } };
  const h = await createRuntimeHarness({ router: true, withNativeSkill: false,
    beforeMount: ({ root }) => {
      root.provide('loader', { entries: () => [entry] });
      root.tools.register(probe('probe_tool'));
    },
  });
  t.after(() => h.close());
  const a = await h.createAgent();
  const assertUnfiltered = async expected => {
    assert.deepEqual(await capture(h, a), [...expected, 'tool_router_search', 'tool_router_load'].sort());
    const [row] = h.root.get('toolRouter').controller.engine.snapshots();
    assert.equal(row.toolReason, 'magpie-unverified');
  };
  const names = ['mcp__renamed__find_tools', 'mcp__renamed__call_tool'];
  const [dropFind, dropCall] = names.map(name => h.root.tools.register(probe(name)));
  await assertUnfiltered(names);
  dropFind();
  await assertUnfiltered(names.slice(1));
  dropCall();
  entry.fiber.state = 1;
  await assertUnfiltered([]);
  entry.fiber.state = 2;
  for (const name of names) h.root.tools.register(probe(name));
  await assertUnfiltered(names);
});

test('saving settings preserves measured bytes and the next model step pin', async t => {
  const { h, mount } = await fixture(t);
  for (const name of ['large_a', 'large_b']) {
    h.root.tools.register({ ...probe(name), description: 'x'.repeat(830) });
  }
  await mount();
  const agent = await h.createAgent();
  const { controller } = h.root.get('toolRouter');
  const settings = controller.store.get();
  settings.budgetBytes = 1024;
  await controller.invoke('save', { settings, expectedRevision: 0 });
  await capture(h, agent);
  const load = name => controller.engine.load(agent, { name }).status;
  assert.equal(load('large_a'), 'loaded');
  const row = () => controller.engine.snapshots().find(item => item.id === agent.id);
  const before = row();
  settings.presets.standard = { groups: [], tools: { blocked: { mode: 'disabled', aliases: [] } } };
  await controller.invoke('save', { settings, expectedRevision: 1 });
  assert.equal(row().declaredBytes, before.declaredBytes);
  assert.equal(row().registeredBytes, before.registeredBytes);
  await capture(h, agent);
  assert.equal(load('large_b'), 'budget_blocked');
  await capture(h, agent);
  assert.equal(load('large_b'), 'loaded');
});

test('MCP passes through without local discovery, loading, or a permission bypass', async t => {
  const { h, mount } = await fixture(t);
  const name = 'mcp__other__read';
  h.root.tools.register(probe(name));
  await mount();
  const agent = await h.createAgent();
  const { controller } = h.root.get('toolRouter');
  const settings = controller.store.get();
  const setMode = async (mode, expectedRevision) => {
    settings.presets.standard = { groups: [], tools: { [name]: { mode, aliases: [] } } };
    await controller.invoke('save', { settings, expectedRevision });
  };
  await setMode('deferred', 0);
  const call = (n, args) => executeToolCall(h.root, { agent, name: n, args, callId: n });
  assert.ok((await capture(h, agent)).includes(name));
  assert.equal((await call(name, {})).value, 'original:' + name);
  const search = await call('tool_router_search', { query: name });
  assert.ok(!search.value.results.some(item => item.name === name));
  assert.equal((await call('tool_router_load', { name })).value.status, 'already_loaded');
  assert.equal(controller.engine.snapshots()[0].managedBytes, 0);
  const release = agent.ctx.tools.restrict({ deny: [name] });
  assert.ok(!(await capture(h, agent)).includes(name));
  assert.equal((await call('tool_router_load', { name })).value.status, 'not_found');
  release();
  await setMode('disabled', 1);
  assert.ok(!(await capture(h, agent)).includes(name));
  assert.equal((await call('tool_router_load', { name })).value.status, 'disabled');
  assert.equal((await call(name, {})).isError, true);
  settings.routingEnabled = false;
  await setMode('disabled', 2);
  assert.equal((await call(name, {})).isError, true);
});

test('Magpie and plain MCP stay visible through search, load and original write/present calls', async t => {
  const mcp = ['mcp__magpie__find_tools', 'mcp__magpie__call_tool', 'mcp__other__read'];
  const actions = ['write', 'present'].flatMap(name => [
    { name: 'tool_router_search', args: { query: name } },
    { name: 'tool_router_load', args: { name } },
    { name, args: {} },
  ]);
  const h = await createRuntimeHarness({
    router: true, withNativeSkill: false,
    extraPlugins: [{ order: 'before-router', plugin: fixturePlugin('mixed-source', ['tools'], ctx => {
      for (const name of [...mcp, 'write', 'present']) ctx.tools.register(probe(name));
    }) }],
    respond: (_req, call) => ({ toolCall: actions[call - 1] }),
  });
  t.after(() => h.close());
  const { controller } = h.root.get('toolRouter');
  const settings = controller.store.get();
  settings.presets.standard = { groups: [], tools: { write: { mode: 'deferred', aliases: [] } } };
  await controller.invoke('save', { settings, expectedRevision: 0 });
  const agent = await h.createAgent();
  agent.followup(userMessage('Write and present using the fixture tools.'));
  await agent.whenIdle();
  const { requests } = h.adapter;
  assert.equal(requests.length, 7);
  const names = i => requests[i].tools.map(t => t.name);
  for (const [i, req] of requests.entries()) {
    assert.deepEqual(names(i).filter(n => n.startsWith('mcp__')).sort(), [...mcp].sort());
    assert.ok(req.tools.some(t => t.name === 'tool_router_search'));
  }
  for (const [i, name] of [[0, 'write'], [3, 'present']]) {
    assert.ok(!names(i).includes(name) && !names(i + 1).includes(name));
    assert.ok(JSON.stringify(requests[i + 1].messages.at(-1)).includes(name));
    assert.ok(JSON.stringify(requests[i + 2].messages.at(-1)).includes('loaded'));
    assert.ok(names(i + 2).includes(name));
    assert.ok(JSON.stringify(requests[i + 3].messages.at(-1)).includes('original:' + name));
  }
});
