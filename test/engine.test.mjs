import test from 'node:test';
import assert from 'node:assert/strict';
import { defaultSettings } from '../src/config.mjs';
import { LOAD_TOOL, RouterEngine, SEARCH_TOOL } from '../src/engine.mjs';

const schemaBytes = tool => Buffer.byteLength(JSON.stringify({
  name: tool.name,
  description: tool.description ?? '',
  parameters: tool.parameters ?? {},
}), 'utf8');

function tool(name, { source = 'custom', description = `Tool ${name}`, fieldDescription = '' } = {}) {
  return {
    name,
    description,
    source,
    parameters: {
      type: 'object',
      properties: { value: { type: 'string', description: fieldDescription } },
    },
  };
}

function harness({ settings = defaultSettings(), rerank, modeFor = () => 'native', conflictsFor = () => [] } = {}) {
  const catalogs = new Map();
  const engine = new RouterEngine({
    getSettings: () => settings,
    getCatalog: agent => catalogs.get(agent.id) ?? [],
    getPreset: () => 'default',
    getMode: modeFor,
    getConflicts: conflictsFor,
    rerank,
  });
  return { engine, catalogs, settings };
}

function start(engine, agent, tools) {
  engine.beginStep(agent);
  return engine.assemble(agent, tools);
}

function withRouterTools(tools) {
  return [...tools, tool(SEARCH_TOOL), tool(LOAD_TOOL)];
}

test('native defaults keep core tools and routers visible; search filters without loading', async () => {
  const settings = defaultSettings();
  settings.presets.default = {
    tools: {
      find_invoice: {
        mode: 'deferred', group: 'files',
        aliases: ['invoice lookup', ...Array.from({ length: 19 }, (_, index) => `alias-${index}-${'x'.repeat(100)}`)],
      },
      blocked: { mode: 'disabled', aliases: [] },
      quick_note: { mode: 'eager', group: 'files', aliases: [] },
    },
    groups: [{ id: 'files', name: 'F'.repeat(120), description: 'File operations' }],
  };
  const { engine, catalogs } = harness({ settings });
  const agent = { id: 'alpha' };
  const catalog = withRouterTools([
    tool('read'), tool('read_file'), tool('ask_user_question'),
    tool('find_invoice', { description: 'D'.repeat(500) }),
    tool('blocked'), tool('quick_note'), tool('ordinary_lookup'),
  ]);
  catalogs.set(agent.id, catalog);
  const visible = start(engine, agent, catalog);
  assert.deepEqual(visible.map(item => item.name), [
    'read', 'read_file', 'ask_user_question', 'quick_note', SEARCH_TOOL, LOAD_TOOL,
  ]);

  assert.match(engine.guard(agent, 'blocked'), /disabled/u);
  assert.match(engine.guard(agent, 'ordinary_lookup'), /deferred/u);
  const found = await engine.search(agent, { query: 'invoice lookup', group: 'files', source: 'custom' });
  assert.equal(found.results[0].name, 'find_invoice');
  assert.equal(found.fallback, false);
  assert.equal([...found.results[0].description].length, 240);
  assert.equal(found.results[0].aliases.length, 8);
  assert(found.results[0].aliases.every(alias => [...alias].length <= 80));
  assert.equal([...found.results[0].groupName].length, 80);
  assert.deepEqual(engine.snapshots()[0].loaded, []);

  const loaded = engine.load(agent, { name: 'find_invoice' });
  assert.equal(loaded.status, 'loaded');
  assert.equal('parameters' in loaded, false);
  assert.equal(engine.guard(agent, 'find_invoice'), undefined);
  const nextAssembly = engine.assemble(agent, catalog);
  assert(nextAssembly.some(item => item.name === 'find_invoice'));
});

