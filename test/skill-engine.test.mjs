import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import test from 'node:test';

import { SkillRouterEngine } from '../src/skill-engine.mjs';

const nativeTools = [{ name: 'skill_search' }, { name: 'skill' }];
const invocable = (name, description, whenToUse = '') => ({
  name,
  description,
  whenToUse,
  invocation: { modelInvocable: true, userInvocable: true },
  source: 'test',
  provider: 'test'
});
const privateSkill = (name, description) => ({
  ...invocable(name, description),
  invocation: { modelInvocable: false, userInvocable: true }
});
const text = (message) => message?.content?.find((item) => item.type === 'text')?.text ?? '';
const catalogMessage = (entries, own = false) => ({
  id: `message-${Math.random()}`,
  role: 'user',
  content: [{ type: 'text', text: 'native catalog draft' }],
  source: {
    kind: 'skill-catalog',
    form: 'catalog',
    entries,
    ...(own ? { skillRouter: true } : {})
  }
});
const agentWithHistory = (cwd = 'C:\\workspace') => {
  const events = [];
  return {
    events,
    session: {
      header: { cwd },
      seq: 0,
      surface: { nodes: [] },
      eventAt(seq) { return events[seq]; },
      addVisible(message) {
        const seq = this.seq++;
        events.push({ seq, type: 'user/message', data: message });
        this.surface.nodes.push(seq);
      }
    }
  };
};
const createHarness = (options = {}) => {
  let settings = options.settings ?? { enabled: false, pinnedSkills: [] };
  let snapshot = options.snapshot ?? { skills: [], complete: true, cwd: 'C:\\workspace' };
  let mode = options.mode ?? 'native';
  let conflicts = options.conflicts ?? [];
  let snapshotError;
  const engine = new SkillRouterEngine({
    getSettings: () => settings,
    getSnapshot: async (_agent, signal) => {
      signal?.throwIfAborted();
      if (snapshotError) throw snapshotError;
      return snapshot;
    },
    getMode: () => mode,
    getConflicts: () => conflicts
  });
  return {
    engine,
    setSettings(value) { settings = value; },
    setSnapshot(value) { snapshot = value; },
    setSnapshotError(value) { snapshotError = value; },
    setMode(value) { mode = value; },
    setConflicts(value) { conflicts = value; }
  };
};
const decision = (messages = []) => ({ kind: 'enter', messages, preserved: 'decision metadata' });

test('search indexes complete descriptions and whenToUse while limiting displayed text by code point', async () => {
  const longDescription = `${'long '.repeat(90)}needle-at-the-end ${'🧭'.repeat(80)}`;
  const skills = [
    invocable('long-guide', longDescription),
    invocable('han-guide', 'Short summary', '适用于图像生成和视觉草图') ,
    privateSkill('private-guide', 'needle-at-the-end')
  ];
  const { engine } = createHarness({ snapshot: { skills, complete: true, cwd: 'C:\\workspace' } });

  const fullMatch = await engine.search({}, { query: 'needle-at-the-end' });
  const whenToUseMatch = await engine.search({}, { query: '图像生成' });

  assert.equal(fullMatch.status, 'ok');
  assert.equal(fullMatch.results[0].name, 'long-guide');
  assert.ok([...fullMatch.results[0].description].length <= 240);
  assert.equal(whenToUseMatch.results[0].name, 'han-guide');
  assert.ok(!fullMatch.results.some((skill) => skill.name === 'private-guide'));
});

test('search uses NFKC and gives exact skill names priority over description matches', async () => {
  const { engine } = createHarness({ snapshot: {
    skills: [
      invocable('cat', 'General animal care'),
      invocable('dog', 'A guide for ＣＡＴ owners')
    ],
    complete: true,
    cwd: 'C:\\workspace'
  } });

  const result = await engine.search({}, { query: 'ＣＡＴ' });

  assert.equal(result.results[0].name, 'cat');
});

test('Chinese segmented task queries match shared terms without returning unrelated skills', async () => {
  const { engine } = createHarness({ snapshot: {
    skills: [
      invocable('pdf-reader', 'PDF file processing', '读取 PDF 文件并提取内容'),
      invocable('image-gen', 'Create illustrations', '根据文字生成图片')
    ],
    complete: true,
    cwd: 'C:\\workspace'
  } });

  const related = await engine.search({}, { query: '查找并读取PDF' });
  const unrelated = await engine.search({}, { query: '火星量子无关主题' });

  assert.equal(related.results[0].name, 'pdf-reader');
  assert.deepEqual(unrelated.results, []);
});

