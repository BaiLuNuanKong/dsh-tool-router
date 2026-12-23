import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { fileURLToPath } from 'node:url';
import * as McpClient from '@deepseek-ai/dsh-mcp-client';
import {
  createRuntimeHarness, fixturePlugin, installFixtureProvider, makeFixtureSkill, userMessage,
} from './skill-runtime-harness.mjs';

export const MCP_FIXTURE_TOOL = 'mcp__skilltest__read_only_probe';
const loader = 'mcp__skilltest__load_tools';
const task = 'Use the host MCP tools to read one fixture record.';
const body = 'MCP fixture reads are read-only.';
const catalogs = request => request.messages.filter(message => message.source?.kind === 'skill-catalog');
const text = message => message?.content.filter(block => block.type === 'text').map(block => block.text).join('\n') ?? '';
const result = request => text(request.messages.findLast(message => message.role === 'tool'));
const bytes = tools => Buffer.byteLength(JSON.stringify(tools));
const has = (request, name) => request.tools.some(tool => tool.name === name);

export function mcpFixtureClient(toolLoading) {
  return {
    plugin: McpClient, order: 'before-router',
    config: {
      transport: 'stdio', serverName: 'skilltest', command: process.execPath,
      args: [fileURLToPath(new URL('./skill-mcp-fixture.mjs', import.meta.url))],
      env: {}, cwd: process.cwd(), toolLoading, toolCallTimeoutMs: 5000,
      failOnStartupError: true, reconnect: { enabled: false },
    },
  };
}

async function turn(agent, message) {
  agent.followup(userMessage(message));
  await agent.whenIdle();
}

async function baseline() {
  const harness = await createRuntimeHarness({ extraPlugins: [mcpFixtureClient('eager')] });
  try {
    await turn(await harness.createAgent(), task);
    const tools = harness.adapter.requests[0].tools;
    assert.equal(tools.filter(tool => tool.name.startsWith(MCP_FIXTURE_TOOL)).length, 33);
    return tools;
  } finally {
    await harness.close();
  }
}

export async function runMcpRuntimeScenario({ toolLoading = 'eager' } = {}) {
  const official = toolLoading === 'on-demand';
  const raw = official ? undefined : await baseline();
  const actions = [
    ...(official ? [{ name: loader, args: { tools: ['read_only_probe'] } }] : []),
    { name: MCP_FIXTURE_TOOL, args: { key: 'fixture-key' } },
    { name: 'skill', args: { name: 'mcp-guide' } },
  ];
  let revoke;
  let reads = 0;
  const harness = await createRuntimeHarness({
    router: true, extraPlugins: [mcpFixtureClient(toolLoading)],
    respond: (_request, call) => ({ toolCall: actions[call - 1] }),
  });
  try {
    await harness.root.plugin(fixturePlugin('skill-router-mcp-skill-fixtures', ['skills'], ctx => {
      revoke = installFixtureProvider(ctx, {
        name: 'mcp-skill-fixtures', onGet: () => reads++,
        skills: [makeFixtureSkill({
          name: 'mcp-guide', provider: 'mcp-skill-fixtures',
          description: 'Guide for reading local MCP records. '.repeat(8), content: body,
        })],
      });
    }));
    const agent = await harness.createAgent();
    await turn(agent, task);
    const requests = harness.adapter.requests;
    const cold = requests[0];
    const execution = actions.length - 2;
    assert.equal(requests.length, actions.length + 1);
    for (const [index, action] of actions.entries()) {
      assert.ok(has(requests[index], action.name), action.name + ' must be declared before execution');
    }
    assert.ok(catalogs(cold)[0]?.source.skillRouterScope, JSON.stringify(catalogs(cold)));
    assert.ok(has(cold, 'skill'));
    assert.equal(has(cold, MCP_FIXTURE_TOOL), !official);
    if (official) {
      assert.ok(has(cold, loader));
    } else {
      assert.ok(has(cold, 'tool_router_search') && has(cold, 'tool_router_load'), JSON.stringify(cold.tools.map(t => t.name)));
      const mcp = tools => tools.filter(tool => tool.name.startsWith('mcp__'));
      assert.deepEqual(mcp(cold.tools), mcp(raw), 'eager MCP definitions must survive unchanged');
    }
    assert.ok(has(requests[execution], MCP_FIXTURE_TOOL), result(requests[execution]));
    const mcpExecutionResult = result(requests[execution + 1]);
    assert.match(mcpExecutionResult, /MCP_READ_ONLY_FIXTURE:fixture-key=fixture-value/u);
    assert.equal(reads, 1);
    assert.ok(requests.at(-1).messages.some(message => text(message).includes(body)));
    await revoke();
    actions[requests.length] = { name: 'skill', args: { name: 'mcp-guide' } };
    await turn(agent, 'Retry the guide after access revocation.');
    assert.equal(requests.at(-1).messages.findLast(message => message.role === 'tool')?.isError, true);
    const denial = result(requests.at(-1));
    assert.match(denial, /unknown or no longer available/u);
    assert.equal(reads, 1);
    return {
      toolLoading, requestCount: requests.length,
      externalModelUsed: requests.some(r => r.provider !== 'skill-router-fixture' || r.model !== 'deterministic-fixture'),
      credentialsUsed: requests.some(r => Boolean(r.apiKey || r.credentials)),
      duplicateCatalogs: Math.max(...requests.map(r => catalogs(r).length - new Set(catalogs(r).map(text)).size)),
      revokedSkillBlocked: reads === 1 && denial.includes('no longer available'),
      skillBodyReads: reads,
      toolDeclarationCapture: {
        firstRequestTools: cold.tools.map(tool => tool.name), firstRequestBytes: bytes(cold.tools),
        ...(raw && { baselineToolCount: raw.length, baselineBytes: bytes(raw),
          unchangedMcpTools: cold.tools.filter(t => t.name.startsWith('mcp__')).length }),
      },
      skillCatalogEntries: catalogs(cold)[0].source.entries.map(entry => entry.name),
      mcpToolLoadedBeforeExecution: has(requests[execution], MCP_FIXTURE_TOOL),
      mcpExecutionResult, originalTaskCaptured: cold.messages.some(message => text(message).includes(task)),
    };
  } finally {
    await harness.close();
  }
}
