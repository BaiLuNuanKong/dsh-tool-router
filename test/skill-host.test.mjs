import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';

import { Context } from '@deepseek-ai/cordis';
import { createScope } from '@deepseek-ai/dsh-scope';
import { defineTool } from '@deepseek-ai/dsh-tools';
import { SystemPrompt } from '@deepseek-ai/dsh-system-prompt';
import SkillRegistry from '@deepseek-ai/dsh-skill';
import TypertRegistry from '@deepseek-ai/dsh-typert-registry';
import { installToolRuntime } from './runtime-host.mjs';

let host;
try {
  host = await import('../src/index.mjs');
} catch (error) {
  if (error?.code !== 'ERR_MODULE_NOT_FOUND') throw error;
}

async function installRuntimeServices(root) {
  await root.plugin(SystemPrompt, {});
  await installToolRuntime(root);
  await root.plugin(SkillRegistry);
  await root.plugin({
    name: 'skill-host-native-skill-tool-fixture',
    inject: ['tools'],
    apply(ctx) {
      ctx.tools.register(defineTool({
        name: 'skill',
        description: 'Load one available skill by its exact name.',
        parameters: { name: { type: 'string', required: true } },
        output: {
          schema: { type: 'string' },
          render: (_args, value) => [{ type: 'text', text: String(value) }],
        },
        execute: () => 'skill fixture',
      }));
    },
  });
  await root.plugin(TypertRegistry, {});
}

async function createAgentFixture(root, { id, cwd, registry }) {
  const agent = {
    id,
    session: { header: { id, ...(cwd === undefined ? {} : { cwd }) } },
  };
  const scope = createScope(root, agent);
  agent.ctx = scope.ctx.isolate('skills');
  await agent.ctx.inject([], ctx => { ctx.provide('skills', registry); });
  return { agent, scope };
}

test('host plugin module is available for DSH installation', () => {
  assert.equal(typeof host?.apply, 'function', 'host plugin should export apply');
});

test('host registers the bounded search schema and keeps permission checks server-side', { skip: !host }, async (t) => {
  const profileDir = await mkdtemp(join(import.meta.dirname, '..', '.skill-router-host-'));
  const root = new Context();
  const calls = [];
  const registry = {
    async snapshot(options) {
      calls.push(options);
      return {
        complete: true,
        skills: [{
          name: 'review',
          description: 'Review code changes.',
          whenToUse: 'Use when reviewing code.',
          invocation: { modelInvocable: true, userInvocable: true },
          source: 'fixture',
          provider: 'fixture'
        }]
      };
    }
  };
  let agentScope;
  let agent;
  let liveAgents = [];
  let invocation;

  t.after(async () => {
    await agentScope?.dispose();
    await root.fiber.dispose();
    await rm(profileDir, { recursive: true, force: true });
  });

  await installRuntimeServices(root);
  ({ agent, scope: agentScope } = await createAgentFixture(root, {
    id: 'session-1', cwd: 'C:\\workspace', registry,
  }));
  liveAgents = [agent];
  await root.plugin({
    name: 'skill-router-test-runtime',
    apply(ctx) {
      ctx.provide('credentials', {
        async resolve() { return undefined; },
        async describe() { return { configured: false }; },
        async set() {},
        async unset() {},
      });
      ctx.provide('profileContext', { dir: profileDir });
      ctx.provide('agents', { list: () => liveAgents });
      ctx.provide('loader', { entries: () => [] });
      ctx.provide('workingDirectory', { async ensure(currentAgent) { return currentAgent.session.header.cwd; } });
      ctx.root.reflect.accessor('invocation', { get: () => invocation });
    }
  });
  await root.plugin(host);

  assert.equal(typeof root.get('toolRouter')?.invoke, 'function', 'merged host should keep the tool-router remote');
  assert.equal(typeof root.get('skillRouter')?.invoke, 'function', 'merged host should expose the skill-router remote');

  const tool = root.tools.get('skill_search');
  assert.ok(tool, 'skill_search should be registered in the native tool registry');
  assert.deepEqual(tool.parameters.required, ['query']);
  assert.equal(tool.parameters.properties.query.type, 'string');
  assert.equal(tool.parameters.properties.limit.type, 'integer');
  assert.equal(tool.parameters.properties.limit.minimum, 1);
  assert.equal(tool.parameters.properties.limit.maximum, 10);
  assert.equal(tool.parameters.properties.cursor.type, 'string');

  const abort = new AbortController();
  const found = await tool.execute({ query: 'review', limit: 3 }, { agent, signal: abort.signal });
  assert.equal(found.results[0].name, 'review');
  assert.equal(calls[0].cwd, agent.session.header.cwd);
  assert.equal(calls[0].scope, agent);
  assert.equal(calls[0].signal, abort.signal);

  const remote = root.get('skillRouter');
  invocation = { peer: { principal: { kind: 'user' } } };
  await assert.rejects(remote.invoke('snapshot', '{}'), { code: 'permission-denied' });

  invocation = { peer: { principal: { kind: 'owner' } } };
  const snapshot = JSON.parse(await remote.invoke('snapshot', '{"sessionId":"session-1"}'));
  assert.equal(snapshot.selectedSessionId, 'session-1');
  assert.deepEqual(snapshot.sessions, [{ id: 'session-1', label: 'session-1' }]);
  assert.equal(snapshot.skills[0].name, 'review');
});

