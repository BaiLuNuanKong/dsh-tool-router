import assert from 'node:assert/strict';
import test from 'node:test';
import { defineTool } from '@deepseek-ai/dsh-tools';
import {
  createRuntimeHarness,
  fixturePlugin,
  userMessage,
} from './skill-runtime-harness.mjs';

const FIXTURE_TOOL = 'native_lifecycle_probe';

function textOf(message) {
  return (message?.content ?? [])
    .filter(block => block.type === 'text')
    .map(block => block.text)
    .join('\n');
}

test('disposing the manually mounted router restores native schemas for the same agent', async (t) => {
  const executions = [];
  const fixtureToolPlugin = fixturePlugin('native-lifecycle-fixture', ['tools'], ctx => {
    ctx.tools.register(defineTool({
      name: FIXTURE_TOOL,
      description: 'Return the supplied native lifecycle fixture value.',
      parameters: { value: { type: 'string', required: true } },
      output: {
        schema: { type: 'string' },
        render: (_args, value) => [{ type: 'text', text: value }],
      },
      execute(args) {
        executions.push(args.value);
        return `NATIVE_LIFECYCLE_EXECUTED:${args.value}`;
      },
    }));
  });

  const harness = await createRuntimeHarness({
    router: false,
    extraPlugins: [{ plugin: fixtureToolPlugin, order: 'before-router' }],
    respond: (_request, call) => {
      if (call === 1) return { text: 'first routed request completed' };
      if (call === 2) return { toolCall: { name: FIXTURE_TOOL, args: { value: 'after-unload' } } };
      return { text: 'native followup completed' };
    },
  });

  let routerFiber;
  t.after(async () => {
    await routerFiber?.dispose();
    await harness.close();
  });

  const router = await import('../src/index.mjs');
  routerFiber = await harness.root.plugin(fixturePlugin(router.name, router.inject, router.apply, router.Config));
  const agent = await harness.createAgent();

  agent.followup(userMessage('Check the initial tool-router filter.'));
  await agent.whenIdle();

  const firstRequest = harness.adapter.requests[0];
  assert.ok(firstRequest, 'the first real LlmRuntime request should reach the adapter');
  assert.equal(firstRequest.tools.some(tool => tool.name === FIXTURE_TOOL), false,
    'the manually mounted router should defer the fixture tool in its first request');

  await routerFiber.dispose();
  agent.followup(userMessage('Use the native fixture after the router has unloaded.'));
  await agent.whenIdle();

  const nativeRequest = harness.adapter.requests[1];
  const registeredNames = harness.root.tools.schemas(agent).map(tool => tool.name).sort();
  assert.ok(nativeRequest.tools.some(tool => tool.name === FIXTURE_TOOL),
    'the next request from the same agent should restore the original native tool declaration');
  assert.deepEqual(
    nativeRequest.tools.map(tool => tool.name).sort(),
    registeredNames,
    'without the router, the request should expose the complete native tool schema set',
  );

  const executionResult = harness.adapter.requests[2].messages.find(message => (
    message.role === 'tool' && textOf(message).includes('NATIVE_LIFECYCLE_EXECUTED:after-unload')
  ));
  assert.ok(executionResult, 'the restored tool should execute through the official DSH ToolRuntime pipeline');
  assert.deepEqual(executions, ['after-unload']);
});

for (const routerTiming of ['before-agent-create', 'after-agent-create']) {
  test(`router preserves an agent-scoped native executor (${routerTiming})`, async (t) => {
    const executions = [];
    const fixtureToolPlugin = fixturePlugin('native-agent-scope-fixture', ['tools'], ctx => {
      ctx.tools.register(defineTool({
        name: 'native_agent_scope_probe',
        description: 'Return the supplied native agent-scope fixture value.',
        parameters: { value: { type: 'string', required: true } },
        output: {
          schema: { type: 'string' },
          render: (_args, value) => [{ type: 'text', text: value }],
        },
        execute(args) {
          executions.push(args.value);
          return `NATIVE_AGENT_SCOPE_EXECUTED:${args.value}`;
        },
      }));
    });
    const harness = await createRuntimeHarness({
      router: routerTiming === 'before-agent-create',
      extraPlugins: [{ plugin: fixtureToolPlugin, order: 'before-router' }],
      respond: (_request, call) => {
        if (call === 1) return { toolCall: { name: 'native_agent_scope_probe', args: { value: routerTiming } } };
        return { text: 'agent-scoped native execution completed' };
      },
    });

    let routerFiber;
    t.after(async () => {
      await routerFiber?.dispose();
      await harness.close();
    });
    if (typeof harness.root.tools.setExecutor !== 'function') {
      t.skip('this runtime does not expose scoped tool-executor selection');
      return;
    }

    const agent = await harness.createAgent({
      setup: async agentCtx => {
        await agentCtx.plugin({
          name: 'native-agent-scope-executor',
          inject: ['tools', 'systemPrompt'],
          async apply(ctx) {
            const { NativeToolExecutor } = await import('@deepseek-ai/dsh-tool-executor-native');
            ctx.tools.setExecutor(new NativeToolExecutor(ctx));
          },
        });
      },
    });
    if (routerTiming === 'after-agent-create') {
      const router = await import('../src/index.mjs');
      routerFiber = await harness.root.plugin(fixturePlugin(router.name, router.inject, router.apply, router.Config));
    }

    agent.followup(userMessage('Use the native tool from the agent setup scope.'));
    await agent.whenIdle();

    const request = harness.adapter.requests[0];
    const registeredNames = agent.ctx.tools.schemas(agent).map(tool => tool.name).sort();
    assert.ok(request, 'agent creation and the first real LlmRuntime request should succeed');
    assert.ok(request.tools.some(tool => tool.name === 'native_agent_scope_probe'),
      'the agent-scoped native executor should retain the original tool declaration');
    assert.deepEqual(
      request.tools.map(tool => tool.name).sort(),
      registeredNames,
      'the router should leave the complete native tool presentation intact for the scoped executor',
    );

    const executionResult = harness.adapter.requests[1].messages.find(message => (
      message.role === 'tool' && textOf(message).includes(`NATIVE_AGENT_SCOPE_EXECUTED:${routerTiming}`)
    ));
    assert.ok(executionResult, 'the agent-scoped native tool should execute through DSH ToolRuntime');
    assert.deepEqual(executions, [routerTiming]);
  });
}
