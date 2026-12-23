import test from 'node:test';
import assert from 'node:assert/strict';
import { defineTool, projectToolSchema } from '@deepseek-ai/dsh-tools';
import { createRuntimeHarness, fixturePlugin, installFixtureProvider, makeFixtureSkill, userMessage } from './skill-runtime-harness.mjs';

const bytes = value => Buffer.byteLength(JSON.stringify(value), 'utf8');
const large = 'rea_probe_0';
function tools(ctx) {
  for (let index = 0; index < 353; index++) {
    const name = (index < 125 ? 'rea_probe_' : 'fixture_') + index;
    const definition = defineTool({
      name, description: '工具说明。'.repeat(64), parameters: {},
      output: { schema: { type: 'string' }, render: (_, value) => [{ type: 'text', text: value }] },
      execute: () => 'ORIGINAL_PROBE_RESULT',
    });
    if (index === 0) {
      const delta = 181 * 1024 - bytes(projectToolSchema(definition, false));
      ctx.tools.register({ ...definition, description: definition.description + 'x'.repeat(delta) });
    } else {
      ctx.tools.register(definition);
    }
  }
  installFixtureProvider(ctx, {
    name: 'catalog-fixture',
    skills: Array.from({ length: 100 }, (_, i) => makeFixtureSkill({
      name: 'skill-' + i, provider: 'catalog-fixture', description: '简短技能摘要。' + '不必重复的细节'.repeat(25),
      content: 'DO_NOT_INCLUDE_IN_COLD_CATALOG',
    })),
  });
}

async function measure(router) {
  const h = await createRuntimeHarness({
    router, extraPlugins: [{ order: 'before-router', plugin: fixturePlugin('volume', ['tools', 'skills'], tools) }],
    respond: (_, call) => {
      if (router && call === 1) return { toolCall: { name: 'tool_router_load', args: { name: large } } };
      if (router && call === 2) return { toolCall: { name: large, args: {} } };
      return { text: 'done' };
    },
  });
  try {
    const agent = await h.createAgent();
    agent.followup(userMessage('Compare cold requests.'));
    await agent.whenIdle();
    const [cold, loaded, result] = h.adapter.requests;
    const catalog = cold.messages.find(message => message.source?.kind === 'skill-catalog');
    assert.equal(catalog.source.entries.length, 100);
    assert.doesNotMatch(JSON.stringify(cold.messages), /DO_NOT_INCLUDE_IN_COLD_CATALOG/);
    if (router) {
      assert.equal(cold.tools.some(t => t.name === large), false);
      assert.equal(bytes(loaded.tools.find(t => t.name === large)), 181 * 1024);
      assert.match(JSON.stringify(result.messages.at(-1)), /ORIGINAL_PROBE_RESULT/);
      assert.equal(h.root.get('toolRouter').controller.engine.snapshots()[0].oversize, true);
      assert.doesNotMatch(JSON.stringify(catalog), /不必重复的细节/);
    } else {
      assert.equal(cold.tools.length, 354);
      assert.equal(cold.tools.filter(t => t.name.startsWith('rea_probe_')).length, 125);
      assert.equal(bytes(cold.tools.find(t => t.name === large)), 181 * 1024);
    }
    return { toolCount: cold.tools.length, toolBytes: bytes(cold.tools),
      catalogTextBytes: Buffer.byteLength(catalog.content[0].text), names: catalog.source.entries.map(e => e.name) };
  } finally {
    await h.close();
  }
}

test('rc4 cold request with 354 tools, 125 REA-like definitions, one 181 KiB schema and 100 skills', async t => {
  const { names: before, ...baseline } = await measure(false);
  const { names: after, ...routed } = await measure(true);
  assert.deepEqual(after, before);
  assert.ok(routed.toolBytes <= 50000 && routed.toolBytes <= baseline.toolBytes * 0.30);
  assert.ok(routed.catalogTextBytes < baseline.catalogTextBytes);
  t.diagnostic(JSON.stringify({ baseline, routed }));
});