test('cold assembly handles a 354-schema, 125-REA, 181-KiB catalog and returns compact pages', async () => {
  const coreNames = ['read', 'write', 'edit', 'bash', 'pwsh', 'glob', 'grep', 'skill', SEARCH_TOOL, LOAD_TOOL];
  const reaNames = Array.from({ length: 125 }, (_, index) => `rea_tool_${String(index).padStart(3, '0')}`);
  reaNames[73] = 'capture_process_scenario';
  const otherNames = Array.from({ length: 219 }, (_, index) => `other_tool_${String(index).padStart(3, '0')}`);
  const catalog = [
    ...reaNames.map(name => tool(name, { source: 'rea' })),
    ...coreNames.map(name => tool(name, { source: 'core' })),
    ...otherNames.map(name => tool(name, { source: 'filesystem' })),
  ];
  const targetBytes = 181 * 1024;
  const fixedBytes = catalog.reduce((sum, item) => sum + schemaBytes(item), 0);
  const extra = targetBytes - fixedBytes;
  assert(extra > 0);
  const quotient = Math.floor(extra / catalog.length);
  const remainder = extra % catalog.length;
  for (let index = 0; index < catalog.length; index++) {
    catalog[index].parameters.properties.value.description = 'x'.repeat(quotient + (index < remainder ? 1 : 0));
  }

  const { engine, catalogs } = harness();
  const agent = { id: 'large' };
  catalogs.set(agent.id, catalog);
  start(engine, agent, catalog);
  const snapshot = engine.snapshots()[0];
  assert.equal(snapshot.baselineBytes, targetBytes);
  assert.equal(catalog.length, 354);
  assert.equal(catalog.filter(item => item.source === 'rea').length, 125);
  assert.equal(snapshot.managedBytes, 0);
  assert((snapshot.baselineBytes - snapshot.visibleBytes) / snapshot.baselineBytes >= 0.7);

  const firstPage = await engine.search(agent, { source: 'rea', limit: 40 });
  assert.equal(firstPage.total, 125);
  assert.equal(firstPage.results.length, 40);
  assert.equal(firstPage.results.some(item => 'parameters' in item), false);
  assert.equal(firstPage.cursor, '40');
  const secondPage = await engine.search(agent, { source: 'rea', limit: 40, cursor: firstPage.cursor });
  assert.equal(secondPage.results.length, 40);
  assert.notDeepEqual(firstPage.results.map(item => item.name), secondPage.results.map(item => item.name));
  assert.deepEqual((await engine.search(agent, { query: 'capture_process_scenario' })).results[0].name, 'capture_process_scenario');
  const noMatch = await engine.search(agent, { query: 'zzzznotfound', source: 'rea' });
  assert.equal(noMatch.fallback, true);
  assert.equal(noMatch.total, 125);
});

test('search and load intersect the settled assembly with the live catalog and use replacement schemas', async () => {
  const { engine, catalogs } = harness();
  const agent = { id: 'scope' };
  const a = tool('a_tool');
  const oldB = tool('b_tool', { fieldDescription: 'old schema' });
  const c = tool('c_tool');
  catalogs.set(agent.id, withRouterTools([a, oldB, c]));
  start(engine, agent, [a, oldB, tool(SEARCH_TOOL), tool(LOAD_TOOL)]);
  assert.equal(engine.load(agent, { name: 'a_tool' }).status, 'loaded');
  assert.equal(engine.load(agent, { name: 'b_tool' }).status, 'loaded');

  const freshB = tool('b_tool', { fieldDescription: 'replacement schema with more bytes' });
  catalogs.set(agent.id, withRouterTools([freshB, c]));
  const beforeReassemble = await engine.search(agent, {});
  assert.deepEqual(beforeReassemble.results.map(item => item.name), ['b_tool']);
  assert.equal(engine.load(agent, { name: 'a_tool' }).status, 'not_found');
  assert.deepEqual(engine.snapshots()[0].loaded, ['b_tool']);

  const assembled = engine.assemble(agent, [a, oldB, tool(SEARCH_TOOL), tool(LOAD_TOOL)]);
  assert.deepEqual(assembled.map(item => item.name), ['b_tool', SEARCH_TOOL, LOAD_TOOL]);
  assert.equal(assembled[0], oldB);
  assert.equal(engine.snapshots()[0].managedBytes, schemaBytes(freshB));
  assert.equal(engine.snapshots()[0].baselineBytes, schemaBytes(a) + schemaBytes(oldB) + schemaBytes(tool(SEARCH_TOOL)) + schemaBytes(tool(LOAD_TOOL)));
  assert.equal(engine.snapshots()[0].visibleBytes, schemaBytes(oldB) + schemaBytes(tool(SEARCH_TOOL)) + schemaBytes(tool(LOAD_TOOL)));
});

