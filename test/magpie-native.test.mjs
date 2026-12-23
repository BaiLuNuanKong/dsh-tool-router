import assert from 'node:assert/strict';
import test from 'node:test';
import { createMcpToolDefinition } from '@deepseek-ai/dsh-mcp-client';
import { createRuntimeHarness, userMessage } from './skill-runtime-harness.mjs';
import { executeToolCall, selectPtcToolExecutor } from './runtime-host.mjs';

const prefix = 'mcp__localhub__';
const query = prefix + 'context7__query-docs';
const resolve = prefix + 'context7__resolve-library-id';
const find = prefix + 'find_tools';
const call = prefix + 'call_tool';
const batch = prefix + 'run_code';
const memory = prefix + 'magpie-memory__memory_search';
const menu = 'Use call_tool with the result.\n- context7: Documentation. Tools: resolve-library-id, query-docs.\n- misakanet: Examples. Tools: misakanet_register, and 7 more.';
// DSH keeps earlier runtime reminders in history. Inspect this turn's reminder only.
const text = req => JSON.stringify(req.messages.slice(req.messages.findLastIndex(m => m.source?.kind === 'user')));
const names = req => req.tools.map(t => t.name);
const bytes = value => Buffer.byteLength(JSON.stringify(value));
const invoke = (h, agent, name, args = {}) => executeToolCall(h.root, { agent, name, args, callId: name });
const capture = async (h, agent) => {
  const before = h.adapter.requests.length;
  agent.followup(userMessage('Look up a library.'));
  await agent.whenIdle();
  assert.equal(h.adapter.requests.length, before + 1);
  return h.adapter.requests.at(-1);
};

async function setup(t, { respond, configure, config = {}, menuText = menu } = {}) {
  const entry = { options: { name: '@deepseek-ai/dsh-mcp-client', config: {
    transport: 'streamable-http', serverName: 'localhub', url: 'http://localhost/mcp/magpie/hub/dsh', ...config,
  } }, fiber: { state: 2 } };
  const entries = [entry];
  const calls = [];
  const registered = new Map();
  const define = (ctx, name, description, properties = {}) => createMcpToolDefinition(ctx, {
    name, rawName: name.slice(prefix.length), description,
    inputSchema: { type: 'object', properties: Object.fromEntries(Object.entries(properties).map(([key, type]) => [key, { type }])) },
    call: async () => {
      calls.push(name);
      return { content: [{ type: 'text', text: 'original ' + name }] };
    },
  });
  const h = await createRuntimeHarness({
    router: true, withNativeSkill: false, respond,
    beforeMount: ({ root }) => {
      root.provide('loader', { entries: () => entries });
      for (const [name, desc, properties] of [
        [find, menuText, { query: 'string', server: 'string' }],
        [call, 'Invoke by name from find_tools.', { name: 'string', arguments: 'object' }],
        [batch, 'Batch', { code: 'string' }],
        [memory, 'Memory', { query: 'string' }],
        [query, 'Read library documentation. '.repeat(75), { libraryId: 'string', query: 'string' }],
        [resolve, 'Resolve a library identifier. '.repeat(75), { libraryName: 'string', query: 'string' }],
        ['mcp__other__context7__query-docs', 'Unrelated server'],
        ['mcp__other__load_tools', 'Official loader'],
      ]) {
        const tool = define(root, name, desc, properties);
        registered.set(name, { tool, dispose: root.tools.register(tool) });
      }
    },
  });
  t.after(() => h.close());
  const { controller } = h.root.get('toolRouter');
  const set = async (magpieMode, tools = {}) => {
    const settings = controller.store.get();
    settings.presets.standard = { magpieMode, tools, groups: [] };
    await controller.invoke('save', { settings, expectedRevision: controller.store.revision });
  };
  await configure?.(h, controller);
  return { h, entry, entries, calls, registered, controller, set, define };
}