test('prepended hooks observe settled tools, preserve explicit invocations and ignore the separate tool router conflict', { skip: !host }, async (t) => {
  const profileDir = await mkdtemp(join(import.meta.dirname, '..', '.skill-router-hooks-'));
  const root = new Context();
  const snapshotCalls = [];
  const registry = {
    async snapshot(options) {
      snapshotCalls.push(options);
      return { complete: true, skills: [{
        name: 'review', description: 'Review code changes.', whenToUse: 'Use when reviewing code.',
        invocation: { modelInvocable: true, userInvocable: true }, source: 'fixture', provider: 'fixture'
      }] };
    }
  };
  let agentScope;
  let agent;
  const ensureCalls = [];
  const loaderEntries = [];
  let invocation;
  t.after(async () => {
    await agentScope?.dispose();
    await root.fiber.dispose();
    await rm(profileDir, { recursive: true, force: true });
  });

  await installRuntimeServices(root);
  ({ agent, scope: agentScope } = await createAgentFixture(root, {
    id: 'session-2', registry,
  }));
  await root.plugin({
    name: 'skill-router-hook-test-runtime',
    apply(ctx) {
      ctx.provide('credentials', {
        async resolve() { return undefined; },
        async describe() { return { configured: false }; },
        async set() {},
        async unset() {},
      });
      ctx.provide('profileContext', { dir: profileDir });
      ctx.provide('agents', { list: () => [agent] });
      ctx.provide('loader', { entries: () => loaderEntries });
      ctx.provide('workingDirectory', { async ensure(currentAgent, signal) {
        ensureCalls.push({ agent: currentAgent, signal });
        return currentAgent.session.header.cwd ?? 'C:\\initialized';
      } });
      ctx.root.reflect.accessor('invocation', { get: () => invocation });
    }
  });
  await root.plugin(host);
  const remote = root.get('skillRouter');
  invocation = { peer: { principal: { kind: 'owner' } } };
  await remote.invoke('save', JSON.stringify({
    settings: { enabled: true, pinnedSkills: ['review'] }, expectedRevision: 0, sessionId: 'session-2'
  }));
  ensureCalls.length = 0;
  snapshotCalls.length = 0;

  let settledToolsSeen = false;
  root.on('system-prompt/assemble', async (assembly, _context, next) => {
    const settled = await next();
    settledToolsSeen = true;
    return { ...settled, tools: root.tools.schemas(agent) };
  });
  const assembly = await root.events.waterfall(root, 'system-prompt/assemble', { tools: [] }, { scope: agent }, () => Promise.resolve({ tools: root.tools.schemas(agent) }));
  assert.equal(settledToolsSeen, true);
  assert.deepEqual(assembly.tools.map(({ name }) => name).sort(), root.tools.schemas(agent).map(({ name }) => name).sort());
  assert.equal(ensureCalls[0].agent, agent, 'the first assembly initializes the effective cwd before the first pre-step');
  assert.equal(agent.session.header.cwd, undefined, 'effective cwd comes from the service without directly rewriting the session header');

  const explicitInvocation = {
    id: 'explicit-invocation', role: 'user', content: [{ type: 'text', text: '/review' }],
    source: { kind: 'skill-invocation', name: 'review', form: 'instructions' }
  };
  const nativeCatalog = {
    id: 'native-catalog', role: 'user', content: [{ type: 'text', text: 'native catalog' }],
    source: { kind: 'skill-catalog', form: 'catalog', entries: [{ name: 'review', description: 'Review code changes.' }] }
  };
  root.on('agent/pre-step', async (_payload, next) => {
    const decision = await next();
    return { ...decision, messages: [...decision.messages, nativeCatalog, explicitInvocation] };
  });
  const decision = await root.events.waterfall(root, 'agent/pre-step', {
    agent, messages: [], signal: new AbortController().signal
  }, () => Promise.resolve({ kind: 'accept', messages: [] }));

  assert.ok(decision.messages.includes(explicitInvocation), 'explicit /name invocation must survive filtering');
  assert.ok(!decision.messages.includes(nativeCatalog), 'the full native catalog draft should be replaced');
  assert.equal(decision.messages.find((message) => message.source?.skillRouter === true)?.source.entries[0].name, 'review');
  assert.equal(snapshotCalls.at(-1).cwd, 'C:\\initialized', 'native registry snapshot uses the effective cwd established before filtering');
  assert.equal(snapshotCalls.at(-1).scope, agent);

  loaderEntries.push({ options: { name: 'dsh-tool-router', id: 'tool-router' }, fiber: { state: 2 } });
  await root.events.waterfall(root, 'system-prompt/assemble', { tools: [] }, { scope: agent }, () => Promise.resolve({ tools: root.tools.schemas(agent) }));
  const underToolRouter = await root.events.waterfall(root, 'agent/pre-step', {
    agent, messages: [nativeCatalog], signal: new AbortController().signal
  }, () => Promise.resolve({ kind: 'accept', messages: [nativeCatalog] }));
  assert.ok(underToolRouter.messages.some((message) => message.source?.skillRouter === true), 'the existing tool router is not a catalog conflict');

  loaderEntries.push({ options: { name: 'dsh-skill-loader', id: 'legacy-skill-loader' }, fiber: { state: 2 } });
  await root.events.waterfall(root, 'system-prompt/assemble', { tools: [] }, { scope: agent }, () => Promise.resolve({ tools: root.tools.schemas(agent) }));
  const underCatalogConflict = await root.events.waterfall(root, 'agent/pre-step', {
    agent, messages: [nativeCatalog], signal: new AbortController().signal
  }, () => Promise.resolve({ kind: 'accept', messages: [nativeCatalog] }));
  assert.ok(underCatalogConflict.messages.includes(nativeCatalog), 'a known active catalog controller keeps the native catalog draft');
});