test('empty queries browse in stable pages and no-hit queries return an empty result', async () => {
  const skills = ['delta', 'alpha', 'foxtrot', 'bravo', 'echo', 'charlie', 'golf', 'hotel', 'india', 'juliet', 'kilo', 'lima']
    .map((name) => invocable(name, `${name} notes`));
  const { engine } = createHarness({ snapshot: { skills, complete: true, cwd: 'C:\\workspace' } });
  const agent = {};

  const first = await engine.search(agent, {});
  const second = await engine.search(agent, { query: '', cursor: first.nextCursor });
  const capped = await engine.search(agent, { query: '', limit: 99 });
  const noHit = await engine.search(agent, { query: 'unmatched-token' });

  assert.deepEqual(first.results.map((skill) => skill.name), ['alpha', 'bravo', 'charlie', 'delta', 'echo']);
  assert.equal(typeof first.nextCursor, 'string');
  assert.deepEqual(second.results.map((skill) => skill.name), ['foxtrot', 'golf', 'hotel', 'india', 'juliet']);
  assert.equal(typeof second.nextCursor, 'string');
  assert.equal(capped.results.length, 10);
  assert.deepEqual(noHit.results, []);
  assert.equal(noHit.status, 'ok');
});

test('search cursors reject query changes and become stale after catalog or cwd changes', async () => {
  const agent = {};
  const harness = createHarness({ snapshot: {
    skills: [invocable('report', 'Write a report'), invocable('sheet', 'Make a spreadsheet')],
    complete: true,
    cwd: 'C:\\workspace'
  } });
  const first = await harness.engine.search(agent, { query: '' , limit: 1 });
  assert.equal((await harness.engine.search(agent, { query: 'report', limit: 1, cursor: first.nextCursor })).status, 'invalid_cursor');

  const scoped = await harness.engine.search(agent, { query: '', limit: 1 });
  assert.equal((await harness.engine.search({}, { query: '', limit: 1, cursor: scoped.nextCursor })).status, 'invalid_cursor');

  const sameQuery = await harness.engine.search(agent, { query: '', limit: 1 });
  harness.setSnapshot({
    skills: [invocable('report', 'Write a report'), invocable('sheet', 'Make a spreadsheet'), invocable('chart', 'Make a chart')],
    complete: true,
    cwd: 'C:\\workspace'
  });
  assert.equal((await harness.engine.search(agent, { query: '', limit: 1, cursor: sameQuery.nextCursor })).status, 'stale_cursor');

  const fresh = await harness.engine.search(agent, { query: '', limit: 1 });
  harness.setSnapshot({ skills: [invocable('report', 'Write a report')], complete: true, cwd: 'D:\\other' });
  assert.equal((await harness.engine.search(agent, { query: '', limit: 1, cursor: fresh.nextCursor })).status, 'stale_cursor');
});

test('search cursors become stale after a cwd round trip even when the original cwd returns', async () => {
  const agent = {};
  const harness = createHarness({ snapshot: {
    skills: [invocable('alpha', 'Alpha guide'), invocable('beta', 'Beta guide')],
    complete: true,
    cwd: 'C:\\workspace'
  } });
  const original = await harness.engine.search(agent, { query: '', limit: 1 });
  harness.setSnapshot({ skills: [invocable('alpha', 'Alpha guide'), invocable('beta', 'Beta guide')], complete: true, cwd: 'D:\\other' });
  await harness.engine.search(agent, { query: '' });
  harness.setSnapshot({ skills: [invocable('alpha', 'Alpha guide'), invocable('beta', 'Beta guide')], complete: true, cwd: 'C:\\workspace' });

  const resumed = await harness.engine.search(agent, { query: '', limit: 1, cursor: original.nextCursor });
  assert.equal(resumed.status, 'stale_cursor');
});