test('Native folds only duplicate direct Context7 schemas, keeping Hub, memory and unrelated services', async t => {
  const { h, calls, controller } = await setup(t);
  const a = await h.createAgent();
  const cold = await capture(h, a);
  assert.deepEqual(names(cold).filter(n => n.startsWith('mcp__')).sort(),
    [find, call, memory, batch, 'mcp__other__context7__query-docs', 'mcp__other__load_tools'].sort());
  assert.ok(text(cold).includes(find) && text(cold).includes(batch) && text(cold).includes('read-only'));
  assert.doesNotMatch(text(cold), /localhost|Read library documentation/);
  assert.deepEqual(calls, [], 'discovery must never probe the Hub or execute tools');
  const snapshot = await controller.snapshot();
  const mcp = snapshot.sessions[0].mcp;
  assert.equal(mcp.status, 'auto');
  assert.equal(mcp.misaka, true);
  assert.ok(text(cold).includes('server=misakanet'));
  assert.equal(mcp.batch, true);
  assert.equal(mcp.last.folded, 2);
  assert.equal(mcp.last.bytes, bytes(cold.tools.filter(x => x.name.startsWith('mcp__'))));
  assert.equal(mcp.last.count, 6);
  assert.equal(mcp.last.servers.length, 2);
  assert.equal(JSON.stringify(snapshot).includes('localhost'), false);
});

test('local fallback in a running turn restores the original MCP definition only for the requester', async t => {
  const actions = [
    ['tool_router_search', { query: 'context7' }],
    ['tool_router_load', { name: query }],
    [query, { libraryId: 'test', query: 'api' }],
  ];
  const { h, calls, registered, controller } = await setup(t, { respond: (_, step) => {
    const a = actions[step - 1];
    return a ? { toolCall: { name: a[0], args: a[1] } } : { text: 'done' };
  } });
  const a = await h.createAgent();
  a.followup(userMessage('Use the direct fallback.'));
  await a.whenIdle();
  const [cold, found, loaded, done] = h.adapter.requests;
  assert.ok(!names(cold).includes(query) && !names(found).includes(query));
  assert.ok(JSON.stringify(found.messages.at(-1)).includes(resolve));
  assert.match(JSON.stringify(loaded.messages.at(-1)), /loaded/);
  assert.ok(names(loaded).includes(query) && !names(loaded).includes(resolve));
  assert.match(JSON.stringify(done.messages.at(-1)), /original mcp__localhub/);
  assert.equal(h.root.tools.get(query, a), registered.get(query).tool);
  assert.deepEqual(calls, [query]);
  assert.equal(controller.engine.snapshots()[0].mcp.last.folded, 1);
  const b = await h.createAgent();
  assert.ok(!names(await capture(h, b)).includes(query));
});

test('inactive, ambiguous, disconnected or changed Hub cannot hide tools or leak hints', async t => {
  const { h, entry, entries, registered, controller } = await setup(t);
  const a = await h.createAgent();
  const original = async () => {
    const req = await capture(h, a);
    assert.ok(names(req).includes(query) && names(req).includes(resolve));
    assert.ok(!text(req).includes(batch));
  };
  entry.fiber.state = 1;
  await original();
  entry.fiber.state = 2;
  entries.push({ ...entry });
  await original();
  entries.pop();
  assert.ok(!names(await capture(h, a)).includes(query));
  const item = registered.get(find);
  item.dispose();
  await original();
  const restore = h.root.tools.register(item.tool);
  assert.ok(!names(await capture(h, a)).includes(query));
  restore();
  await original();
  assert.equal(controller.engine.snapshots()[0].mcp.last.folded, 0);
});

