import assert from 'node:assert/strict';
import test from 'node:test';
import { SkillRouterEngine } from '../src/skill-engine.mjs';

function fixture(options = {}) {
  const settings = { enabled: true, pinnedSkills: ['private'] };
  const entries = [{ name: 'compact', description: '检查。后句。', extra: 1 }];
  const snapshot = { complete: true, cwd: process.cwd(), skills: [...entries, { name: 'private' }].map(entry => ({
    ...entry, provider: 'fixtures', source: 'project', invocation: { modelInvocable: true }
  })) };
  const events = [];
  const agent = { id: 'fixture', session: { surface: { nodes: [] }, get seq() { return events.length; }, eventAt: i => events[i] } };
  const engine = new SkillRouterEngine({ getSettings: () => settings, getSnapshot: async () => snapshot, getConflicts: () => [], ...options });
  const invocation = { source: { kind: 'skill-invocation' }, content: [{ type: 'text', text: 'BODY' }] };
  const draft = { id: 'abc', role: 'user', source: { kind: 'skill-catalog', form: 'catalog', entries, update: true },
    content: [{ type: 'text', text: '<available_skills>\n- `compact`: 检查。后句。\n</available_skills>' }] };
  const decision = { messages: [draft, invocation] };
  const run = (value = decision, signal) => engine.filterPreStep({ agent, signal }, value);
  function publish(data) {
    agent.session.surface.nodes.push(events.length);
    events.push({ type: 'user/message', seq: events.length, data });
  }
  return { settings, snapshot, engine, agent, draft, invocation, decision, run, publish };
}

test('compact native summaries preserve identity, invocation and ordered native visibility', async () => {
  const { run, draft, invocation } = fixture();
  const result = await run();
  const [catalog] = result.messages;
  assert.equal(catalog.source.entries[0].description, '检查。');
  assert.equal(catalog.source.entries[0].extra, 1);
  assert.deepEqual(catalog.source.entries.map(e => e.name), draft.source.entries.map(e => e.name));
  assert.equal(catalog.id, draft.id);
  assert.equal(catalog.source.update, true);
  assert.match(catalog.content[0].text, /检查。/);
  assert.doesNotMatch(catalog.content[0].text, /后句|skill_search|private/);
  assert.equal(result.messages[1], invocation);
  assert.equal(draft.source.entries[0].description, '检查。后句。');
});

test('dedupe only visible catalogs in the same cwd and completeness state', async () => {
  const { run, publish, agent, invocation, snapshot, draft } = fixture();
  publish((await run()).messages[0]);
  assert.deepEqual((await run()).messages, [invocation]);
  draft.source.incomplete = true;
  assert.equal((await run()).messages.length, 2);
  delete draft.source.incomplete;
  snapshot.cwd += '-other';
  assert.equal((await run()).messages.length, 2);
  snapshot.cwd = process.cwd();
  agent.session.surface.nodes = [];
  assert.equal((await run()).messages.length, 2);
});

test('unknown, incomplete, denied, malformed and cancelled decisions are untouched', async () => {
  const { run, snapshot, decision, draft } = fixture();
  const reject = { ...decision, kind: 'reject' };
  assert.equal(await run(reject), reject);
  assert.equal(await run(decision, AbortSignal.abort()), decision);
  snapshot.complete = false;
  assert.equal(await run(), decision);
  snapshot.complete = true;
  snapshot.skills[0].invocation.modelInvocable = false;
  assert.equal(await run(), decision);
  snapshot.skills[0].invocation.modelInvocable = true;
  draft.source.form = 'unknown';
  assert.equal(await run(), decision);
});

test('no draft never generates history and switching settings reports pending refresh', async () => {
  const { run, settings, engine, agent, publish } = fixture();
  publish((await run()).messages[0]);
  settings.enabled = false;
  const empty = { messages: [] };
  assert.equal(await run(empty), empty);
  const { status } = await engine.inspect(agent);
  assert.equal(status.reason, 'disabled');
  assert.equal(status.pendingRefresh, true);
});