test('a thrown snapshot with unknown live cwd does not reuse header-scoped metadata or cursors', async () => {
  const agent = agentWithHistory('C:\\workspace');
  const skills = [invocable('alpha', 'Alpha guide'), invocable('beta', 'Beta guide')];
  const harness = createHarness({ snapshot: { skills, complete: true, cwd: 'C:\\workspace' } });
  const first = await harness.engine.search(agent, { query: '', limit: 1 });

  harness.setSnapshotError(new Error('provider failed after cwd changed'));
  const unavailable = await harness.engine.search(agent, { query: '' });
  const oldCursor = await harness.engine.search(agent, { query: '', limit: 1, cursor: first.nextCursor });

  assert.equal(unavailable.status, 'unavailable');
  assert.deepEqual(unavailable.results, []);
  assert.equal(oldCursor.status, 'stale_cursor');
  assert.deepEqual(oldCursor.results, []);
});

test('an explicit unknown cwd snapshot never falls back to the session header cwd', async () => {
  const agent = agentWithHistory('C:\\workspace');
  const harness = createHarness({ snapshot: { skills: [invocable('alpha', 'Alpha guide')], complete: true, cwd: 'C:\\workspace' } });
  await harness.engine.search(agent, { query: '' });
  harness.setSnapshot({ cwd: undefined, skills: [], complete: false });

  const result = await harness.engine.search(agent, { query: '' });
  assert.equal(result.status, 'unavailable');
  assert.deepEqual(result.results, []);
});

test('incomplete and unavailable snapshots are distinguishable from an empty catalog, and cancellation propagates', async () => {
  const { engine, setSnapshot, setSnapshotError } = createHarness({ snapshot: {
    skills: [], complete: false, cwd: 'C:\\workspace'
  } });
  const agent = {};

  assert.equal((await engine.search(agent, { query: 'nothing' })).status, 'incomplete');
  setSnapshotError(new Error('registry offline'));
  assert.equal((await engine.search(agent, { query: 'nothing' })).status, 'unavailable');
  setSnapshotError(null);
  setSnapshot({ skills: [], complete: true, cwd: 'C:\\workspace' });
  assert.equal((await engine.search(agent, { query: 'nothing' })).status, 'ok');

  const controller = new AbortController();
  controller.abort(new Error('cancelled by caller'));
  await assert.rejects(engine.search(agent, { query: '' }, { signal: controller.signal }), /cancelled by caller/);
});

test('filtering replaces only the native catalog, preserves slash invocation and user messages, and caps escaped pinned summaries', async () => {
  const longPinned = `  <guide> & start ${'usable detail '.repeat(50)} end  `;
  const snapshotSkills = [invocable('pinned', longPinned), invocable('other', 'Not pinned')];
  const entries = snapshotSkills.map(({ name, description }) => ({ name, description }));
  const harness = createHarness({
    settings: { enabled: true, pinnedSkills: ['pinned', 'unknown'] },
    snapshot: { skills: snapshotSkills, complete: true, cwd: 'C:\\workspace' }
  });
  const agent = agentWithHistory();
  const user = { id: 'user', role: 'user', content: [{ type: 'text', text: '/review please' }], source: { kind: 'user' } };
  const invocation = { id: 'invocation', role: 'user', content: [{ type: 'text', text: 'loaded instructions' }], source: { kind: 'skill-invocation', name: 'review', form: 'instructions' } };
  const native = catalogMessage(entries);
  harness.engine.observeAssembly(agent, { tools: nativeTools, cwd: 'C:\\workspace' });

  const result = await harness.engine.filterPreStep({ agent }, decision([user, native, invocation]));
  const own = result.messages.find((message) => message.source?.skillRouter === true);
  const pinnedEntry = own?.source?.entries?.find((entry) => entry.name === 'pinned');

  assert.equal(result.preserved, 'decision metadata');
  assert.ok(result.messages.includes(user));
  assert.ok(result.messages.includes(invocation));
  assert.ok(!result.messages.includes(native));
  assert.deepEqual(own.source.entries.map((entry) => entry.name), ['pinned']);
  assert.ok([...pinnedEntry.description].length <= 500);
  assert.match(text(own), /skill_search/);
  assert.match(text(own), /&lt;guide&gt;/);
  assert.match(text(own), /&amp;/);
  assert.ok(Buffer.byteLength(text(own), 'utf8') > Buffer.byteLength(pinnedEntry.description, 'utf8'));
});

