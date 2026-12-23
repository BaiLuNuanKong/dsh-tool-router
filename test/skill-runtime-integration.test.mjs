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
import { selectPtcToolExecutor } from './runtime-host.mjs';

function textOf(message) {
  return (message?.content ?? [])
    .filter(block => block.type === 'text')
    .map(block => block.text)
    .join('\n');
}

function catalogOf(request) {
  return request.messages.findLast(message => message.source?.kind === 'skill-catalog');
}

function catalogEvents(agent) {
  return agent.session.snapshotEvents().filter(event => (
    event.type === 'user/message' && event.data.source?.kind === 'skill-catalog'
  ));
}

const fixtureSkills = [
  makeFixtureSkill({
    name: 'pinned-handbook',
    provider: 'runtime-fixtures',
    description: 'A short pinned handbook summary.',
    content: 'PINNED BODY SENTINEL',
    userInvocable: false,
  }),
  makeFixtureSkill({
    name: 'hidden-localization',
    provider: 'runtime-fixtures',
    description: 'Translate interface copy between supported languages. Keep this second sentence private.',
    whenToUse: 'Translate Chinese UI strings to English and keep product terminology consistent.',
    content: 'NATIVE LOADED BODY SENTINEL: preserve product terms and placeholders.',
  }),
  makeFixtureSkill({
    name: 'model-only-workflow',
    provider: 'runtime-fixtures',
    description: 'A model-only workflow found by the native summary search.',
    content: 'MODEL-ONLY BODY SENTINEL.',
    modelInvocable: true,
    userInvocable: false,
  }),
  makeFixtureSkill({
    name: 'user-only-shortcut',
    provider: 'runtime-fixtures',
    description: 'A user-invocable shortcut that models must not discover.',
    modelInvocable: false,
    userInvocable: true,
  }),
  makeFixtureSkill({
    name: 'blocked-private',
    provider: 'runtime-fixtures',
    description: 'A skill blocked from both invocation surfaces.',
    modelInvocable: false,
    userInvocable: false,
  }),
];

async function mountFixtures(harness, onList) {
  await harness.root.plugin(fixturePlugin('skill-router-runtime-fixtures', ['skills'], ctx => {
    installFixtureProvider(ctx, { name: 'runtime-fixtures', skills: fixtureSkills, onList });
  }));
}

for (const routerOrder of ['native-first', 'router-first']) {
  test(`full request path lists compact summaries, loads through native skill, and stays deduplicated (${routerOrder})`, async (t) => {
    const requests = [];
    const harness = await createRuntimeHarness({
      router: true,
      routerOrder,
      respond: (_request, call) => {
        if (call === 1) return { toolCall: { name: 'skill', args: { name: 'model-only-workflow' } } };
        if (call === 2) return { toolCall: { name: 'skill', args: { name: 'hidden-localization' } } };
        return { text: 'deterministic completion' };
      },
      configureRouter: async (_service, root) => {
        await saveRouterSettings(root, { enabled: true, pinnedSkills: ['pinned-handbook'] });
      },
    });
    t.after(() => harness.close());
    await mountFixtures(harness, call => requests.push(call));
    const agent = await harness.createAgent({ cwd: process.cwd() });
    const task = 'Please localize this interface while retaining its product terminology. Original task sentinel.';
    agent.followup(userMessage(task));
    await agent.whenIdle();

    assert.equal(harness.adapter.requests.length, 3, 'two native loads, and final response should be separate model requests');
    const cold = harness.adapter.requests[0];
    const coldCatalog = catalogOf(cold);
    assert.ok(coldCatalog, 'the native catalog draft should reach the model request');
    assert.deepEqual(coldCatalog.source.entries.map(entry => entry.name),
      ['hidden-localization', 'model-only-workflow', 'pinned-handbook']);
    assert.equal(coldCatalog.source.entries[0].description, 'Translate interface copy between supported languages.');
    assert.doesNotMatch(textOf(coldCatalog), /second sentence|skill_search/);
    assert.match(textOf(coldCatalog), /Translate interface copy/);
    assert.ok(!cold.tools.some(tool => tool.name === 'skill_search'));
    assert.equal(JSON.stringify(cold).includes('NATIVE LOADED BODY SENTINEL'), false, 'skill bodies stay unloaded before the native skill call');
    assert.ok(JSON.stringify(cold).includes(task), 'the original task text must remain in the request');
    assert.ok(cold.tools.some(tool => tool.name === 'skill'));
    assert.match(textOf(harness.adapter.requests[1].messages.findLast(m => m.role === 'tool')), /MODEL-ONLY BODY SENTINEL/);

    const loadRequest = harness.adapter.requests[2];
    const nativeResult = loadRequest.messages.find(message => (
      message.role === 'tool' && textOf(message).includes('NATIVE LOADED BODY SENTINEL')
    ));
    assert.ok(nativeResult, 'the real native skill tool should append its result');
    assert.match(textOf(nativeResult), /<skill_content name="hidden-localization">/u);
    assert.match(textOf(nativeResult), /<skill_instructions>\nNATIVE LOADED BODY SENTINEL: preserve product terms and placeholders\./u);
    assert.match(textOf(nativeResult), /<\/skill_content>/u);
    assert.match(textOf(nativeResult), /NATIVE LOADED BODY SENTINEL/u, 'native skill must return the original body for an advertised name');
    assert.deepEqual(catalogEvents(agent).length, 1, 'the compact catalog should not be re-persisted on subsequent steps');
    assert.ok(requests.some(call => call.cwd === process.cwd() && call.scope === agent), 'registry discovery should use this agent and cwd');

    const disabled = await saveRouterSettings(harness.root, { enabled: false, pinnedSkills: ['pinned-handbook'] }, { expectedRevision: 1 });
    assert.equal(disabled.revision, 2);
    agent.followup(userMessage('Second turn sentinel after routing is disabled.'));
    await agent.whenIdle();
    const restoredCatalog = catalogOf(harness.adapter.requests[3]);
    assert.ok(restoredCatalog, 'the native plugin should publish a replacement catalog after disable');
    assert.match(textOf(restoredCatalog), /second sentence/);
    assert.deepEqual(
      restoredCatalog.source.entries.map(entry => entry.name),
      ['hidden-localization', 'model-only-workflow', 'pinned-handbook'],
      'native model invocation policy should restore all model-invocable skills',
    );
    assert.equal(catalogEvents(agent).length, 2, 'disable should append one authoritative replacement, not duplicate history each step');
  });
}

