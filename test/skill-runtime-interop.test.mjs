import assert from 'node:assert/strict';
import test from 'node:test';
import { runMcpRuntimeScenario } from './skill-runtime-mcp-scenario.mjs';

import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { defineTool } from '@deepseek-ai/dsh-tools';
import {
  createRuntimeHarness, fixturePlugin, installFixtureProvider, makeFixtureSkill, userMessage,
} from './skill-runtime-harness.mjs';

for (const toolLoading of ['eager', 'on-demand']) {
  test(`rc.4 stdio MCP ${toolLoading} loads once, executes, and respects native skill revocation`, async () => {
    const capture = await runMcpRuntimeScenario({ toolLoading });
    assert.equal(capture.requestCount, toolLoading === 'eager' ? 5 : 6);
    assert.equal(capture.revokedSkillBlocked, true);
    assert.equal(capture.duplicateCatalogs, 0);
    assert.equal(capture.externalModelUsed, false);
    assert.equal(capture.credentialsUsed, false);
    assert.equal(capture.mcpToolLoadedBeforeExecution, true);
    assert.equal(capture.originalTaskCaptured, true);
    assert.deepEqual(capture.skillCatalogEntries, ['mcp-guide']);
    if (toolLoading === 'eager') {
      assert.equal(capture.toolDeclarationCapture.unchangedMcpTools, 33);
      assert.equal(capture.toolDeclarationCapture.firstRequestTools.length, 36);
    }
  });
}

// Simulate loader provenance and a local aggregate skill. No Magpie process or network.
for (const skillHub of [false, true]) for (const toolHub of [false, true]) {
  test(`rc.4 independent routing with simulated skillHub=${skillHub} toolHub=${toolHub}`, async t => {
    const home = process.platform === 'win32' ? 'USERPROFILE' : 'HOME';
    const saved = process.env[home];
    t.after(() => {
      if (saved === undefined) delete process.env[home];
      else process.env[home] = saved;
    });
    const harness = await createRuntimeHarness({
      router: true,
      beforeMount: async ({ root, runtimeRoot }) => {
        process.env[home] = runtimeRoot;
        const skill = makeFixtureSkill({
          provider: 'matrix', name: 'renamed-guide', description: 'A detailed guide. '.repeat(15),
        });
        if (skillHub) {
          const dir = join(runtimeRoot, '.config', 'magpie', 'skill-router', 'abcdef123456');
          await mkdir(dir, { recursive: true });
          skill.path = join(dir, 'SKILL.md');
          await writeFile(skill.path, 'fixture');
        }
        await root.plugin(fixturePlugin('matrix-provider', ['skills', 'tools'], ctx => {
          installFixtureProvider(ctx, { name: 'matrix', skills: [skill] });
          if (!toolHub) return;
          const definitions = ['find_tools', 'call_tool'].map(raw => defineTool({
            name: 'mcp__renamed__' + raw, description: raw, parameters: {},
            output: { schema: { type: 'string' }, render: () => [] },
            execute() { throw new Error('simulated hub must not execute'); },
          }));
          for (const definition of definitions) ctx.tools.register(definition);
          // Simulate an owning status handle; rc.4 normally shares status only.
          ctx.provide('mcpManager', {
            config: { servers: { get: () => ({ renamed: {
              transport: 'streamable-http', url: 'http://localhost/mcp/magpie/hub/dsh',
            } }) } },
            list: () => [{ name: 'renamed', status: {
              current: () => ({ state: 'connected' }), registers: definition => definitions.includes(definition),
            } }],
          });
        }));
      },
    });
    t.after(() => harness.close());
    const agent = await harness.createAgent();
    agent.followup(userMessage('Inspect independent routing.'));
    await agent.whenIdle();
    const [request] = harness.adapter.requests;
    const catalog = request.messages.find(message => message.source?.kind === 'skill-catalog');
    assert.ok(catalog);
    assert.equal(Boolean(catalog.source.skillRouterScope), !skillHub);
    const names = request.tools.map(tool => tool.name);
    const session = harness.root.get('toolRouter').controller.engine.snapshots()[0];
    assert.equal(session.toolReason, toolHub ? 'magpie' : 'absent');
    assert.equal(names.includes('tool_router_search'), true);
    assert.equal(names.includes('tool_router_load'), true);
    assert.equal(names.includes('mcp__renamed__find_tools'), toolHub);
    assert.equal(names.includes('mcp__renamed__call_tool'), toolHub);
  });
}