test('filter readiness is consumed once and cannot be reused for a second pre-step or another cwd', async () => {
  const skills = [invocable('review', 'Review code')];
  const native = catalogMessage([{ name: 'review', description: 'Review code' }]);
  const harness = createHarness({ settings: { enabled: true, pinnedSkills: [] }, snapshot: { skills, complete: true, cwd: 'C:\\workspace' } });
  const agent = agentWithHistory();
  harness.engine.observeAssembly(agent, { tools: nativeTools, cwd: 'C:\\workspace' });

  const first = await harness.engine.filterPreStep({ agent }, decision([native]));
  assert.ok(first.messages.some((message) => message.source?.skillRouter === true));

  const secondNative = catalogMessage([{ name: 'review', description: 'Review code' }]);
  const second = await harness.engine.filterPreStep({ agent }, decision([secondNative]));
  assert.deepEqual(second.messages, [secondNative]);

  harness.engine.observeAssembly(agent, { tools: nativeTools, cwd: 'C:\\workspace' });
  harness.setSnapshot({ skills, complete: true, cwd: 'D:\\other' });
  const wrongCwd = await harness.engine.filterPreStep({ agent }, decision([catalogMessage([{ name: 'review', description: 'Review code' }]) ]));
  assert.equal(wrongCwd.messages[0].source.skillRouter, undefined);
});

test('native catalog entries constrain pinned skills to the actual visible registry view', async () => {
  const skills = [invocable('visible', 'Visible summary'), invocable('restricted', 'Restricted summary')];
  const harness = createHarness({ settings: { enabled: true, pinnedSkills: ['restricted'] }, snapshot: { skills, complete: true, cwd: 'C:\\workspace' } });
  const agent = agentWithHistory();
  harness.engine.observeAssembly(agent, { tools: nativeTools, cwd: 'C:\\workspace' });

  const filtered = await harness.engine.filterPreStep({ agent }, decision([catalogMessage([
    { name: 'visible', description: 'Visible summary' }
  ])]));
  const own = filtered.messages.find((message) => message.source?.skillRouter === true);

  assert.deepEqual(own.source.entries, []);
  assert.doesNotMatch(text(own), /Restricted summary/);
  assert.match(text(own), /skill_search/);
});

test('same-cwd native effective entries remain the pin boundary when the next step has no native draft', async () => {
  const skills = [invocable('visible', 'Visible summary'), invocable('restricted', 'Restricted summary')];
  const harness = createHarness({ settings: { enabled: true, pinnedSkills: ['visible'] }, snapshot: { skills, complete: true, cwd: 'C:\\workspace' } });
  const agent = agentWithHistory();
  harness.engine.observeAssembly(agent, { tools: nativeTools, cwd: 'C:\\workspace' });
  const first = await harness.engine.filterPreStep({ agent }, decision([catalogMessage([
    { name: 'visible', description: 'Visible summary' }
  ])]));
  agent.session.addVisible(first.messages.find((message) => message.source?.skillRouter === true));

  harness.setSettings({ enabled: true, pinnedSkills: ['restricted'] });
  harness.engine.observeAssembly(agent, { tools: nativeTools, cwd: 'C:\\workspace' });
  const next = await harness.engine.filterPreStep({ agent }, decision());
  const own = next.messages.find((message) => message.source?.skillRouter === true);

  assert.ok(own);
  assert.deepEqual(own.source.entries, []);
  assert.doesNotMatch(text(own), /Restricted summary/);
});