test('host preserves resolved cwd on registry failure and treats cwd resolution failure as unknown', { skip: !host }, async (t) => {
  const profileDir = await mkdtemp(join(import.meta.dirname, '..', '.skill-router-cwd-failure-'));
  const root = new Context();
  const cwdCalls = [];
  const registryCalls = [];
  let cwd = 'C:\\workspace';
  let failEnsure = false;
  const registry = {
    async snapshot(options) {
      registryCalls.push(options.cwd);
      if (options.cwd === 'D:\\other') throw new Error('registry failed after projection moved');
      return {
        complete: true,
        skills: [
          { name: 'alpha', description: 'Alpha guide', whenToUse: '', invocation: { modelInvocable: true } },
          { name: 'beta', description: 'Beta guide', whenToUse: '', invocation: { modelInvocable: true } }
        ]
      };
    }
  };
  let agentScope;
  let agent;
  let invocation;
  t.after(async () => {
    await agentScope?.dispose();
    await root.fiber.dispose();
    await rm(profileDir, { recursive: true, force: true });
  });

  await installRuntimeServices(root);
  ({ agent, scope: agentScope } = await createAgentFixture(root, {
    id: 'cwd-failure-session', cwd: 'C:\\workspace', registry,
  }));
  await root.plugin({
    name: 'skill-router-cwd-failure-test-runtime',
    apply(ctx) {
      ctx.provide('credentials', {
        async resolve() { return undefined; },
        async describe() { return { configured: false }; },
        async set() {},
        async unset() {},
      });
      ctx.provide('profileContext', { dir: profileDir });
      ctx.provide('agents', { list: () => [agent] });
      ctx.provide('loader', { entries: () => [] });
      ctx.provide('workingDirectory', { async ensure(_agent, signal) {
        signal?.throwIfAborted();
        if (failEnsure) throw new Error('working directory could not be resolved');
        cwdCalls.push(cwd);
        return cwd;
      } });
      ctx.root.reflect.accessor('invocation', { get: () => invocation });
    }
  });
  await root.plugin(host);

  const tools = root.tools.schemas(agent);
  await root.events.waterfall(root, 'system-prompt/assemble', { tools: [] }, { scope: agent }, () => Promise.resolve({ tools }));
  const searchTool = root.tools.get('skill_search');
  const first = await searchTool.execute({ query: '', limit: 1 }, { agent });
  assert.equal(first.results[0].name, 'alpha');
  assert.equal(typeof first.nextCursor, 'string');

  cwd = 'D:\\other';
  await root.events.waterfall(root, 'system-prompt/assemble', { tools: [] }, { scope: agent }, () => Promise.resolve({ tools }));
  const afterMove = await searchTool.execute({ query: '', limit: 1, cursor: first.nextCursor }, { agent });
  assert.equal(afterMove.status, 'stale_cursor');
  assert.deepEqual(afterMove.results, []);

  invocation = { peer: { principal: { kind: 'owner' } } };
  const remote = root.get('skillRouter');
  const failedD = JSON.parse(await remote.invoke('snapshot', JSON.stringify({ sessionId: agent.id })));
  assert.equal(failedD.status.active, false);
  assert.equal(failedD.metrics.skillCount, 0);
  assert.deepEqual(failedD.skills, []);
  assert.ok(registryCalls.includes('D:\\other'));

  failEnsure = true;
  const resolvedCwds = [...cwdCalls];
  const failedUnknown = JSON.parse(await remote.invoke('snapshot', JSON.stringify({ sessionId: agent.id })));
  assert.equal(failedUnknown.status.active, false);
  assert.equal(failedUnknown.metrics.skillCount, 0);
  assert.deepEqual(failedUnknown.skills, []);
  assert.deepEqual(cwdCalls, resolvedCwds, 'registry snapshot is not called after cwd resolution fails');
});