test('explicit /name invocation and its native instructions survive active catalog filtering', async (t) => {
  const harness = await createRuntimeHarness({
    router: true,
    respond: () => ({ text: 'explicit invocation accepted' }),
    configureRouter: async (_service, root) => {
      await saveRouterSettings(root, { enabled: true, pinnedSkills: [] });
    },
  });
  t.after(() => harness.close());
  await harness.root.plugin(fixturePlugin('skill-router-explicit-fixtures', ['skills'], ctx => {
    installFixtureProvider(ctx, {
      name: 'explicit-fixtures',
      skills: [makeFixtureSkill({
        name: 'explicit-handbook',
        provider: 'explicit-fixtures',
        content: 'EXPLICIT BODY SENTINEL: follow the user selected workflow.',
        modelInvocable: false,
        userInvocable: true,
      })],
    });
  }));
  const agent = await harness.createAgent();
  const task = '/explicit-handbook Keep the user wording unchanged. Explicit slash sentinel.';
  agent.followup(userMessage(task));
  await agent.whenIdle();

  const request = harness.adapter.requests[0];
  const inlineSkillContent = request.messages.filter(message => (
    message.source?.kind === 'skill-invocation' && message.source.name === 'explicit-handbook'
  ));
  assert.equal(inlineSkillContent.length, 1, 'native slash handling should inject exactly one named instruction message');
  assert.equal(inlineSkillContent[0].source.form, 'instructions');
  assert.match(textOf(inlineSkillContent[0]), /^<skill_content name="explicit-handbook">/u);
  assert.match(textOf(inlineSkillContent[0]), /<skill_instructions>\nEXPLICIT BODY SENTINEL: follow the user selected workflow\./u);
  assert.match(textOf(inlineSkillContent[0]), /<\/skill_content>$/u);
  assert.ok(request.messages.some(message => message.source?.kind === 'user' && textOf(message) === task), 'the user-authored slash input must be preserved');
  assert.ok(!catalogOf(request)?.source.entries.some(entry => entry.name === 'explicit-handbook'));
  assert.equal(request.messages.some(message => (
    message.role === 'tool' && textOf(message).includes('EXPLICIT BODY SENTINEL')
  )), false, 'the explicit invocation body must not be loaded a second time through a tool call');
});

test('native-only runtime keeps the unfiltered native model-invocable catalog and exposes no search tool', async (t) => {
  const harness = await createRuntimeHarness({ respond: () => ({ text: 'native-only fixture response' }) });
  t.after(() => harness.close());
  await mountFixtures(harness);
  const agent = await harness.createAgent();
  agent.followup(userMessage('Check the native-only catalog.'));
  await agent.whenIdle();

  const request = harness.adapter.requests[0];
  const catalog = catalogOf(request);
  assert.ok(catalog);
  assert.equal(catalog.source.skillRouter, undefined);
  assert.deepEqual(catalog.source.entries.map(entry => entry.name), ['hidden-localization', 'model-only-workflow', 'pinned-handbook']);
  assert.ok(!catalog.source.entries.some(entry => ['user-only-shortcut', 'blocked-private'].includes(entry.name)));
  assert.deepEqual(request.tools.map(tool => tool.name), ['skill']);
});