test('fallback restores cached native subset and descriptions when filtering is disabled or search is missing', async () => {
  const skills = [invocable('visible', 'Registry description'), invocable('restricted', 'Restricted summary')];
  const nativeEntries = [{ name: 'visible', description: 'Native effective description' }];
  const makeFallback = async ({ enabled }) => {
    const harness = createHarness({ settings: { enabled: true, pinnedSkills: ['visible'] }, snapshot: { skills, complete: true, cwd: 'C:\\workspace' } });
    const agent = agentWithHistory();
    harness.engine.observeAssembly(agent, { tools: nativeTools, cwd: 'C:\\workspace' });
    const active = await harness.engine.filterPreStep({ agent }, decision([catalogMessage(nativeEntries)]));
    agent.session.addVisible(active.messages.find((message) => message.source?.skillRouter === true));

    harness.setSettings({ enabled, pinnedSkills: ['visible'] });
    harness.engine.observeAssembly(agent, { tools: [{ name: 'skill' }], cwd: 'C:\\workspace' });
    const fallback = await harness.engine.filterPreStep({ agent }, decision());
    return fallback.messages.find((message) => message.source?.kind === 'skill-catalog');
  };

  const disabled = await makeFallback({ enabled: false });
  const missingSearch = await makeFallback({ enabled: true });
  for (const restored of [disabled, missingSearch]) {
    assert.ok(restored);
    assert.deepEqual(restored.source.entries, nativeEntries);
    assert.match(text(restored), /Native effective description/);
    assert.doesNotMatch(text(restored), /Restricted summary/);
  }
});

test('reject and cancellation decisions pass through unchanged', async () => {
  const harness = createHarness({ settings: { enabled: true, pinnedSkills: [] }, snapshot: { skills: [], complete: true, cwd: 'C:\\workspace' } });
  const agent = agentWithHistory();
  harness.engine.observeAssembly(agent, { tools: nativeTools, cwd: 'C:\\workspace' });
  const rejected = { kind: 'reject', reason: 'blocked' };
  assert.equal(await harness.engine.filterPreStep({ agent }, rejected), rejected);

  const controller = new AbortController();
  controller.abort();
  const cancelledDecision = decision([catalogMessage([])]);
  assert.equal(await harness.engine.filterPreStep({ agent, signal: controller.signal }, cancelledDecision), cancelledDecision);
});

test('PTC mode and known catalog conflicts preserve native catalogs', async () => {
  const skills = [invocable('review', 'Review code')];
  const native = catalogMessage([{ name: 'review', description: 'Review code' }]);
  const harness = createHarness({
    settings: { enabled: true, pinnedSkills: [] },
    snapshot: { skills, complete: true, cwd: 'C:\\workspace' }
  });
  const agent = agentWithHistory();

  harness.setMode('ptc');
  harness.engine.observeAssembly(agent, { tools: nativeTools, cwd: 'C:\\workspace' });
  const ptc = await harness.engine.filterPreStep({ agent }, decision([native]));
  assert.equal(ptc.messages[0], native);

  harness.setMode('native');
  harness.setConflicts(['another catalog owner']);
  harness.engine.observeAssembly(agent, { tools: nativeTools, cwd: 'C:\\workspace' });
  const conflict = await harness.engine.filterPreStep({ agent }, decision([native]));
  assert.equal(conflict.messages[0], native);
});

test('visible history suppresses duplicate filtered catalogs and fallback restores native routing', async () => {
  const skills = [invocable('review', 'Review code'), invocable('image-gen', 'Create images')];
  const entries = skills.map(({ name, description }) => ({ name, description }));
  const harness = createHarness({ settings: { enabled: true, pinnedSkills: ['review'] }, snapshot: { skills, complete: true, cwd: 'C:\\workspace' } });
  const agent = agentWithHistory();
  harness.engine.observeAssembly(agent, { tools: nativeTools, cwd: 'C:\\workspace' });
  const first = await harness.engine.filterPreStep({ agent }, decision([catalogMessage(entries)]));
  const own = first.messages.find((message) => message.source?.skillRouter === true);
  agent.session.addVisible(own);

  harness.engine.observeAssembly(agent, { tools: nativeTools, cwd: 'C:\\workspace' });
  const repeated = await harness.engine.filterPreStep({ agent }, decision([catalogMessage(entries)]));
  assert.deepEqual(repeated.messages, []);

  harness.setSettings({ enabled: false, pinnedSkills: [] });
  harness.engine.observeAssembly(agent, { tools: [{ name: 'skill' }], cwd: 'C:\\workspace' });
  const nativeDraft = catalogMessage(entries);
  const preserved = await harness.engine.filterPreStep({ agent }, decision([nativeDraft]));
  assert.equal(preserved.messages[0], nativeDraft);

  harness.engine.observeAssembly(agent, { tools: [{ name: 'skill' }], cwd: 'C:\\workspace' });
  const restored = await harness.engine.filterPreStep({ agent }, decision());
  const nativeRestore = restored.messages.find((message) => message.source?.kind === 'skill-catalog');
  assert.ok(nativeRestore);
  assert.equal(nativeRestore.source.skillRouter, undefined);
  assert.deepEqual(nativeRestore.source.entries.map((entry) => entry.name), ['review', 'image-gen']);
  assert.doesNotMatch(text(nativeRestore), /skill_search/);
});

