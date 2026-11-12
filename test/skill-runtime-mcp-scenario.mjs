import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as McpClient from '@deepseek-ai/dsh-mcp-client';
import {
  createRuntimeHarness,
  fixturePlugin,
  installFixtureProvider,
  makeFixtureSkill,
  saveRouterSettings,
  userMessage,
} from './skill-runtime-harness.mjs';

export const MCP_FIXTURE_TOOL = 'mcp__skilltest__read_only_probe';

const fixturePath = fileURLToPath(new URL('./skill-mcp-fixture.mjs', import.meta.url));
export const toolRouterSettings = searchMode => ({
  revision: 0,
  settings: {
    version: 1,
    budgetBytes: 128 * 1024,
    rerank: { enabled: false, endpoint: '', model: '', timeoutMs: 3000 },
    presets: {
      standard: {
        tools: {
          skill: { mode: 'eager', aliases: [] },
          skill_search: { mode: searchMode, aliases: [] },
        },
        groups: [],
      },
    },
  },
});

export async function seedToolRouterSettings(profileDir, searchMode) {
  const target = resolve(profileDir, 'storages', 'tool-router', 'settings.json');
  await mkdir(resolve(target, '..'), { recursive: true });
  await writeFile(target, `${JSON.stringify(toolRouterSettings(searchMode), null, 2)}\n`, 'utf8');
}

function textOf(message) {
  return (message?.content ?? [])
    .filter(block => block.type === 'text')
    .map(block => block.text)
    .join('\n');
}

function schemaBytes(schemas) {
  return schemas.reduce((total, schema) => total + Buffer.byteLength(JSON.stringify(schema), 'utf8'), 0);
}

export async function runMcpRuntimeScenario({ skillSearchMode = 'eager' } = {}) {
  const task = 'Find the read-only MCP probe, load its schema, and read one fixture record.';
  const harness = await createRuntimeHarness({
    router: true,
    extraPlugins: [{
      plugin: McpClient,
      order: 'before-router',
      config: {
        transport: 'stdio',
        serverName: 'skilltest',
        command: process.execPath,
        args: [fixturePath],
        env: {},
        cwd: process.cwd(),
        toolCallTimeoutMs: 5000,
        failOnStartupError: true,
        reconnect: { enabled: false },
      },
    }],
    beforeMount: async ({ profileDir }) => seedToolRouterSettings(profileDir, skillSearchMode),
    respond: (_request, call) => {
      if (call === 1) return { toolCall: { name: 'tool_router_search', args: { query: MCP_FIXTURE_TOOL } } };
      if (call === 2) return { toolCall: { name: 'tool_router_load', args: { name: MCP_FIXTURE_TOOL } } };
      if (call === 3) return { toolCall: { name: MCP_FIXTURE_TOOL, args: { key: 'fixture-key' } } };
      return { text: 'read-only MCP fixture flow completed' };
    },
    configureRouter: async (_service, root) => {
      await saveRouterSettings(root, { enabled: true, pinnedSkills: ['mcp-guide'] });
    },
  });

  try {
    await harness.root.plugin(fixturePlugin('skill-router-mcp-skill-fixtures', ['skills'], ctx => {
      installFixtureProvider(ctx, {
        name: 'mcp-skill-fixtures',
        skills: [makeFixtureSkill({
          name: 'mcp-guide',
          provider: 'mcp-skill-fixtures',
          description: 'A pinned guide for reading local MCP fixture records.',
          content: 'MCP fixture reads are read-only.',
        })],
      });
    }));

    const agent = await harness.createAgent({ cwd: process.cwd() });
    agent.followup(userMessage(task));
    await agent.whenIdle();

    const requests = harness.adapter.requests;
    const coldRequest = requests[0];
    const rawSchemas = harness.root.tools.schemas(agent);
    const baselineBytes = schemaBytes(rawSchemas);
    const visibleBytes = schemaBytes(coldRequest.tools);
    const reduction = baselineBytes === 0 ? 0 : 1 - visibleBytes / baselineBytes;
    const searchResult = requests[1]?.messages.findLast(message => message.role === 'tool');
    const mcpResult = requests[3]?.messages.find(message => (
      message.role === 'tool' && textOf(message).includes('MCP_READ_ONLY_FIXTURE:fixture-key=fixture-value')
    ));

    assert.equal(typeof harness.root.get('toolRouter')?.invoke, 'function', 'tool-router management remote should be registered');
    assert.equal(typeof harness.root.get('skillRouter')?.invoke, 'function', 'skill-router management remote should be registered');
    assert.ok(rawSchemas.filter(schema => schema.name.startsWith('mcp__skilltest__read_only_probe')).length >= 33,
      'the DSH MCP client should register the complete stdio fixture catalog on ToolRuntime');
    assert.ok(coldRequest, 'the actual DSH LlmRuntime request should reach the adapter boundary');
    assert.ok(coldRequest.messages.some(message => message.source?.kind === 'skill-catalog' && message.source.skillRouter === true),
      'the combined skill router should filter the settled native catalog');
    assert.deepEqual(new Set(coldRequest.tools.map(tool => tool.name)),
      new Set(['skill', 'skill_search', 'tool_router_search', 'tool_router_load']),
      'the cold request should expose both router controls and native skill tools only');
    assert.equal(JSON.stringify(coldRequest).includes(MCP_FIXTURE_TOOL), false,
      'the deferred MCP declaration should remain outside the cold request');
    assert.match(textOf(searchResult), /mcp__skilltest__read_only_probe/u,
      'tool_router_search should return the native MCP registration by metadata');
    assert.ok(requests[2].tools.some(tool => tool.name === MCP_FIXTURE_TOOL),
      'tool_router_load should disclose the original DSH MCP tool schema on the next model request');
    assert.ok(mcpResult, 'the original registered MCP tool should execute through DSH ToolRuntime and return its stdio result');
    assert.ok(baselineBytes > 0 && visibleBytes > 0);
    assert.ok(reduction >= 0.70, `captured declaration reduction ${(reduction * 100).toFixed(2)}% is below 70%`);
    assert.ok(visibleBytes <= 50_000, `captured visible declarations are ${visibleBytes} B, above 50,000 B`);

    return {
      adapterBoundary: 'DSH LlmRuntime request passed to DeterministicAdapter.stream',
      externalModelUsed: false,
      credentialsUsed: false,
      mcpTransport: 'official DSH dsh-mcp-client + official MCP SDK stdio client; local newline-delimited read-only fixture server',
      requestCount: requests.length,
      toolDeclarationCapture: {
        baselineToolCount: rawSchemas.length,
        baselineBytes,
        firstRequestToolCount: coldRequest.tools.length,
        firstRequestTools: coldRequest.tools.map(tool => tool.name),
        firstRequestBytes: visibleBytes,
        reductionPercent: Number((reduction * 100).toFixed(2)),
        maxVisibleBytes: 50_000,
      },
      skillCatalogEntries: coldRequest.messages.find(message => message.source?.kind === 'skill-catalog')?.source?.entries?.map(entry => entry.name) ?? [],
      mcpToolName: MCP_FIXTURE_TOOL,
      mcpToolLoadedBeforeExecution: requests[2].tools.some(tool => tool.name === MCP_FIXTURE_TOOL),
      mcpExecutionResult: textOf(mcpResult),
      originalTaskCaptured: JSON.stringify(coldRequest).includes(task),
    };
  } finally {
    await harness.close();
  }
}