test('Magpie paths and unknown provenance defer while virtual and user-only skills do not', async () => {
  const routerRoot = process.cwd();
  const { snapshot, run, decision, engine, agent } = fixture({ routerRoot, resolvePath: async p => p });
  const [skill, other] = snapshot.skills;
  skill.path = routerRoot + '/123456abcdef/SKILL.md';
  assert.equal(await run(), decision);
  assert.equal((await engine.inspect(agent)).status.reason, 'magpie');
  other.path = skill.path;
  other.invocation.modelInvocable = false;
  delete skill.path;
  assert.equal((await engine.inspect(agent)).status.reason, 'absent');
  delete skill.provider;
  assert.equal((await engine.inspect(agent)).status.reason, 'unknown');
});

test('uninstalled Magpie does not conceal unreadable skill paths', async () => {
  const routerRoot = process.cwd() + '/missing';
  const { snapshot, engine, agent } = fixture({ routerRoot, resolvePath: async p => {
    if (p === routerRoot) throw Object.assign(new Error(), { code: 'ENOENT' });
    if (p.endsWith('broken')) throw new Error();
    return p;
  } });
  snapshot.skills[0].path = process.cwd() + '/normal';
  assert.equal((await engine.inspect(agent)).status.reason, 'absent');
  snapshot.skills[0].path = process.cwd() + '/broken';
  assert.equal((await engine.inspect(agent)).status.reason, 'unknown');
});

test('inspect reports budget pressure, config errors and cancellation independently', async () => {
  let invalid = false;
  const { settings, engine, agent } = fixture({ getConfigError: () => invalid });
  settings.budget = 1;
  assert.equal((await engine.inspect(agent)).metrics.overBudget, true);
  invalid = true;
  assert.equal((await engine.inspect(agent)).status.reason, 'config-error');
  await assert.rejects(engine.inspect(agent, { signal: AbortSignal.abort() }), { name: 'AbortError' });
});

test('native escaping keeps quotes literal and duplicate summaries are suppressed only with trusted provenance', async () => {
  const { snapshot, draft, decision, run, publish, invocation } = fixture();
  draft.source.entries[0].description = '"A&B" <test>。后句。';
  draft.content[0].text = draft.content[0].text.replace('检查。', '"A&amp;B" &lt;test&gt;。');
  const [catalog] = (await run()).messages;
  assert.ok(catalog.content[0].text.includes('"A&amp;B" &lt;test&gt;。'));
  assert.doesNotMatch(catalog.content[0].text, /后句/);
  publish(catalog);
  assert.deepEqual((await run()).messages, [invocation]);
  snapshot.skills[0].provider = 'filesystem';
  assert.equal(await run(), decision);
});

test('a registry-only Magpie hub cannot override the native draft or scoped inspection', async () => {
  const routerRoot = process.cwd();
  const { snapshot, run, engine, agent, publish } = fixture({ routerRoot, resolvePath: async p => p });
  snapshot.skills[1].path = routerRoot + '/123456abcdef/SKILL.md';
  const [catalog] = (await run()).messages;
  assert.equal(catalog.source.entries[0].description, '检查。');
  publish(catalog);
  const scoped = await engine.inspect(agent);
  assert.equal(scoped.status.reason, 'absent');
  assert.deepEqual(scoped.skills.map(s => s.name), ['compact']);
  snapshot.skills[0].invocation.modelInvocable = false;
  assert.deepEqual((await engine.inspect(agent)).skills, []);
  snapshot.cwd += '-other';
  assert.equal((await engine.inspect(agent)).status.reason, 'magpie');
});

test('cancelling during a repeated draft lookup leaves the decision intact', async () => {
  const abort = new AbortController();
  const { snapshot, publish, run, decision } = fixture({
    resolvePath: async path => { abort.abort(); return path; },
  });
  publish((await run()).messages[0]);
  snapshot.skills[0].path = process.cwd() + '/normal';
  assert.equal(await run(decision, abort.signal), decision);
});