test('assembly preserves schemas from earlier listeners and measures the actual emitted schema bytes', () => {
  const { engine, catalogs } = harness();
  const agent = { id: 'sanitized' };
  const registered = tool('sanitized_tool', { fieldDescription: 'x'.repeat(500) });
  const sanitized = { ...registered, parameters: { type: 'object', properties: {} } };
  const searchSchema = tool(SEARCH_TOOL);
  const loadSchema = tool(LOAD_TOOL);
  catalogs.set(agent.id, withRouterTools([registered]));
  engine.beginStep(agent);

  const incoming = [sanitized, searchSchema, loadSchema];
  const cold = engine.assemble(agent, incoming);
  assert.deepEqual(cold.map(item => item.name), [SEARCH_TOOL, LOAD_TOOL]);
  assert.equal(engine.snapshots()[0].baselineBytes, schemaBytes(sanitized) + schemaBytes(searchSchema) + schemaBytes(loadSchema));
  assert.equal(engine.snapshots()[0].visibleBytes, schemaBytes(searchSchema) + schemaBytes(loadSchema));
  assert.equal(engine.load(agent, { name: 'sanitized_tool' }).status, 'loaded');

  const warm = engine.assemble(agent, incoming);
  assert.equal(warm[0], sanitized);
  assert.equal(warm[0].parameters, sanitized.parameters);
  assert.equal(engine.snapshots()[0].visibleBytes, schemaBytes(sanitized) + schemaBytes(searchSchema) + schemaBytes(loadSchema));
});

test('settings changes apply at beginStep and router guidance survives complete sections', () => {
  const settings = defaultSettings();
  settings.presets.default = { tools: { deferred_tool: { mode: 'deferred', aliases: [] } }, groups: [] };
  const { engine, catalogs } = harness({ settings });
  const agent = { id: 'step-boundary' };
  const catalog = withRouterTools([tool('deferred_tool')]);
  catalogs.set(agent.id, catalog);
  engine.beginStep(agent);
  const original = {
    sections: [{ name: 'user-locked', complete: true, text: 'Keep this complete section.' }],
    contexts: [{ name: 'existing-context', text: 'Keep this context.' }],
    tools: catalog,
  };
  const assembled = engine.assemble(agent, original);
  assert.equal(original.contexts.length, 1);
  assert.equal(assembled.sections, original.sections);
  assert(assembled.tools.some(item => item.name === SEARCH_TOOL));
  assert.equal(assembled.tools.some(item => item.name === 'deferred_tool'), false);
  assert(assembled.contexts.some(context => context.name === 'dsh-tool-router' && /tool_router_search/u.test(context.text)));

  assert.equal(engine.load(agent, { name: 'deferred_tool' }).status, 'loaded');
  settings.presets.default.tools.deferred_tool.mode = 'disabled';
  assert.equal(engine.guard(agent, 'deferred_tool'), undefined);
  engine.beginStep(agent);
  assert.match(engine.guard(agent, 'deferred_tool'), /disabled/u);
  assert.equal(engine.snapshots()[0].loaded.includes('deferred_tool'), false);
});

test('assembly starts the first step and the pre-step boundary only advances the next assembly', () => {
  const settings = defaultSettings();
  settings.presets.default = { tools: { deferred_tool: { mode: 'deferred', aliases: [] } }, groups: [] };
  const { engine, catalogs } = harness({ settings });
  const agent = { id: 'step-boundary-waterfall' };
  const catalog = withRouterTools([tool('deferred_tool')]);
  catalogs.set(agent.id, catalog);

  const cold = engine.assemble(agent, catalog);
  assert.equal(cold.some(item => item.name === 'deferred_tool'), false);
  assert.equal(engine.load(agent, { name: 'deferred_tool' }).status, 'loaded');

  const sameStep = engine.assemble(agent, catalog);
  assert(sameStep.some(item => item.name === 'deferred_tool'));
  engine.markNextStep(agent);
  const nextStep = engine.assemble(agent, catalog);
  assert(nextStep.some(item => item.name === 'deferred_tool'));
});

