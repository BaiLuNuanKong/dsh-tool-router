import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import test from 'node:test';
import {
  createRuntimeHarness,
  fixturePlugin,
  installFixtureProvider,
  makeFixtureSkill,
  saveRouterSettings,
  userMessage,
} from './skill-runtime-harness.mjs';

const cwdSkills = [
  makeFixtureSkill({
    name: 'cwd-pinned',
    provider: 'cwd-projection-fixtures',
    source: 'user-dsh',
    description: 'Pinned cwd diagnostic summary.',
  }),
  makeFixtureSkill({
    name: 'cwd-only-candidate',
    provider: 'cwd-projection-fixtures',
    source: 'project',
    description: 'A candidate discoverable only while the C project registry is available.',
  }),
  makeFixtureSkill({
    name: 'cwd-third-candidate',
    provider: 'cwd-projection-fixtures',
    source: 'project',
    description: 'Another C project skill.',
  }),
];

test('a resolved C→D working-directory change cannot reuse C metadata when D discovery fails', async (t) => {
  const cwdC = process.cwd();
  const cwdD = resolve(cwdC, 'fixture-cwd-d');
  const providerCalls = [];
  const registryFailures = [];
  const harness = await createRuntimeHarness({
    router: true,
    respond: () => ({ text: 'done' }),
    configureRouter: async (_service, root) => {
      await saveRouterSettings(root, { enabled: true, pinnedSkills: ['cwd-pinned'] });
    },
  });
  t.after(() => harness.close());

  await harness.root.plugin(fixturePlugin('skill-router-cwd-projection-fixtures', ['skills'], ctx => {
    installFixtureProvider(ctx, {
      name: 'cwd-projection-fixtures',
      skills: cwdSkills,
      onList(call) {
        providerCalls.push(call);
        if (call.cwd === cwdD) throw new Error('fixture registry unavailable in D');
      },
    });
  }));

  const agent = await harness.createAgent({ cwd: cwdC });
  const registry = agent.ctx.get('skills');
  const nativeSnapshot = registry.snapshot.bind(registry);
  registry.snapshot = async (options) => {
    if (options.cwd === cwdD) {
      registryFailures.push({ cwd: options.cwd, scope: options.scope });
      // Let the native catalog listener observe the provider's incomplete D
      // result; fail the router's following snapshot call and later UI reads.
      if (registryFailures.length > 1) throw new Error('fixture registry.snapshot failed in D');
    }
    return nativeSnapshot(options);
  };
  agent.followup(userMessage('List C-project skills.'));
  await agent.whenIdle();
  assert.ok(harness.adapter.requests[0].messages.some(m => m.source?.entries?.some(e => e.name === 'cwd-only-candidate')));
  assert.ok(providerCalls.some(call => call.cwd === cwdC && call.scope === agent), 'the first catalog should be scoped to C and this agent');

  const workingDirectory = harness.root.get('workingDirectory');
  assert.equal(await workingDirectory.set(agent, cwdD), cwdD, 'the real working-directory service should commit D before the next request');
  assert.equal(workingDirectory.get(agent.session), cwdD);

  agent.followup(userMessage('List D-project skills.'));
  await agent.whenIdle();

  assert.ok(providerCalls.some(call => call.cwd === cwdD && call.scope === agent), 'native discovery must retry under D after ensure resolves');
  assert.equal(harness.adapter.requests.length, 2);
  const newCatalogs = agent.session.snapshotEvents().filter(e => e.type === 'user/message' && e.data.source?.kind === 'skill-catalog').slice(1);
  assert.equal(newCatalogs.length, 1);
  assert.equal(newCatalogs[0].data.source.incomplete, true);
  assert.deepEqual(newCatalogs[0].data.source.entries, []);

  const rawSnapshot = await harness.root.get('skillRouter').invoke(
    'snapshot',
    JSON.stringify({ sessionId: agent.id }),
  );
  const snapshot = typeof rawSnapshot === 'string' ? JSON.parse(rawSnapshot) : rawSnapshot;
  assert.equal(snapshot.metrics.skillCount, 0, 'management metadata should describe only the failed D view');
  assert.equal(snapshot.metrics.metadataBytes, 2, 'empty current metadata serializes as [] rather than exposing C metadata');
  assert.equal(snapshot.status.active, false, 'selection must fail open while D discovery is incomplete');
  assert.equal(snapshot.status.reason, 'unknown');

  await workingDirectory.set(agent, cwdC);
  agent.followup(userMessage('Return to C.'));
  await agent.whenIdle();
  const restored = harness.adapter.requests.at(-1).messages.findLast(m => m.source?.kind === 'skill-catalog');
  assert.equal(restored.source.incomplete, undefined);
  assert.deepEqual(restored.source.entries.map(e => e.name), ['cwd-only-candidate', 'cwd-pinned', 'cwd-third-candidate']);
});
