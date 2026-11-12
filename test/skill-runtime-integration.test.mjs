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
    description: 'Translate interface copy between supported languages.',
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
  test(`full request path searches a hidden summary, loads through native skill, and stays deduplicated (${routerOrder})`, async (t) => {
    const requests = [];
    const harness = await createRuntimeHarness({
      router: true,
      routerOrder,
      respond: (_request, call) => {
        if (call === 1) return { toolCall: { name: 'skill_search', args: { query: 'Translate Chinese UI strings to English' } } };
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

    assert.equal(harness.adapter.requests.length, 3, 'search, native load, and final response should be separate model requests');
    const cold = harness.adapter.requests[0];
    const coldCatalog = catalogOf(cold);
    assert.ok(coldCatalog, 'the native catalog draft should reach the model request');
    assert.equal(coldCatalog.source.skillRouter, true, 'the router should replace the native draft only after seeing both tools');
    assert.deepEqual(coldCatalog.source.entries.map(entry => entry.name), ['pinned-handbook']);
    assert.equal(JSON.stringify(cold).includes('hidden-localization'), false, 'un-pinned skill names stay out of the cold request');
    assert.equal(JSON.stringify(cold).includes('NATIVE LOADED BODY SENTINEL'), false, 'skill bodies stay unloaded before the native skill call');
    assert.ok(JSON.stringify(cold).includes(task), 'the original task text must remain in the request');
    assert.deepEqual(new Set(cold.tools.map(tool => tool.name)), new Set([
      'skill', 'skill_search', 'tool_router_search', 'tool_router_load'
    ]));

    const searchRequest = harness.adapter.requests[1];
    const searchResult = searchRequest.messages.find(message => message.role === 'tool');
    assert.ok(searchResult, 'the real ToolRuntime should append a search result message');
    assert.match(textOf(searchResult), /hidden-localization/u, 'the hidden name should arrive through search results');
    assert.equal(textOf(searchResult).includes('NATIVE LOADED BODY SENTINEL'), false, 'search returns metadata, not skill instructions');

    const loadRequest = harness.adapter.requests[2];
    const nativeResult = loadRequest.messages.find(message => (
      message.role === 'tool' && textOf(message).includes('NATIVE LOADED BODY SENTINEL')
    ));
    assert.ok(nativeResult, 'the real native skill tool should append its result');
    assert.match(textOf(nativeResult), /<skill_content name="hidden-localization">/u);
    assert.match(textOf(nativeResult), /<skill_instructions>\nNATIVE LOADED BODY SENTINEL: preserve product terms and placeholders\./u);
    assert.match(textOf(nativeResult), /<\/skill_content>/u);
    assert.match(textOf(nativeResult), /NATIVE LOADED BODY SENTINEL/u, 'native skill must return the original body for an unadvertised name');
    assert.deepEqual(catalogEvents(agent).length, 1, 'the compact catalog should not be re-persisted on subsequent steps');
    assert.ok(requests.some(call => call.cwd === process.cwd() && call.scope === agent), 'registry discovery should use this agent and cwd');

    const disabled = await saveRouterSettings(harness.root, { enabled: false, pinnedSkills: ['pinned-handbook'] }, { expectedRevision: 1 });
    assert.equal(disabled.revision, 2);
    agent.followup(userMessage('Second turn sentinel after routing is disabled.'));
    await agent.whenIdle();
    const restoredCatalog = catalogOf(harness.adapter.requests[3]);
    assert.ok(restoredCatalog, 'the native plugin should publish a replacement catalog after disable');
    assert.notEqual(restoredCatalog.source.skillRouter, true, 'disabled routing should supersede its own catalog');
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
  const catalog = catalogOf(request);
  assert.equal(catalog.source.skillRouter, true, 'active routing should still compact the adjacent catalog draft');
  assert.match(textOf(catalog), /<skill_content name="[^"]+">/u);
  assert.match(textOf(catalog), /instructions for a matching skill are already present inline/i);
  assert.match(textOf(catalog), /without calling the `skill` tool again/i,
    'catalog guidance should prevent loading a skill whose inline content is already present');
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

test('native model-only skills remain searchable and load through the native skill tool', async (t) => {
  const harness = await createRuntimeHarness({
    router: true,
    respond: (_request, call) => {
      if (call === 1) return { toolCall: { name: 'skill_search', args: { query: 'model-only-workflow' } } };
      if (call === 2) return { toolCall: { name: 'skill', args: { name: 'model-only-workflow' } } };
      return { text: 'model-only fixture completion' };
    },
    configureRouter: async (_service, root) => {
      await saveRouterSettings(root, { enabled: true, pinnedSkills: [] });
    },
  });
  t.after(() => harness.close());
  await mountFixtures(harness);
  const agent = await harness.createAgent();
  agent.followup(userMessage('Find and load the model-only workflow.'));
  await agent.whenIdle();

  const firstRequest = harness.adapter.requests[0];
  assert.equal(JSON.stringify(firstRequest).includes('model-only-workflow'), false, 'model-only name should not bypass the search gate');
  const searchResult = harness.adapter.requests[1].messages.findLast(message => message.role === 'tool');
  assert.match(textOf(searchResult), /model-only-workflow/u, 'native model-invocable summaries should be searchable');
  const nativeLoadResult = harness.adapter.requests[2].messages.findLast(message => message.role === 'tool');
  assert.match(textOf(nativeLoadResult), /MODEL-ONLY BODY SENTINEL/u, 'native skill tool should load a model-only skill body');
});

test('PTC-mode policy fallback preserves the native catalog on an actual request', async (t) => {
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
  assert.notEqual(catalog.source.skillRouter, true, 'router must fail open outside native mode');
  assert.deepEqual(catalog.source.entries.map(entry => entry.name), ['hidden-localization', 'model-only-workflow', 'pinned-handbook']);
  assert.deepEqual(request.tools.map(tool => tool.name), ['run_code'], 'PTC mode exposes its public transport as the only direct tool');
  assert.ok(harness.root.tools.get('skill_search', agent), 'the routed search tool remains registered in the agent scope');
  const systemPrompt = request.messages.find(message => message.role === 'system');
  assert.match(textOf(systemPrompt), /skill_search/u, 'the PTC SDK exposes the registered search tool through its generated bindings');
});

for (const hiddenTool of ['skill_search', 'skill']) {
  test(`selector fails open when the settled native tool set omits ${hiddenTool}`, async (t) => {
    const harness = await createRuntimeHarness({
      router: true,
      respond: () => ({ text: 'native fallback observed' }),
      configureRouter: async (_service, root) => {
        await saveRouterSettings(root, { enabled: true, pinnedSkills: ['pinned-handbook'] });
      },
    });
    t.after(() => harness.close());
    await mountFixtures(harness);
    const agent = await harness.createAgent({ setup(agentCtx) {
      agentCtx.tools.restrict({ deny: [hiddenTool] });
    } });
    agent.followup(userMessage(`Verify fallback while ${hiddenTool} is hidden.`));
    await agent.whenIdle();

    const request = harness.adapter.requests[0];
    const catalog = catalogOf(request);
    if (hiddenTool === 'skill_search') {
      assert.ok(catalog, 'the native plugin should still own the fallback catalog');
      assert.notEqual(catalog.source.skillRouter, true, 'the selector must not claim the draft without both settled tools');
      assert.equal(request.tools.some(tool => tool.name === hiddenTool), false);
      assert.deepEqual(catalog.source.entries.map(entry => entry.name), ['hidden-localization', 'model-only-workflow', 'pinned-handbook']);
    } else {
      assert.equal(catalog, undefined, 'the selector must not publish its own catalog when native skill is absent');
      assert.equal(request.tools.some(tool => tool.name === hiddenTool), false);
    }
  });
}