test('agent caches and settled search scopes stay isolated', async () => {
  const { engine, catalogs } = harness();
  const first = { id: 'first' };
  const second = { id: 'second' };
  const shared = tool('shared_tool');
  const onlyFirst = tool('first_tool');
  const onlySecond = tool('second_tool');
  catalogs.set(first.id, withRouterTools([shared, onlyFirst]));
  catalogs.set(second.id, withRouterTools([shared, onlySecond]));
  start(engine, first, catalogs.get(first.id));
  start(engine, second, catalogs.get(second.id));

  assert.equal(engine.load(first, { name: 'first_tool' }).status, 'loaded');
  const firstSearch = await engine.search(first, {});
  const secondSearch = await engine.search(second, {});
  assert(firstSearch.results.some(item => item.name === 'first_tool'));
  assert.equal(secondSearch.results.some(item => item.name === 'first_tool'), false);
  assert.deepEqual(engine.snapshots().find(snapshot => snapshot.id === 'second').loaded, []);
  assert.deepEqual(engine.snapshots().find(snapshot => snapshot.id === 'first').loaded, ['first_tool']);
  engine.disposeAgent(first);
  assert.equal(engine.snapshots().some(snapshot => snapshot.id === 'first'), false);
});

test('LRU admission, next-step pins, in-flight pins, and oversized admission obey the byte budget', () => {
  const a = tool('a_tool', { fieldDescription: 'x'.repeat(180) });
  const b = tool('b_tool', { fieldDescription: 'x'.repeat(180) });
  const c = tool('c_tool', { fieldDescription: 'x'.repeat(180) });
  const d = tool('d_tool', { fieldDescription: 'x'.repeat(180) });
  const big = tool('big_tool', { fieldDescription: 'x'.repeat(5000) });
  const oneBytes = schemaBytes(a);
  const settings = defaultSettings();
  settings.budgetBytes = oneBytes * 2 + 1;
  const { engine, catalogs } = harness({ settings });
  const agent = { id: 'budget' };
  const catalog = withRouterTools([a, b, c, d, big]);
  catalogs.set(agent.id, catalog);
  start(engine, agent, catalog);

  assert.equal(engine.load(agent, { name: 'a_tool' }).status, 'loaded');
  assert.equal(engine.load(agent, { name: 'b_tool' }).status, 'loaded');
  assert.equal(engine.load(agent, { name: 'a_tool' }).status, 'already_loaded');
  assert.equal(engine.load(agent, { name: 'c_tool' }).status, 'budget_blocked');
  engine.beginStep(agent);
  assert.equal(engine.load(agent, { name: 'c_tool' }).status, 'budget_blocked');
  engine.beginStep(agent);
  const admitted = engine.load(agent, { name: 'c_tool' });
  assert.equal(admitted.status, 'loaded');
  assert.deepEqual(admitted.evicted, ['b_tool']);

  engine.executionStart(agent, 'a_tool');
  engine.beginStep(agent);
  engine.beginStep(agent);
  const dAdmitted = engine.load(agent, { name: 'd_tool' });
  assert.equal(dAdmitted.status, 'loaded');
  assert(dAdmitted.evicted.includes('c_tool'));
  assert(engine.snapshots()[0].loaded.includes('a_tool'));
  engine.executionEnd(agent, 'a_tool');
  const bigBlocked = engine.load(agent, { name: 'big_tool' });
  assert.equal(bigBlocked.status, 'budget_blocked');

  engine.beginStep(agent);
  engine.beginStep(agent);
  const oversize = engine.load(agent, { name: 'big_tool' });
  assert.equal(oversize.status, 'loaded');
  assert.equal(oversize.oversize, true);
  assert.deepEqual(oversize.evicted.sort(), ['a_tool', 'd_tool']);
  assert.equal(engine.snapshots()[0].oversize, true);

  engine.beginStep(agent);
  assert.deepEqual(engine.snapshots()[0].loaded, ['big_tool']);
  assert.equal(engine.load(agent, { name: 'a_tool' }).status, 'budget_blocked');
  engine.beginStep(agent);
  const newPressure = engine.load(agent, { name: 'a_tool' });
  assert.equal(newPressure.status, 'loaded');
  assert.deepEqual(newPressure.evicted, ['big_tool']);
});