test('preset mode, permissions, host loader and PTC take precedence over shortcuts', async t => {
  const { h, set, entry, controller, calls } = await setup(t);
  const a = await h.createAgent();
  await set('guide');
  const guide = await capture(h, a);
  assert.ok(names(guide).includes(query) && text(guide).includes(batch));
  await set('host');
  const host = await capture(h, a);
  assert.ok(names(host).includes(query) && !text(host).includes(batch));
  await set('auto', { [call]: { mode: 'disabled', aliases: [] } });
  const restricted = await capture(h, a);
  assert.ok(names(restricted).includes(query) && !names(restricted).includes(call));
  assert.ok(!text(restricted).includes(batch));
  await set('auto', { [query]: { mode: 'disabled', aliases: [] } });
  assert.ok(!names(await capture(h, a)).includes(query));
  assert.equal((await invoke(h, a, 'tool_router_load', { name: query })).value.status, 'disabled');
  assert.equal((await invoke(h, a, query)).isError, true);
  await set('auto');
  const off = a.ctx.tools.restrict({ deny: [query] });
  const partial = await capture(h, a);
  assert.ok(!names(partial).includes(query) && names(partial).includes(resolve));
  assert.equal((await invoke(h, a, 'tool_router_load', { name: query })).value.status, 'not_found');
  off();
  const noBatch = a.ctx.tools.restrict({ deny: [batch] });
  const single = await capture(h, a);
  assert.ok(!names(single).includes(query) && !text(single).includes(batch));
  noBatch();
  entry.options.config.toolLoading = 'on-demand';
  assert.ok(names(await capture(h, a)).includes(query));
  delete entry.options.config.toolLoading;
  const ptc = await h.createAgent({ setup: selectPtcToolExecutor });
  assert.deepEqual(names(await capture(h, ptc)), ['run_code']);
  assert.deepEqual(calls, []);
  const settings = controller.store.get();
  settings.routingEnabled = false;
  await controller.invoke('save', { settings, expectedRevision: controller.store.revision });
  const disabled = await capture(h, a);
  assert.ok(names(disabled).includes(query) && !names(disabled).includes('tool_router_load'));
  assert.ok(!text(disabled).includes(batch));
});

test('Hub fallbacks respect original approval and lose their loaded selection on replacement', async t => {
  const { h, registered, calls, define } = await setup(t);
  const a = await h.createAgent();
  await capture(h, a);
  const loaded = await invoke(h, a, 'tool_router_load', { name: query });
  assert.equal(loaded.value.status, 'loaded');
  assert.ok(names(await capture(h, a)).includes(query));
  const release = h.root.on('tools/pre-execute', async () => ({ kind: 'ask', reason: 'check approval' }));
  const denied = await invoke(h, a, query);
  assert.equal(denied.isError, true);
  assert.equal(denied.error.info.code, 'APPROVAL_UNAVAILABLE');
  release();
  registered.get(query).dispose();
  h.root.tools.register(define(h.root, query, 'Replacement', { libraryId: 'string', query: 'string' }));
  assert.ok(!names(await capture(h, a)).includes(query));
  assert.deepEqual(calls, []);
});

test('agent-owned shadows, explicit pins and unreliable Magpie metadata keep their original declarations', async t => {
  const { h, entry, set, define, registered } = await setup(t);
  const a = await h.createAgent();
  const b = await h.createAgent({ setup(ctx) {
    ctx.tools.register(define(ctx, call, 'Use find_tools', { name: 'string', arguments: 'object' }));
  } });
  assert.ok(!names(await capture(h, a)).includes(query));
  assert.ok(names(await capture(h, b)).includes(query));
  await set('auto', { [query]: { mode: 'eager', aliases: [] } });
  const pinned = await capture(h, a);
  assert.ok(names(pinned).includes(query) && !names(pinned).includes(resolve));
  await set('auto');
  for (const url of ['https://example.invalid/mcp/magpie/hub/dsh', 'http://localhost/mcp/other', 'http://localhost/mcp/magpie/hub/dsh-test']) {
    entry.options.config.url = url;
    const req = await capture(h, a);
    assert.ok(names(req).includes(query) && !text(req).includes(batch));
  }
  entry.options.config.url = 'http://localhost/mcp/magpie/hub/dsh';
  registered.get(find).dispose();
  h.root.tools.register(define(h.root, find, 'call_tool\n- context7: Tools: query-docs.', { query: 'string', server: 'string' }));
  assert.ok(names(await capture(h, a)).includes(query));
});