test('PTC mode allows skill compaction on an actual request', async (t) => {
  const harness = await createRuntimeHarness({
    router: true,
    respond: () => ({ text: 'PTC fallback fixture response' }),
    configureRouter: async (_service, root) => {
      await saveRouterSettings(root, { enabled: true, pinnedSkills: ['pinned-handbook'] });
    },
  });
  t.after(() => harness.close());
  await mountFixtures(harness);
  const agent = await harness.createAgent({
    setup(agentCtx) { return selectPtcToolExecutor(agentCtx); },
  });
  agent.followup(userMessage('Check that PTC mode does not activate selector mode.'));
  await agent.whenIdle();

  const request = harness.adapter.requests[0];
  const catalog = catalogOf(request);
  assert.ok(catalog, 'native skill catalog should remain available in PTC mode');
  assert.doesNotMatch(textOf(catalog), /second sentence/);
  assert.deepEqual(catalog.source.entries.map(entry => entry.name), ['hidden-localization', 'model-only-workflow', 'pinned-handbook']);
  assert.deepEqual(request.tools.map(tool => tool.name), ['run_code'], 'PTC mode exposes its public transport as the only direct tool');
  assert.equal(harness.root.tools.get('skill_search', agent), undefined);
  assert.doesNotMatch(textOf(request.messages.find(m => m.role === 'system')), /skill_search/);
});

test('rc.4 retains native catalog ownership when its skill tool is restricted', async (t) => {
  const harness = await createRuntimeHarness({ router: true, respond: () => ({ text: 'done' }),
    configureRouter: async (_, root) => saveRouterSettings(root, { enabled: true, pinnedSkills: [] }),
  });
  t.after(() => harness.close());
  await mountFixtures(harness);
  const agent = await harness.createAgent({ setup(ctx) { ctx.tools.restrict({ deny: ['skill'] }); } });
  agent.followup(userMessage('Check denied skill.'));
  await agent.whenIdle();
  // rc.4 publishes its catalog even in scopes which restrict the skill tool.
  assert.deepEqual(catalogOf(harness.adapter.requests[0]).source.entries.map(entry => entry.name),
    ['hidden-localization', 'model-only-workflow', 'pinned-handbook']);
  assert.match(textOf(catalogOf(harness.adapter.requests[0])), /second sentence/);
  assert.ok(!(harness.adapter.requests[0].tools ?? []).some(tool => tool.name === 'skill'));
});

test('revoking a visible pinned skill publishes an empty replacement and never backfills it', async t => {
  let revoke;
  const harness = await createRuntimeHarness({
    router: true, respond: () => ({ text: 'done' }),
    configureRouter: async (_, root) => saveRouterSettings(root, { enabled: true, pinnedSkills: ['pinned-handbook'] }),
  });
  t.after(() => harness.close());
  await harness.root.plugin(fixturePlugin('revocable-provider', ['skills'], ctx => {
    revoke = installFixtureProvider(ctx, { name: 'runtime-fixtures', skills: [fixtureSkills[0]] });
  }));
  const agent = await harness.createAgent();
  for (let step = 0; step < 3; step++) {
    if (step === 1) await revoke();
    agent.followup(userMessage('Check current skills.'));
    await agent.whenIdle();
  }
  const events = catalogEvents(agent);
  assert.equal(events.length, 2);
  assert.equal(events[0].data.source.entries[0].name, 'pinned-handbook');
  assert.equal(events[1].data.source.update, true);
  assert.deepEqual(events[1].data.source.entries, []);
});

test('same-session setting changes preserve history, then wait for a native draft to compact again', async t => {
  const h = await createRuntimeHarness({ router: true });
  t.after(() => h.close());
  await mountFixtures(h);
  const agent = await h.createAgent();
  const step = async () => {
    agent.followup(userMessage('Inspect the current directory.'));
    await agent.whenIdle();
    return catalogOf(h.adapter.requests.at(-1));
  };
  const first = await step();
  assert.ok(first.source.skillRouterScope);
  await saveRouterSettings(h.root, { enabled: false, pinnedSkills: [] }, { sessionId: agent.id });
  const full = await step();
  assert.match(textOf(full), /second sentence/);
  assert.doesNotMatch(textOf(catalogEvents(agent)[0].data), /second sentence/);
  const snapshot = await saveRouterSettings(h.root, { enabled: true, pinnedSkills: [] },
    { expectedRevision: 1, sessionId: agent.id });
  assert.equal(snapshot.status.pendingRefresh, true);
  assert.equal((await step()).id, full.id);
  assert.equal(catalogEvents(agent).length, 2);
});