test('multiple in-flight calls to the same tool remain protected until every call ends', () => {
  const a = tool('a_tool', { fieldDescription: 'x'.repeat(180) });
  const b = tool('b_tool', { fieldDescription: 'x'.repeat(180) });
  const c = tool('c_tool', { fieldDescription: 'x'.repeat(180) });
  const d = tool('d_tool', { fieldDescription: 'x'.repeat(180) });
  const settings = defaultSettings();
  settings.budgetBytes = schemaBytes(a) * 2 + 1;
  const { engine, catalogs } = harness({ settings });
  const agent = { id: 'parallel-executions' };
  const catalog = withRouterTools([a, b, c, d]);
  catalogs.set(agent.id, catalog);
  start(engine, agent, catalog);
  engine.load(agent, { name: 'a_tool' });
  engine.load(agent, { name: 'b_tool' });
  engine.executionStart(agent, 'a_tool');
  engine.executionStart(agent, 'a_tool');
  engine.beginStep(agent);
  engine.beginStep(agent);

  assert.deepEqual(engine.load(agent, { name: 'c_tool' }).evicted, ['b_tool']);
  engine.executionEnd(agent, 'a_tool');
  engine.beginStep(agent);
  engine.beginStep(agent);
  assert.deepEqual(engine.load(agent, { name: 'd_tool' }).evicted, ['c_tool']);
  assert(engine.snapshots()[0].loaded.includes('a_tool'));
  engine.executionEnd(agent, 'a_tool');
  assert.deepEqual(engine.load(agent, { name: 'b_tool' }).evicted, ['a_tool']);
});

test('missing router entrypoints disable filtering, while disabled scoped tools stay guarded off-assembly', async () => {
  const settings = defaultSettings();
  settings.presets.default = {
    tools: { disabled_tool: { mode: 'disabled', aliases: [] } },
    groups: [],
  };
  const { engine, catalogs } = harness({ settings });
  const agent = { id: 'missing-router' };
  const disabled = tool('disabled_tool');
  const deferred = tool('deferred_tool');
  const search = tool(SEARCH_TOOL);
  const load = tool(LOAD_TOOL);
  const catalog = [disabled, deferred, search, load];
  catalogs.set(agent.id, catalog);
  engine.beginStep(agent);

  const missingLoad = [disabled, deferred, search];
  assert.equal(engine.assemble(agent, missingLoad), missingLoad);
  assert.equal((await engine.search(agent, {})).failure, 'router_tools_missing');
  assert.equal(engine.load(agent, { name: 'deferred_tool' }).status, 'inactive');
  assert.match(engine.guard(agent, 'disabled_tool'), /disabled/u);
  assert.deepEqual(engine.snapshots()[0].diagnostics, ['router_tools_missing']);

  const omitDisabled = [deferred, search, load];
  const filtered = engine.assemble(agent, omitDisabled);
  assert.deepEqual(filtered.map(item => item.name), [SEARCH_TOOL, LOAD_TOOL]);
  assert.match(engine.guard(agent, 'disabled_tool'), /disabled/u);
  assert.equal(engine.load(agent, { name: 'disabled_tool' }).status, 'not_found');
  assert.equal((await engine.search(agent, { query: 'disabled_tool' })).results.some(item => item.name === 'disabled_tool'), false);
  assert.match(engine.guard(agent, 'deferred_tool'), /deferred/u);
});

test('a blocked admission leaves existing loaded tools untouched', () => {
  const a = tool('a_tool', { fieldDescription: 'x'.repeat(300) });
  const b = tool('b_tool', { fieldDescription: 'x'.repeat(300) });
  const settings = defaultSettings();
  settings.budgetBytes = schemaBytes(a) + 10;
  const { engine, catalogs } = harness({ settings });
  const agent = { id: 'blocked' };
  const catalog = withRouterTools([a, b]);
  catalogs.set(agent.id, catalog);
  start(engine, agent, catalog);

  const outcomes = [a, b].map(item => engine.load(agent, { name: item.name }));
  assert.deepEqual(outcomes.map(item => item.status), ['loaded', 'budget_blocked']);
  assert.deepEqual(engine.snapshots()[0].loaded, ['a_tool']);
});