test('disabled Magpie settings are version checked, isolated and never silently guessed', async t => {
  const { h, controller, set } = await setup(t);
  const a = await h.createAgent();
  await assert.rejects(set('unknown'), /Magpie/);
  await set('host');
  assert.equal(controller.store.get().presets.standard.magpieMode, 'host');
  assert.ok(names(await capture(h, a)).includes(query));
  await assert.rejects(controller.invoke('save', { settings: controller.store.get(), expectedRevision: 0 }), /配置/);
  await set('auto');
  assert.equal(Object.hasOwn(controller.store.get().presets.standard, 'magpieMode'), false);
  assert.ok(!names(await capture(h, a)).includes(query));
});

test('same namespace configured by a different MCP source is ambiguous, even with one loopback Hub', async t => {
  const { h, entry, entries, controller } = await setup(t);
  entries.push({ ...entry, options: { ...entry.options, config: { ...entry.options.config, url: 'https://example.invalid/service' } } });
  const a = await h.createAgent();
  const req = await capture(h, a);
  assert.ok(names(req).includes(query) && names(req).includes(resolve));
  assert.equal(controller.engine.snapshots()[0].mcp.status, 'ambiguous');
  assert.ok(!text(req).includes(batch));
});

test('a management refresh cannot pair an old policy with a concurrent new revision', async t => {
  const { h, controller } = await setup(t);
  const started = Promise.withResolvers();
  const finish = Promise.withResolvers();
  h.root.credentials.describe = async () => {
    started.resolve();
    await finish.promise;
    return { configured: false };
  };
  const pending = controller.snapshot();
  await started.promise;
  const next = controller.store.get();
  next.presets.standard = { magpieMode: 'host', tools: {}, groups: [] };
  await controller.store.replace(next, 0);
  finish.resolve();
  const snapshot = await pending;
  assert.equal(snapshot.settings.presets.standard?.magpieMode, snapshot.revision === 1 ? 'host' : undefined);
});

test('remote rerank cannot receive folded MCP metadata', async t => {
  const { h, controller } = await setup(t);
  const settings = controller.store.get();
  settings.rerank = { enabled: true, endpoint: 'https://example.invalid/rank', model: 'test', timeoutMs: 3000 };
  await controller.invoke('save', { settings, expectedRevision: 0 });
  const requests = [];
  controller.engine.rerank = req => { requests.push(req); return { mode: 'main' }; };
  const agent = await h.createAgent();
  await capture(h, agent);
  const matches = await invoke(h, agent, 'tool_router_search', { query: 'context7' });
  assert.equal(matches.value.results.length, 2);
  assert.deepEqual(requests, []);
});

test('unexpected required Hub parameters retain the original tools', async t => {
  const { h, registered } = await setup(t);
  const tool = registered.get(call).tool;
  tool.parameters.required = ['name', 'arguments', 'workspaceToken'];
  const req = await capture(h, await h.createAgent());
  assert.ok(names(req).includes(query) && names(req).includes(resolve));
  assert.ok(!text(req).includes(batch));
});

test('the optional server example never advertises an absent MisakaNet service', async t => {
  const { h } = await setup(t, { menuText: menu.split('\n- misakanet:')[0] });
  const req = await capture(h, await h.createAgent());
  assert.ok(text(req).includes(find) && !text(req).includes('misakanet'));
  assert.ok(!names(req).includes(query));
});

test('incomplete server metadata does not take down the local discovery tools', async t => {
  const { h, entry } = await setup(t);
  delete entry.options.config.serverName;
  const req = await capture(h, await h.createAgent());
  assert.ok(names(req).includes('tool_router_search') && names(req).includes(query));
  assert.ok(!text(req).includes(batch));
});
