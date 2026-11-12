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
    description: 'Another candidate used to create a cursor on the C project.',
  }),
];

function textOf(message) {
  return (message?.content ?? [])
    .filter(block => block.type === 'text')
    .map(block => block.text)
    .join('\n');
}

test('a resolved C→D working-directory change cannot reuse C metadata or cursors when D discovery fails', async (t) => {
  const cwdC = process.cwd();
  const cwdD = resolve(cwdC, 'fixture-cwd-d');
  const providerCalls = [];
  const registryFailures = [];
  let cursorFromC;
  const harness = await createRuntimeHarness({
    router: true,
    respond: (_request, call) => {
      if (call === 1) return { toolCall: { name: 'skill_search', args: { query: '', limit: 1 } } };
      if (call === 3) return { toolCall: { name: 'skill_search', args: { query: '', limit: 1, cursor: cursorFromC } } };
      return { text: `cwd projection request ${call} finished` };
    },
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
  agent.followup(userMessage('Search the available C-project skills and preserve the continuation cursor.'));
  await agent.whenIdle();
  const cSearch = JSON.parse(textOf(harness.adapter.requests[1].messages.findLast(message => message.role === 'tool')));
  cursorFromC = cSearch.nextCursor;
  assert.equal(cSearch.status, 'ok');
  assert.equal(typeof cursorFromC, 'string');
  assert.ok(providerCalls.some(call => call.cwd === cwdC && call.scope === agent), 'the first catalog should be scoped to C and this agent');

  const workingDirectory = harness.root.get('workingDirectory');
  assert.equal(await workingDirectory.set(agent, cwdD), cwdD, 'the real working-directory service should commit D before the next request');
  assert.equal(workingDirectory.get(agent.session), cwdD);

  agent.followup(userMessage('Use the prior cursor after the working directory changes.'));
  await agent.whenIdle();

  assert.ok(providerCalls.some(call => call.cwd === cwdD && call.scope === agent), 'native discovery must retry under D after ensure resolves');
  assert.ok(registryFailures.length >= 2, 'the actual scoped registry snapshot should fail after native D discovery returns incomplete');
  assert.equal(harness.adapter.requests.length, 3, 'the deterministic second turn should make one request before the stale cursor is rejected');
  const dSearchEvent = agent.session.snapshotEvents().findLast(event => event.type === 'tool/result');
  const dSearch = JSON.parse(textOf(dSearchEvent.data.message));
  assert.equal(dSearch.status, 'stale_cursor', 'a cursor derived from C must be rejected after discovery moves to D');
  assert.deepEqual(dSearch.results, [], 'the D provider failure must not leak C results through the old cursor');

  const rawSnapshot = await harness.root.get('skillRouter').invoke(
    'snapshot',
    JSON.stringify({ sessionId: agent.id }),
  );
  const snapshot = typeof rawSnapshot === 'string' ? JSON.parse(rawSnapshot) : rawSnapshot;
  assert.equal(snapshot.metrics.skillCount, 0, 'management metadata should describe only the failed D view');
  assert.equal(snapshot.metrics.metadataBytes, 2, 'empty current metadata serializes as [] rather than exposing C metadata');
  assert.equal(snapshot.status.active, false, 'selection must fail open while D discovery is incomplete');
  assert.ok(['incomplete', 'unavailable'].includes(snapshot.status.reason));
});