test('PTC and conflicts fail open and leave router operations inactive', async () => {
  let mode = 'native';
  let conflicts = [];
  const settings = defaultSettings();
  settings.presets.default = { tools: { disabled_tool: { mode: 'disabled', aliases: [] } }, groups: [] };
  const { engine, catalogs } = harness({ settings, modeFor: () => mode, conflictsFor: () => conflicts });
  const agent = { id: 'fail-open' };
  const catalog = withRouterTools([tool('disabled_tool'), tool('deferred_tool')]);
  catalogs.set(agent.id, catalog);
  start(engine, agent, catalog);

  mode = 'ptc';
  assert.equal(engine.assemble(agent, catalog), catalog);
  assert.equal((await engine.search(agent, {})).status, 'inactive');
  assert.equal(engine.load(agent, { name: 'deferred_tool' }).status, 'inactive');
  assert.match(engine.guard(agent, 'disabled_tool'), /disabled/u);

  mode = 'native';
  conflicts = ['other-router'];
  assert.equal(engine.assemble(agent, catalog), catalog);
  assert.equal((await engine.search(agent, {})).status, 'inactive');
  assert.equal(engine.load(agent, { name: 'deferred_tool' }).status, 'inactive');
  assert.match(engine.guard(agent, 'disabled_tool'), /disabled/u);
});

test('rerank is bounded to compact first-page candidates and pagination reuses its order', async () => {
  const settings = defaultSettings();
  settings.rerank.enabled = true;
  let calls = 0;
  let candidateCount = 0;
  const { engine, catalogs } = harness({
    settings,
    rerank: async ({ candidates }) => {
      calls++;
      candidateCount = candidates.length;
      assert.equal(candidates.some(item => 'parameters' in item), false);
      return { matches: candidates.slice().reverse().map(item => item.name), mode: 'rerank' };
    },
  });
  const agent = { id: 'rerank' };
  const catalog = withRouterTools(Array.from({ length: 60 }, (_, index) => tool(
    `tool_${String(index).padStart(2, '0')}`,
    { description: 'Document search and retrieval' },
  )));
  catalogs.set(agent.id, catalog);
  start(engine, agent, catalog);

  const first = await engine.search(agent, { query: 'document' });
  assert.equal(first.mode, 'rerank');
  assert.equal(first.results[0].name, 'tool_39');
  assert.equal(candidateCount, 40);
  const second = await engine.search(agent, { query: 'document', cursor: first.cursor });
  assert.equal(second.results[0].name, 'tool_27');
  assert.equal(calls, 1);
  await engine.search(agent, { query: 'tool_00' });
  assert.equal(calls, 1);
});

test('rerank main fallback is reported, and cancellation aborts without returning results', async () => {
  const settings = defaultSettings();
  settings.rerank.enabled = true;
  const tools = withRouterTools([tool('document_one', { description: 'Document retrieval' })]);
  const fallbackHarness = harness({
    settings,
    rerank: async () => ({ matches: [], mode: 'main', failure: 'service unavailable' }),
  });
  const fallbackAgent = { id: 'fallback' };
  fallbackHarness.catalogs.set(fallbackAgent.id, tools);
  start(fallbackHarness.engine, fallbackAgent, tools);
  const fallback = await fallbackHarness.engine.search(fallbackAgent, { query: 'retrieval' });
  assert.equal(fallback.mode, 'main');
  assert.equal(fallback.failure, 'service unavailable');
  assert.equal(fallback.results[0].name, 'document_one');

  const thrownHarness = harness({ settings, rerank: async () => { throw new Error('private endpoint and key'); } });
  const thrownAgent = { id: 'thrown' };
  thrownHarness.catalogs.set(thrownAgent.id, tools);
  start(thrownHarness.engine, thrownAgent, tools);
  const thrown = await thrownHarness.engine.search(thrownAgent, { query: 'retrieval' });
  assert.equal(thrown.mode, 'main');
  assert.equal(thrown.failure, 'rerank_failed');
  assert.doesNotMatch(JSON.stringify(thrown), /private endpoint and key/u);

  let started = false;
  const cancelledHarness = harness({
    settings,
    rerank: ({ signal }) => new Promise((resolve, reject) => {
      started = true;
      signal.addEventListener('abort', () => {
        const error = new Error('aborted');
        error.name = 'AbortError';
        reject(error);
      }, { once: true });
    }),
  });
  const cancelledAgent = { id: 'cancelled' };
  cancelledHarness.catalogs.set(cancelledAgent.id, tools);
  start(cancelledHarness.engine, cancelledAgent, tools);
  const controller = new AbortController();
  const request = cancelledHarness.engine.search(cancelledAgent, { query: 'retrieval' }, { signal: controller.signal });
  assert.equal(started, true);
  controller.abort();
  await assert.rejects(request, { name: 'AbortError' });
});

