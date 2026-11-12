import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import test from 'node:test';
import { buildForkSeed } from '@deepseek-ai/dsh-session';
import {
  createRuntimeHarness,
  fixturePlugin,
  installFixtureProvider,
  makeFixtureSkill,
  saveRouterSettings,
  userMessage,
} from './skill-runtime-harness.mjs';

const lifecycleSkills = [
  makeFixtureSkill({
    name: 'lifecycle-pinned',
    provider: 'lifecycle-fixtures',
    source: 'user-dsh',
    description: 'A short pinned lifecycle handbook.',
    content: 'PINNED LIFECYCLE BODY',
  }),
  makeFixtureSkill({
    name: 'lifecycle-hidden',
    provider: 'lifecycle-fixtures',
    source: 'project',
    description: 'Find project localization instructions and preserve terminology.',
    content: 'NATIVE LIFECYCLE BODY SENTINEL',
  }),
  makeFixtureSkill({
    name: 'lifecycle-third',
    provider: 'lifecycle-fixtures',
    source: 'project',
    description: 'A second discoverable entry for page cursors.',
    content: 'THIRD LIFECYCLE BODY',
  }),
];

function textOf(message) {
  return (message?.content ?? [])
    .filter(block => block.type === 'text')
    .map(block => block.text)
    .join('\n');
}

async function mountLifecycleProvider(harness) {
  await harness.root.plugin(fixturePlugin('skill-router-lifecycle-fixtures', ['skills'], ctx => {
    installFixtureProvider(ctx, { name: 'lifecycle-fixtures', skills: lifecycleSkills });
  }));
}

async function enableRouter(root) {
  await saveRouterSettings(root, { enabled: true, pinnedSkills: ['lifecycle-pinned'] });
}

test('a separate Cordis context resumes a durable session and reconstructs the latest routed catalog', async (t) => {
  let original;
  let resumed;
  t.after(async () => {
    await resumed?.close();
    await original?.close();
  });

  original = await createRuntimeHarness({
    router: true,
    persistenceRoot: runtimeRoot => resolve(runtimeRoot, 'session-store'),
    respond: () => ({ text: 'persisted session fixture response' }),
    configureRouter: async (_service, root) => enableRouter(root),
  });
  await mountLifecycleProvider(original);
  const firstAgent = await original.createAgent({ cwd: process.cwd() });
  firstAgent.followup(userMessage('Persist this routed session before restart.'));
  await firstAgent.whenIdle();
  const persistedSessionId = firstAgent.id;
  const beforeRestart = firstAgent.session.snapshotEvents();
  const originalCatalogs = beforeRestart.filter(event => (
    event.type === 'user/message' && event.data.source?.kind === 'skill-catalog' && event.data.source.skillRouter === true
  ));
  assert.equal(originalCatalogs.length, 1, 'the first context should persist one compact authoritative catalog');
  await original.root.get('sessionPersistence').flush();

  const profileDir = original.profileDir;
  const persistenceRoot = resolve(original.runtimeRoot, 'session-store');
  await original.close({ preserveRuntimeRoot: true });

  resumed = await createRuntimeHarness({
    router: true,
    profileDir,
    persistenceRoot,
    respond: () => ({ text: 'resumed session fixture response' }),
  });
  await mountLifecycleProvider(resumed);
  const resumedAgent = await resumed.resumeAgent(persistedSessionId);
  assert.equal(resumedAgent.session.header.id, persistedSessionId);
  assert.deepEqual(
    resumedAgent.session.snapshotEvents().slice(0, beforeRestart.length),
    beforeRestart,
    'resume should reconstruct the durable prefix before new input (the runtime may append recovery markers)',
  );

  resumedAgent.followup(userMessage('Continue after the app context was recreated.'));
  await resumedAgent.whenIdle();

  const firstResumedRequest = resumed.adapter.requests[0];
  assert.ok(firstResumedRequest, 'the resumed agent should reach the deterministic adapter');
  const visibleCatalog = firstResumedRequest.messages.findLast(message => message.source?.kind === 'skill-catalog');
  assert.equal(visibleCatalog?.source?.skillRouter, true, 'the compact catalog remains authoritative after loading from JSONL');
  assert.deepEqual(visibleCatalog.source.entries.map(entry => entry.name), ['lifecycle-pinned']);
  assert.equal(JSON.stringify(firstResumedRequest).includes('lifecycle-hidden'), false, 'unadvertised skill names stay out of the resumed cold request');
  const afterResumeCatalogs = resumedAgent.session.snapshotEvents().filter(event => (
    event.type === 'user/message' && event.data.source?.kind === 'skill-catalog' && event.data.source.skillRouter === true
  ));
  assert.equal(afterResumeCatalogs.length, 1, 'replay must not append a duplicate compact catalog');
});