test('native passthrough inspection uses only the observed catalog in its original scope', async () => {
  const { snapshot, settings, run, publish, agent, engine } = fixture();
  settings.enabled = false;
  publish((await run()).messages[0]);
  assert.deepEqual((await engine.inspect(agent)).skills.map(s => s.name), ['compact']);
  snapshot.cwd += '-moved';
  snapshot.skills = [snapshot.skills[1]];
  assert.deepEqual((await engine.inspect(agent)).skills.map(s => s.name), ['private']);
});

test('bundled dsh-office exposes a directory and no file, independent from filesystem router candidates', async () => {
  const { engine, agent, snapshot, run } = fixture();
  Object.assign(snapshot.skills[0], { provider: 'dsh-office', source: 'bundled',
    resourceBase: { kind: 'directory', path: process.cwd() } });
  assert.equal((await engine.inspect(agent)).status.reason, 'absent');
  assert.equal((await run()).messages[0].source.entries[0].description, '检查。');
  snapshot.skills[0].provider = 'dsh-windows-acl';
  assert.equal((await engine.inspect(agent)).status.reason, 'absent');
  snapshot.skills[0].provider = 'filesystem';
  assert.equal((await engine.inspect(agent)).status.reason, 'unknown');
});

for (const incomplete of [false, true]) {
  test('published ' + (incomplete ? 'partial' : 'empty') + ' catalog limits inspection', async () => {
    const { run, publish, engine, agent, draft, decision } = fixture();
    if (incomplete) draft.source.incomplete = true;
    else {
      draft.source.entries = [];
      draft.content[0].text = 'Previous skills revoked.';
    }
    assert.equal(await run(), decision);
    publish(draft);
    const { skills, status } = await engine.inspect(agent);
    assert.deepEqual(skills.map(skill => skill.name), incomplete ? ['compact'] : []);
    if (incomplete) assert.equal(status.detail, 'incomplete');
  });
}

test('rc.4 badge provider with private locator keeps the scoped catalog compact and the slash body intact', async () => {
  const badge = await import('@deepseek-ai/dsh-skill-badge');
  let provider;
  badge.apply({ skills: { registerProvider: factory => { provider = factory(); } } });
  const [{ locator, rank, ...entry }] = await provider.list();
  assert.equal(entry.path, undefined);
  assert.equal(entry.provider, 'dsh-badge');
  const { snapshot, engine, agent, draft, run, invocation } = fixture();
  snapshot.skills[0] = entry;
  draft.source.entries[0].name = entry.name;
  draft.content[0].text = draft.content[0].text.replace('compact', entry.name);
  const result = await run();
  assert.equal((await engine.inspect(agent)).status.active, true);
  assert.equal(result.messages[0].source.entries[0].description, '检查。');
  assert.equal(result.messages[1], invocation);
  entry.source = 'project';
  assert.equal((await engine.inspect(agent)).status.active, false);
  entry.source = 'bundled';
  entry.resourceBase = { ...entry.resourceBase, host: 'remote' };
  assert.equal((await engine.inspect(agent)).status.active, false);
});

test('uncertain skill sources identify their provider without paths, hidden rows, or raw errors', async () => {
  const { engine, agent, snapshot, run, decision } = fixture({
    resolvePath: async path => { if (path.includes('secret-file')) throw Error('sensitive exception'); return path; }
  });
  const candidate = snapshot.skills[0];
  Object.assign(candidate, { provider: 'custom-provider', source: 'bundled',
    resourceBase: { kind: 'directory', path: 'sensitive-directory' } });
  assert.equal(await run(), decision);
  const status = (await engine.inspect(agent)).status;
  assert.equal(status.detail, 'source');
  assert.deepEqual(status.sourceIssue, { provider: 'custom-provider', reason: 'directory' });
  assert.doesNotMatch(JSON.stringify(status), /sensitive|private/);
  candidate.path = process.cwd() + '/secret-file';
  assert.deepEqual((await engine.inspect(agent)).status.sourceIssue, { provider: 'custom-provider', reason: 'unresolved' });
  candidate.provider = 'C:/private/path';
  assert.equal((await engine.inspect(agent)).status.sourceIssue.provider, 'other');
  snapshot.skills = [];
  assert.equal((await engine.inspect(agent)).status.sourceIssue, undefined);
});