test('router catalog supersedes native and fallback history while reflecting changed pins', async () => {
  const skills = [invocable('review', 'Review code'), invocable('image-gen', 'Create images')];
  const entries = skills.map(({ name, description }) => ({ name, description }));

  const nativeHistoryHarness = createHarness({ settings: { enabled: true, pinnedSkills: ['review'] }, snapshot: { skills, complete: true, cwd: 'C:\\workspace' } });
  const nativeHistoryAgent = agentWithHistory();
  nativeHistoryAgent.session.addVisible(catalogMessage(entries));
  nativeHistoryHarness.engine.observeAssembly(nativeHistoryAgent, { tools: nativeTools, cwd: 'C:\\workspace' });
  const nativeHistory = await nativeHistoryHarness.engine.filterPreStep({ agent: nativeHistoryAgent }, decision([catalogMessage(entries)]));
  const nativeHistoryOwn = nativeHistory.messages.find((message) => message.source?.skillRouter === true);

  assert.ok(nativeHistoryOwn);
  assert.equal(nativeHistoryOwn.source.update, true);
  assert.deepEqual(nativeHistoryOwn.source.entries.map((entry) => entry.name), ['review']);
  assert.match(text(nativeHistoryOwn), /supersedes all earlier skill catalogs and skill-search routing instructions/i);
  assert.match(text(nativeHistoryOwn), /preloaded summaries only/i);

  const fallbackHarness = createHarness({ settings: { enabled: true, pinnedSkills: ['review'] }, snapshot: { skills, complete: true, cwd: 'C:\\workspace' } });
  const fallbackAgent = agentWithHistory();
  fallbackHarness.engine.observeAssembly(fallbackAgent, { tools: nativeTools, cwd: 'C:\\workspace' });
  const initial = await fallbackHarness.engine.filterPreStep({ agent: fallbackAgent }, decision([catalogMessage(entries)]));
  fallbackAgent.session.addVisible(initial.messages.find((message) => message.source?.skillRouter === true));

  fallbackHarness.setSettings({ enabled: false, pinnedSkills: [] });
  fallbackHarness.engine.observeAssembly(fallbackAgent, { tools: [{ name: 'skill' }], cwd: 'C:\\workspace' });
  const restored = await fallbackHarness.engine.filterPreStep({ agent: fallbackAgent }, decision());
  const fallbackNative = restored.messages.find((message) => message.source?.kind === 'skill-catalog');
  fallbackAgent.session.addVisible(fallbackNative);

  fallbackHarness.setSettings({ enabled: true, pinnedSkills: ['image-gen'] });
  fallbackHarness.engine.observeAssembly(fallbackAgent, { tools: nativeTools, cwd: 'C:\\workspace' });
  const afterFallback = await fallbackHarness.engine.filterPreStep({ agent: fallbackAgent }, decision([catalogMessage(entries)]));
  const afterFallbackOwn = afterFallback.messages.find((message) => message.source?.skillRouter === true);

  assert.ok(afterFallbackOwn);
  assert.equal(afterFallbackOwn.source.update, true);
  assert.deepEqual(afterFallbackOwn.source.entries.map((entry) => entry.name), ['image-gen']);
  assert.match(text(afterFallbackOwn), /supersedes all earlier skill catalogs and skill-search routing instructions/i);
});