test('real Session surface replacement and fork replay rebuild the catalog and do not inherit another agent cursor', async (t) => {
  let mode = 'parent';
  let parentCursor;
  const harness = await createRuntimeHarness({
    router: true,
    respond: (_request, call) => {
      if (mode === 'parent' && call === 1) return { toolCall: { name: 'skill_search', args: { query: '', limit: 1 } } };
      if (mode === 'fork' && call === 3) return { toolCall: { name: 'skill_search', args: { query: '', limit: 1, cursor: parentCursor } } };
      return { text: `deterministic ${mode} response` };
    },
    configureRouter: async (_service, root) => enableRouter(root),
  });
  t.after(() => harness.close());
  await mountLifecycleProvider(harness);

  const parent = await harness.createAgent({ cwd: process.cwd() });
  parent.followup(userMessage('Start a searchable parent session.'));
  await parent.whenIdle();
  const parentSearch = JSON.parse(textOf(harness.adapter.requests[1].messages.find(message => message.role === 'tool')));
  parentCursor = parentSearch.nextCursor;
  assert.equal(parentSearch.status, 'ok');
  assert.equal(typeof parentCursor, 'string', 'multiple native entries should create a page cursor');

  const eventsBeforeCompaction = parent.session.snapshotEvents();
  const routedCatalog = eventsBeforeCompaction.find(event => (
    event.type === 'user/message' && event.data.source?.kind === 'skill-catalog' && event.data.source.skillRouter === true
  ));
  assert.ok(routedCatalog, 'parent history should contain a persisted routed catalog');

  // Use the installed Session surface replacement contract that compaction uses:
  // the replacement cites and shadows the exact previous surface node.
  parent.session.append('user/message', userMessage('Compacted context summary: continue localizing project copy.'), {
    surfaceOp: { op: 'replace', startSeq: routedCatalog.seq, endSeq: routedCatalog.seq },
    sourceEventSeqs: [routedCatalog.seq],
  });
  assert.equal(parent.session.surface.nodes.includes(routedCatalog.seq), false, 'replacement should hide the old catalog from model-visible history');

  mode = 'fork';
  const parentEvents = parent.session.snapshotEvents();
  const forkSeed = buildForkSeed(parentEvents, parentEvents.length - 1);
  const child = await harness.createAgent({
    id: 'skill-router-runtime-fork-child',
    cwd: process.cwd(),
    seed: forkSeed,
    inheritedEventCount: parentEvents.length,
    sessionMeta: { isSeeded: true, parentSession: parent.id },
  });
  assert.equal(child.session.header.isSeeded, true);
  assert.equal(child.session.header.parentSession, parent.id);
  child.followup(userMessage('Continue from the forked compacted session.'));
  await child.whenIdle();

  const forkRequest = harness.adapter.requests[2];
  const rebuiltCatalog = forkRequest.messages.findLast(message => message.source?.kind === 'skill-catalog');
  assert.equal(rebuiltCatalog?.source?.skillRouter, true, 'a replacement-hidden catalog should be rebuilt on the forked request surface');
  assert.deepEqual(rebuiltCatalog.source.entries.map(entry => entry.name), ['lifecycle-pinned']);
  const childVisibleCatalogs = child.session.surface.nodes
    .map(seq => child.session.snapshotEvents().find(event => event.seq === seq))
    .filter(event => event?.type === 'user/message' && event.data.source?.kind === 'skill-catalog');
  assert.equal(childVisibleCatalogs.length, 1, 'fork model-visible history should contain only its rebuilt catalog');

  const forkSearch = JSON.parse(textOf(harness.adapter.requests[3].messages.findLast(message => message.role === 'tool')));
  assert.equal(forkSearch.status, 'invalid_cursor', 'a cursor created by the parent agent must not be usable in its fork');
  assert.deepEqual(forkSearch.results, [], 'foreign cursor lookup must not expose a parent page');
});