test('local routing preserves official tools and separates registration from capture', () => {
  const settings = defaultSettings();
  settings.presets.default = { tools: { blocked: { mode: 'disabled' } }, groups: [] };
  const agent = {};
  const catalog = withRouterTools([tool('blocked'), tool('probe_tool'), tool('official_loaded')]);
  const exempt = new Set(['official_loaded']);
  let route = { tools: 'passthrough', toolReason: 'disconnected' };
  const engine = new RouterEngine({
    getCatalog: () => catalog, getSettings: () => settings,
    getRoute: () => route, getExempt: () => exempt,
  });
  assert.equal(engine.assemble(agent, catalog), catalog);
  assert.match(engine.guard(agent, 'blocked'), /disabled/u);
  assert.equal(engine.snapshots()[0].toolReason, 'disconnected');
  route = { tools: 'local', toolReason: 'available' };
  settings.routingEnabled = false;
  assert.equal(engine.assemble(agent, catalog), catalog);
  assert.match(engine.guard(agent, 'blocked'), /disabled/u);
  settings.routingEnabled = true;
  const visible = engine.assemble(agent, catalog);
  assert.deepEqual(visible.map(t => t.name), ['official_loaded', SEARCH_TOOL, LOAD_TOOL]);
  assert.equal(engine.guard(agent, 'official_loaded'), undefined);
  assert.equal(engine.load(agent, { name: 'probe_tool' }).status, 'loaded');
  exempt.add('probe_tool');
  assert.deepEqual(engine.snapshots()[0].loaded, []);
  assert.equal(engine.guard(agent, 'probe_tool'), undefined);
  assert.equal(engine.snapshots()[0].registeredBytes, Buffer.byteLength(JSON.stringify(catalog.map(({ source, ...schema }) => schema))));
  assert.equal(engine.snapshots()[0].declaredBytes, null);
  engine.observeDeclaration(agent, [{ name: '中文' }]);
  assert.equal(engine.snapshots()[0].declaredBytes, Buffer.byteLength('[{"name":"中文"}]'));
  engine.markNextStep(agent);
  engine.assemble(agent, catalog);
  assert.equal(engine.snapshots()[0].declaredBytes, null);
});

test('a standalone engine keeps MCP and host-deferred tools visible without a route adapter', async () => {
  const { engine, catalogs, settings } = harness();
  const agent = { id: 'standalone' };
  const mcp = tool('mcp__demo__plain');
  const native = { ...tool('native_late'), deferLoading: true };
  const tools = withRouterTools([mcp, native, tool('other')]);
  catalogs.set(agent.id, tools);
  const visible = () => engine.assemble(agent, { tools, contexts: [] }).tools;
  engine.beginStep(agent);
  assert.ok(visible().includes(mcp));
  assert.ok(visible().includes(native));
  assert.deepEqual((await engine.search(agent)).results.map(t => t.name), ['other']);
  assert.equal(engine.guard(agent, mcp.name), undefined);
  assert.equal(engine.load(agent, { name: mcp.name }).status, 'already_loaded');
  settings.presets.default = { tools: { [mcp.name]: { mode: 'disabled', aliases: [] } } };
  engine.beginStep(agent);
  assert.ok(!visible().includes(mcp));
  assert.match(engine.guard(agent, mcp.name), /disabled/i);
});
