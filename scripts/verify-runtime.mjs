import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { Context, Service } from '@deepseek-ai/cordis';
import { createScope, scopeTarget } from '@deepseek-ai/dsh-scope';
import SystemPrompt from '@deepseek-ai/dsh-system-prompt';
import TypertRegistry from '@deepseek-ai/dsh-typert-registry';
import { defineTool } from '@deepseek-ai/dsh-tools';
import { apply as applyRouter } from '../src/index.mjs';
import { executeToolCall, installToolRuntime } from '../test/runtime-host.mjs';

class Credentials extends Service {
  constructor(ctx) {
    super(ctx, 'credentials');
    this.values = new Map();
  }
  async describe(ref) { return { ref: String(ref), configured: this.values.has(String(ref)) }; }
  async resolve(ref) { return this.values.has(String(ref)) ? { value: this.values.get(String(ref)) } : undefined; }
  async set(ref, value) { this.values.set(String(ref), value); }
  async unset(ref) { this.values.delete(String(ref)); }
}
class ProfileContext extends Service {
  constructor(ctx, dir) { super(ctx, 'profileContext'); this.dir = dir; }
}
class TestAgent {
  constructor(ctx, id) {
    this.id = id;
    this.preset = 'standard';
    this.scope = createScope(ctx, this);
    this.ctx = this.scope.ctx;
  }
}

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

const root = new Context();
const profileDir = await mkdtemp(join(import.meta.dirname, '..', '.runtime-'));
let controller;
let agent;
try {
  await root.plugin({
    name: 'runtime-system-prompt',
    inject: [],
    apply: ctx => { new SystemPrompt(ctx, {}); },
  });
  await root.plugin({
    name: 'runtime-tool-host',
    inject: ['systemPrompt'],
    apply: async ctx => {
      await installToolRuntime(ctx);
      new Credentials(ctx);
      new ProfileContext(ctx, profileDir);
      new TypertRegistry(ctx);
      ctx.provide('skills', {
        async snapshot({ cwd } = {}) { return { skills: [], complete: false, cwd }; },
      });
      const tools = ctx.get('tools');
      tools.register(testTool('read_file', 'Read a file'));
      tools.register(testTool('rea_large_probe', 'Reverse-engineering scenario capture'));
      tools.register(testTool('rea_page_probe', 'Reverse-engineering page inspection'));
      tools.register(testTool('large_payload_probe', 'Large schema payload probe'));
    },
  });

  await root.plugin({
    name: 'dsh-tool-router',
    inject: ['tools', 'systemPrompt', 'credentials', 'profileContext', 'typert', 'skills'],
    apply: applyRouter,
  });
  controller = root.get('toolRouter')?.controller;
  assert(controller);
  assert(root.typert.local.list().some(descriptor => `${descriptor.namespace}/${descriptor.method}` === 'toolRouter/invoke'));

  agent = new TestAgent(root, 'runtime-agent');
  await root.serial(scopeTarget(agent, agent), 'agent/created', { agent, source: 'startup' });
  const baseline = await root.systemPrompt.assemble({ agent, scope: agent });
  assert(baseline.tools.some(tool => tool.name === 'tool_router_search'));
  assert(baseline.tools.some(tool => tool.name === 'tool_router_load'));
  assert.equal(baseline.tools.some(tool => tool.name === 'rea_large_probe'), false);
  let downstreamPreStep = false;
  root.on('agent/pre-step', async (_payload, next) => {
    downstreamPreStep = true;
    return next();
  });
  const decision = await root.events.waterfall(
    root,
    'agent/pre-step',
    { agent },
    () => Promise.resolve({ kind: 'enter', messages: [] }),
  );
  assert.deepEqual(decision, { kind: 'enter', messages: [] });
  assert.equal(downstreamPreStep, true);
  const snapshot = controller.engine.snapshots()[0];
  assert.equal(snapshot.baselineBytes, root.tools.schemas(agent).reduce((sum, tool) => sum + schemaBytes(tool), 0));
  assert.equal(snapshot.visibleBytes, baseline.tools.reduce((sum, tool) => sum + schemaBytes(tool), 0));
  assert.ok(snapshot.baselineBytes > snapshot.visibleBytes);

  const searchDefinition = root.tools.get('tool_router_search', agent);
  const loadDefinition = root.tools.get('tool_router_load', agent);
  const found = await searchDefinition.execute({ query: 'reverse engineering' }, { agent, signal: undefined });
  assert.equal(found.status, 'ok');
  assert.equal(found.mode, 'main');
  assert.ok(found.results.some(item => item.name === 'rea_large_probe'));
  assert.equal(found.results.some(item => 'parameters' in item), false);

  const loaded = await loadDefinition.execute({ name: 'rea_large_probe' }, { agent });
  assert.equal(loaded.status, 'loaded');
  assert.equal('parameters' in loaded, false);
  const warm = await root.systemPrompt.assemble({ agent, scope: agent });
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
  await controller.invoke('setKey', { apiKey: 'runtime-test-key' });
  const configured = await controller.snapshot({});
  assert.equal(configured.rerank.configured, true);
  assert(!JSON.stringify(configured).includes('runtime-test-key'));
  await controller.invoke('clearKey', {});
  assert.equal((await controller.snapshot({})).rerank.configured, false);

  assertBetween(management.tools.length, 4, 8, 'runtime tool catalog count');
  console.log(`Runtime verification passed: baseline=${snapshot.baselineBytes}B visible=${snapshot.visibleBytes}B tools=${management.tools.length}`);
} finally {
  if (agent) {
    root.events.emit(scopeTarget(agent, agent), 'agent/disposed', { agent });
    await agent.scope.dispose();
  }
  await root.fiber.dispose?.();
  await rm(profileDir, { recursive: true, force: true });
}
