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

test('native skill registry resolves agent-scope overlays over global candidates and passes delegated lookup context', async (t) => {
  const globalCalls = [];
  const overlayCalls = [];
  const harness = await createRuntimeHarness({
    router: true,
    respond: () => ({ text: 'done' }),
    configureRouter: async (_, root) => saveRouterSettings(root, { enabled: true, pinnedSkills: [] }),
  });
  t.after(() => harness.close());

  await harness.root.plugin(fixturePlugin('skill-router-global-registry-fixtures', ['skills'], ctx => {
    installFixtureProvider(ctx, {
      name: 'global-fixtures',
      skills: [
        makeFixtureSkill({
          name: 'shared-workflow',
          provider: 'global-fixtures',
          source: 'user-dsh',
          rank: 100,
          description: 'Global version of the duplicate skill.',
        }),
        makeFixtureSkill({
          name: 'unique-global-workflow',
          provider: 'global-fixtures',
          source: 'user-dsh',
          description: 'Only present in the global registry layer.',
        }),
      ],
      onList: call => globalCalls.push(call),
    });
  }));

  const parent = await harness.createAgent({ id: 'scope-parent', cwd: 'C:\\project' });
  const child = await harness.createAgent({
    id: 'scope-delegated-child',
    cwd: 'C:\\project\\child',
    parentAgent: parent,
  });
  await child.ctx.plugin(fixturePlugin('skill-router-agent-overlay-fixtures', ['skills'], ctx => {
    installFixtureProvider(ctx, {
      name: 'agent-overlay-fixtures',
      skills: [makeFixtureSkill({
        name: 'shared-workflow',
        provider: 'agent-overlay-fixtures',
        source: 'project',
        rank: 900,
        description: 'Scoped copy. Long sentence.',
        content: 'SCOPED OVERLAY BODY SENTINEL',
      })],
      onList: call => overlayCalls.push(call),
    });
  }));

  const registry = child.ctx.get('skills');
  const lookup = { cwd: child.session.header.cwd, scope: child };
  const snapshot = await registry.snapshot(lookup);
  const shared = snapshot.skills.find(skill => skill.name === 'shared-workflow');
  const loaded = await registry.get('shared-workflow', lookup);

  assert.equal(snapshot.complete, true);
  assert.equal(shared.provider, 'agent-overlay-fixtures', 'the native scoped layer must shadow a duplicate in the global layer regardless of rank');
  assert.equal(shared.source, 'project');
  assert.equal(loaded.content, 'SCOPED OVERLAY BODY SENTINEL', 'native get() should load the winning scoped duplicate');
  assert.equal(loaded.provider, 'agent-overlay-fixtures');
  assert.ok(snapshot.skills.some(skill => skill.name === 'unique-global-workflow'), 'global candidates remain visible under an agent overlay');
  assert.ok(globalCalls.some(call => call.cwd === child.session.header.cwd && call.scope === child), 'the global provider receives delegated child cwd and scope');
  assert.ok(overlayCalls.some(call => call.cwd === child.session.header.cwd && call.scope === child), 'the scoped provider receives the exact delegated child context');

  child.followup(userMessage('Show the child view.'));
  await child.whenIdle();
  const catalog = harness.adapter.requests.at(-1).messages.findLast(m => m.source?.kind === 'skill-catalog');
  assert.equal(catalog.source.entries.find(e => e.name === 'shared-workflow').description, 'Scoped copy.');
  assert.doesNotMatch(JSON.stringify(catalog), /Global version|Long sentence|SCOPED OVERLAY BODY/);
});
