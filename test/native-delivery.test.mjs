import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import * as FileTools from '@deepseek-ai/dsh-tool-fs';
import * as Present from '@deepseek-ai/dsh-tool-present';
import { createRuntimeHarness, installFixtureProvider, makeFixtureSkill, userMessage } from './skill-runtime-harness.mjs';
import { mcpFixtureClient, MCP_FIXTURE_TOOL } from './skill-runtime-mcp-scenario.mjs';

test('Native agent discovers real file tools, delivers the file and accepts a slash skill next turn', async t => {
  const filename = 'router-acceptance.md';
  const content = '# Native delivery\n\nfixture-value\n';
  const actions = [
    ['mcp__skilltest__load_tools', { tools: ['read_only_probe'] }],
    [MCP_FIXTURE_TOOL, { key: 'fixture-key' }],
    ['skill', { name: 'report-guide' }],
    ['tool_router_search', { query: 'write' }],
    ['tool_router_load', { name: 'write' }],
    ['write', { file_path: filename, content }],
    ['read', { file_path: filename }],
    ['tool_router_search', { query: 'present' }],
    ['tool_router_load', { name: 'present' }],
    ['present', { files: [{ path: filename }] }],
  ];
  const h = await createRuntimeHarness({
    router: true, localFileSystem: true,
    extraPlugins: [
      mcpFixtureClient('on-demand'),
      { order: 'before-router', plugin: FileTools, config: { readImage: false, edit: false } },
      { order: 'before-router', plugin: Present },
    ],
    respond: (_, step) => {
      const action = actions[step - 1];
      return action ? { toolCall: { name: action[0], args: action[1] } } : { text: 'done' };
    },
    configureRouter: async (_, root) => {
      const { controller } = root.get('toolRouter');
      const settings = controller.store.get();
      settings.presets.standard = { groups: [], tools: { write: { mode: 'deferred', aliases: [] } } };
      await controller.invoke('save', { settings, expectedRevision: 0 });
    },
  });
  t.after(() => h.close());
  const provider = 'delivery-fixtures';
  installFixtureProvider(h.root, { name: provider, skills: [
    makeFixtureSkill({ name: 'report-guide', provider, description: 'Write reports. Keep details private.', content: 'REPORT GUIDE BODY' }),
    makeFixtureSkill({ name: 'inspect-report', provider, content: 'INSPECTION BODY', modelInvocable: false }),
  ] });
  const agent = await h.createAgent({ cwd: h.runtimeRoot });
  agent.followup(userMessage('Use the MCP record and the report guide to write, check and present a report.'));
  await agent.whenIdle();
  const { requests } = h.adapter;
  const has = (i, name) => requests[i].tools.some(tool => tool.name === name);
  const result = i => requests[i + 1].messages.findLast(message => message.role === 'tool');
  const text = message => message.content.map(block => block.text).join('\n');
  assert.equal(requests.length, actions.length + 1);
  for (const [i, [name]] of actions.entries()) {
    assert.ok(has(i, name), 'missing declaration at step ' + (i + 1) + ': ' + name);
    assert.ok(!result(i).isError, text(result(i)));
  }
  assert.ok(!has(0, MCP_FIXTURE_TOOL));
  assert.match(text(result(1)), /MCP_READ_ONLY_FIXTURE:fixture-key=fixture-value/);
  const catalog = requests[0].messages.find(message => message.source?.kind === 'skill-catalog');
  assert.equal(catalog.source.entries[0].description, 'Write reports.');
  assert.doesNotMatch(JSON.stringify(requests[0].messages), /REPORT GUIDE BODY|INSPECTION BODY/);
  assert.match(text(result(2)), /REPORT GUIDE BODY/);
  for (const [i, name] of [[3, 'write'], [7, 'present']]) {
    assert.ok(requests.slice(0, i + 2).every(req => !req.tools.some(tool => tool.name === name)));
    const found = JSON.parse(text(result(i)));
    assert.equal(found.status, 'ok');
    assert.ok(found.results.some(tool => tool.name === name));
    assert.equal(JSON.parse(text(result(i + 1))).status, 'loaded');
    assert.ok(has(i + 2, name));
  }
  const path = resolve(h.runtimeRoot, filename);
  assert.equal(await readFile(path, 'utf8'), content);
  assert.match(text(result(6)), /fixture-value/);
  const events = () => agent.session.snapshotEvents();
  const deliveries = events().filter(event => event.type === 'deliverables/presented');
  assert.equal(deliveries.length, 1);
  assert.equal(deliveries[0].data.files[0].path, path);

  agent.followup(userMessage('/inspect-report Verify the delivery.'));
  await agent.whenIdle();
  assert.equal(requests.length, actions.length + 2);
  const instructions = requests.at(-1).messages.filter(message => message.source?.kind === 'skill-invocation');
  assert.equal(instructions.length, 1);
  assert.equal(instructions[0].source.name, 'inspect-report');
  assert.match(text(instructions[0]), /INSPECTION BODY/);
  assert.equal(events().filter(e => e.type === 'user/message' && e.data.source?.kind === 'skill-catalog').length, 1);
  assert.equal(events().filter(e => e.type === 'tool/call' && e.data.name === 'skill').length, 1);
});
