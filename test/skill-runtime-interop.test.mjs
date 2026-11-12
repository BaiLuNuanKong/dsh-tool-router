import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createRuntimeHarness,
  fixturePlugin,
  installFixtureProvider,
  makeFixtureSkill,
  saveRouterSettings,
  userMessage,
} from './skill-runtime-harness.mjs';
import { runMcpRuntimeScenario, seedToolRouterSettings } from './skill-runtime-mcp-scenario.mjs';

test('merged runtime routes, loads, and executes a real read-only MCP stdio tool with bounded captured declarations', async () => {
  const capture = await runMcpRuntimeScenario();

  assert.equal(capture.requestCount, 4, 'search, load, native MCP execution, and final response should be distinct DSH requests');
  assert.equal(capture.externalModelUsed, false);
  assert.equal(capture.credentialsUsed, false);
  assert.equal(capture.mcpToolLoadedBeforeExecution, true);
  assert.equal(capture.originalTaskCaptured, true);
  assert.ok(capture.toolDeclarationCapture.reductionPercent >= 70);
  assert.ok(capture.toolDeclarationCapture.firstRequestBytes <= 50_000);
  assert.deepEqual(capture.skillCatalogEntries, ['mcp-guide']);
  assert.match(capture.mcpExecutionResult, /MCP_READ_ONLY_FIXTURE:fixture-key=fixture-value/u);
});

test('merged skill selector fails open when the tool router defers native skill_search', async (t) => {
  const harness = await createRuntimeHarness({
    router: true,
    respond: () => ({ text: 'native catalog fallback observed' }),
    beforeMount: async ({ profileDir }) => seedToolRouterSettings(profileDir, 'deferred'),
    configureRouter: async (_service, root) => {
      await saveRouterSettings(root, { enabled: true, pinnedSkills: ['fallback-guide'] });
    },
  });
  t.after(() => harness.close());
  await harness.root.plugin(fixturePlugin('skill-router-interop-fallback-fixtures', ['skills'], ctx => {
    installFixtureProvider(ctx, {
      name: 'interop-fallback-fixtures',
      skills: [makeFixtureSkill({
        name: 'fallback-guide',
        provider: 'interop-fallback-fixtures',
        description: 'Native catalog fallback entry.',
      })],
    });
  }));

  const agent = await harness.createAgent();
  agent.followup(userMessage('Check that the deferred skill search leaves the native catalog authoritative.'));
  await agent.whenIdle();

  const request = harness.adapter.requests[0];
  const catalog = request.messages.findLast(message => message.source?.kind === 'skill-catalog');
  assert.ok(catalog, 'the native plugin should publish its catalog');
  assert.notEqual(catalog.source.skillRouter, true, 'the skill selector must fail open without visible skill_search');
  assert.ok(request.tools.some(tool => tool.name === 'skill'), 'native skill loading remains available');
  assert.equal(request.tools.some(tool => tool.name === 'skill_search'), false, 'tool routing should preserve the deferred policy');
  assert.ok(request.tools.some(tool => tool.name === 'tool_router_search'), 'the tool router keeps its own eager entry point');
});