test('incomplete discovery uses same-cwd last-good metadata and never publishes partial absence', async () => {
  const skills = [invocable('review', 'Review code')];
  const harness = createHarness({ settings: { enabled: true, pinnedSkills: ['review'] }, snapshot: { skills, complete: true, cwd: 'C:\\workspace' } });
  const agent = agentWithHistory();
  harness.engine.observeAssembly(agent, { tools: nativeTools, cwd: 'C:\\workspace' });
  const first = await harness.engine.filterPreStep({ agent }, decision([catalogMessage([{ name: 'review', description: 'Review code' }])]));
  assert.equal(first.messages.find((message) => message.source?.skillRouter)?.source.entries[0].name, 'review');

  harness.setSnapshot({ skills: [], complete: false, cwd: 'C:\\workspace' });
  harness.engine.observeAssembly(agent, { tools: nativeTools, cwd: 'C:\\workspace' });
  const incomplete = await harness.engine.filterPreStep({ agent }, decision([catalogMessage([])]));
  assert.equal(incomplete.messages.find((message) => message.source?.skillRouter)?.source.entries[0].name, 'review');
});

test('inspect reports UTF-8 catalog byte counts without consuming upcoming filter readiness', async () => {
  const skills = [
    invocable('review', 'Review code'),
    ...Array.from({ length: 20 }, (_, index) => invocable(`skill-${index}`, `Detailed guide for skill ${index}`))
  ];
  const harness = createHarness({ settings: { enabled: true, pinnedSkills: ['review'] }, snapshot: { skills, complete: true, cwd: 'C:\\workspace' } });
  const agent = agentWithHistory();
  harness.engine.observeAssembly(agent, { tools: nativeTools, cwd: 'C:\\workspace' });

  const inspection = await harness.engine.inspect(agent);
  assert.equal(inspection.status.active, true);
  assert.equal(inspection.status.reason, 'active');
  assert.equal(inspection.skills.length, skills.length);
  assert.equal(inspection.skills[0].invocation.modelInvocable, true);
  assert.equal(inspection.skills[0].invocation.userInvocable, true);
  assert.ok(inspection.metrics.baselineBytes > 0);
  assert.ok(inspection.metrics.visibleBytes > 0);
  assert.ok(inspection.metrics.metadataBytes > 0);
  assert.ok(inspection.metrics.baselineBytes > inspection.metrics.visibleBytes);

  const filtered = await harness.engine.filterPreStep({ agent }, decision([catalogMessage(skills.map(({ name, description }) => ({ name, description })))]));
  assert.ok(filtered.messages.some((message) => message.source?.skillRouter === true));
});

test('inspect reports the last filtered step without restoring consumed readiness', async () => {
  const skills = [invocable('review', 'Review code'), invocable('image-gen', 'Create images')];
  const harness = createHarness({ settings: { enabled: true, pinnedSkills: ['review'] }, snapshot: { skills, complete: true, cwd: 'C:\\workspace' } });
  const agent = agentWithHistory();
  harness.engine.observeAssembly(agent, { tools: nativeTools, cwd: 'C:\\workspace' });
  const beforeFilter = await harness.engine.inspect(agent);

  const filtered = await harness.engine.filterPreStep({ agent }, decision([catalogMessage(skills.map(({ name, description }) => ({ name, description })))]));
  const routerMessage = filtered.messages.find((message) => message.source?.skillRouter === true);
  assert.ok(routerMessage);

  const afterFilter = await harness.engine.inspect(agent);
  assert.equal(afterFilter.status.active, true);
  assert.equal(afterFilter.status.reason, 'active');
  assert.equal(afterFilter.metrics.baselineBytes, beforeFilter.metrics.baselineBytes);
  assert.equal(afterFilter.metrics.visibleBytes, beforeFilter.metrics.visibleBytes);
  assert.equal(afterFilter.metrics.visibleBytes, Buffer.byteLength(text(routerMessage), 'utf8'));

  const unobservedNextStep = await harness.engine.filterPreStep({ agent }, decision([catalogMessage(skills.map(({ name, description }) => ({ name, description })))]));
  assert.ok(unobservedNextStep.messages.every((message) => message.source?.skillRouter !== true));
});

test('inspect and search return distinct unavailable state instead of claiming an empty registry', async () => {
  const harness = createHarness({ settings: { enabled: true, pinnedSkills: [] } });
  harness.setSnapshotError(new Error('private failure path'));
  const agent = agentWithHistory();

  assert.equal((await harness.engine.search(agent, { query: 'no match' })).status, 'unavailable');
  const inspection = await harness.engine.inspect(agent);
  assert.equal(inspection.status.active, false);
  assert.equal(inspection.status.reason, 'unavailable');
});
