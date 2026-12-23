import assert from 'node:assert/strict';
import { defineTool } from '@deepseek-ai/dsh-tools';
import { createRuntimeHarness, fixturePlugin, userMessage } from '../test/skill-runtime-harness.mjs';
import { executeToolCall } from '../test/runtime-host.mjs';

function testTool(name, description = `Runtime tool ${name}`) {
  return defineTool({
    name,
    description,
    parameters: { value: { type: 'string' } },
    output: {
      schema: { type: 'json' },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    execute: async args => ({ called: name, args }),
  });
}

const schemaBytes = value => Buffer.byteLength(JSON.stringify(value), 'utf8');
function assertBetween(actual, low, high, label) {
  assert.ok(actual >= low && actual <= high, `${label}=${actual} outside ${low}..${high}`);
}

const harness = await createRuntimeHarness({
  router: true,
  withNativeSkill: false,
  extraPlugins: [{
    order: 'before-router',
    plugin: fixturePlugin('runtime-source', ['tools'], ctx => {
      ctx.tools.register(testTool('read_file', 'Read a file'));
      ctx.tools.register(testTool('rea_large_probe', 'Reverse-engineering scenario capture'));
      ctx.tools.register(testTool('rea_page_probe', 'Reverse-engineering page inspection'));
      ctx.tools.register(testTool('large_payload_probe', 'Large schema payload probe'));
    }),
  }],
});
const { root } = harness;
try {
  const controller = root.get('toolRouter').controller;
  assert(root.typert.local.list().some(descriptor => descriptor.namespace === 'toolRouter'));
  const agent = await harness.createAgent();
  const send = async () => {
    agent.followup(userMessage('Observe declarations.'));
    await agent.whenIdle();
    return harness.adapter.requests.at(-1);
  };
  const baseline = await send();
  assert(baseline.tools.some(tool => tool.name === 'tool_router_search'));
  assert(baseline.tools.some(tool => tool.name === 'tool_router_load'));
  assert(!baseline.tools.some(tool => tool.name === 'rea_large_probe'));
  const snapshot = controller.engine.snapshots()[0];
  assert.equal(snapshot.declaredBytes, schemaBytes(baseline.tools));
  assert.equal(snapshot.baselineBytes, controller.catalog(agent).reduce((sum, tool) => sum + schemaBytes(tool), 0));
  assert.equal(snapshot.visibleBytes, baseline.tools.reduce((sum, tool) => sum + schemaBytes(tool), 0));
  assert.ok(snapshot.baselineBytes > snapshot.visibleBytes);

  const call = async (name, args) => (await executeToolCall(root, { name, args, callId: name, agent })).value;
  const found = await call('tool_router_search', { query: 'reverse engineering' });
  assert.equal(found.status, 'ok');
  assert.equal(found.mode, 'main');
  assert.ok(found.results.some(item => item.name === 'rea_large_probe'));
  assert.equal(found.results.some(item => 'parameters' in item), false);

  const loaded = await call('tool_router_load', { name: 'rea_large_probe' });
  assert.equal(loaded.status, 'loaded');
  assert.equal('parameters' in loaded, false);
  const warm = await send();
  assert(warm.tools.some(tool => tool.name === 'rea_large_probe'));

  const execution = await executeToolCall(root, {
    callId: 'runtime-call-1',
    name: 'rea_large_probe',
    args: { value: 'ok' },
    agent,
    signal: new AbortController().signal,
  });
  assert.equal(execution.isError, false, JSON.stringify(execution));
  assert.deepEqual(execution.value, { called: 'rea_large_probe', args: { value: 'ok' } });

  const management = await controller.snapshot({});
  assert.equal(management.revision, 0);
  assert(management.tools.some(tool => tool.name === 'rea_large_probe'));
  assert.equal(management.rerank.enabled, false);
  assert.equal(management.rerank.configured, false);
  assert.equal(management.compat.nativeOnly, true);

  const saved = await controller.invoke('save', {
    expectedRevision: 0,
    settings: { ...management.settings, budgetBytes: 65536 },
  });
  assert.equal(saved.revision, 1);
  assert.equal(saved.settings.budgetBytes, 65536);

  await assert.rejects(
    () => controller.invoke('save', { expectedRevision: 0, settings: management.settings }),
    /配置已被其他页面修改/u,
  );
  let key;
  Object.assign(root.credentials, {
    set: async (_, value) => { key = value; },
    unset: async () => { key = undefined; },
    describe: async () => ({ configured: Boolean(key) }),
  });
  await controller.invoke('setKey', { apiKey: 'runtime-test-key' });
  const configured = await controller.snapshot({});
  assert.equal(configured.rerank.configured, true);
  assert(!JSON.stringify(configured).includes('runtime-test-key'));
  await controller.invoke('clearKey', {});
  assert.equal((await controller.snapshot({})).rerank.configured, false);

  assertBetween(management.tools.length, 4, 8, 'runtime tool catalog count');
  console.log(`Runtime verification passed: baseline=${snapshot.baselineBytes}B visible=${snapshot.visibleBytes}B tools=${management.tools.length}`);
} finally {
  await harness.close();
}
