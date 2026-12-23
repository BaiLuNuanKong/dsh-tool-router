import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';

import { SkillConfigStore, defaultSkillSettings, normalizeSkillSettings } from '../src/skill-config.mjs';

test('routing defaults and positive safe integer limits', () => {
  assert.deepEqual(defaultSkillSettings(), { enabled: true, maxChars: 80, budget: 4096, pinnedSkills: [] });
  assert.equal(normalizeSkillSettings({ enabled: false }).enabled, false);
  for (const key of ['budget', 'maxChars']) {
    for (const value of [0, -1, 1.5, null, '1', 2 ** 53]) assert.throws(() => normalizeSkillSettings({ [key]: value }));
  }
});

test('normalization copies, trims, and de-duplicates valid pinned skill names', () => {
  const input = { enabled: true, pinnedSkills: ['  image-gen ', '', 3, 'image-gen', 'review'] };
  const normalized = normalizeSkillSettings(input);

  assert.deepEqual(normalized, { ...defaultSkillSettings(), pinnedSkills: ['image-gen', 'review'] });
  assert.deepEqual(input.pinnedSkills, ['  image-gen ', '', 3, 'image-gen', 'review']);
  assert.throws(() => normalizeSkillSettings({ enabled: 'true' }));
});

test('ConfigStore persists a revisioned profile setting and reloads a detached copy', async (t) => {
  const profileDir = await mkdtemp(join(import.meta.dirname, '..', '.skill-router-config-'));
  t.after(() => rm(profileDir, { recursive: true, force: true }));

  const store = new SkillConfigStore(profileDir);
  assert.deepEqual(store.get(), { revision: 0, settings: defaultSkillSettings() });
  const committed = await store.replace({ enabled: true, pinnedSkills: ['review'] }, 0);

  assert.deepEqual(committed, { revision: 1, settings: { ...defaultSkillSettings(), pinnedSkills: ['review'] } });
  assert.deepEqual(store.get(), committed);
  committed.settings.pinnedSkills.push('mutated-outside');
  assert.deepEqual(store.get().settings.pinnedSkills, ['review']);
  assert.equal(store.error, null);

  const file = JSON.parse(await readFile(join(profileDir, 'storages', 'skill-router', 'settings.json'), 'utf8'));
  assert.deepEqual(file, { revision: 1, settings: { ...defaultSkillSettings(), pinnedSkills: ['review'] } });
  const reopened = new SkillConfigStore(profileDir);
  assert.deepEqual(reopened.get(), { revision: 1, settings: { ...defaultSkillSettings(), pinnedSkills: ['review'] } });
});

test('concurrent replacements with one expected revision commit at most once', async (t) => {
  const profileDir = await mkdtemp(join(import.meta.dirname, '..', '.skill-router-cas-'));
  t.after(() => rm(profileDir, { recursive: true, force: true }));
  const store = new SkillConfigStore(profileDir);

  const outcomes = await Promise.allSettled([
    store.replace({ enabled: true, pinnedSkills: ['one'] }, 0),
    store.replace({ enabled: true, pinnedSkills: ['two'] }, 0)
  ]);

  assert.equal(outcomes.filter((item) => item.status === 'fulfilled').length, 1);
  const rejected = outcomes.find((item) => item.status === 'rejected');
  assert.equal(rejected.reason.code, 'REVISION_CONFLICT');
  assert.equal(store.revision, 1);
  assert.ok(['one', 'two'].includes(store.get().settings.pinnedSkills[0]));
  assert.deepEqual(JSON.parse(await readFile(join(profileDir, 'storages', 'skill-router', 'settings.json'), 'utf8')), store.get());
});

test('failed writes preserve the committed state and expose only a safe error', async (t) => {
  const root = await mkdtemp(join(import.meta.dirname, '..', '.skill-router-write-error-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const blocker = join(root, 'not-a-directory');
  await writeFile(blocker, 'file');
  const store = new SkillConfigStore(blocker);
  const before = store.get();

  await assert.rejects(store.replace({ enabled: true, pinnedSkills: ['secret-path'] }, 0));
  assert.deepEqual(store.get(), before);
  assert.equal(typeof store.error, 'string');
  assert.doesNotMatch(store.error, /secret-path|not-a-directory/i);
});

test('stale saves reject without changing the latest persisted revision', async (t) => {
  const profileDir = await mkdtemp(join(import.meta.dirname, '..', '.skill-router-stale-'));
  t.after(() => rm(profileDir, { recursive: true, force: true }));
  const store = new SkillConfigStore(profileDir);
  await store.replace({ enabled: true, pinnedSkills: ['first'] }, 0);

  await assert.rejects(store.replace({ enabled: false, pinnedSkills: [] }, 0), { code: 'REVISION_CONFLICT' });
  assert.deepEqual(store.get(), { revision: 1, settings: { ...defaultSkillSettings(), pinnedSkills: ['first'] } });
});

test('reading legacy settings leaves the file byte-for-byte unchanged', async t => {
  const dir = await mkdtemp(join(import.meta.dirname, '.legacy-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = new SkillConfigStore(dir);
  const settings = { enabled: false, pinnedSkills: ['审阅'] };
  await store.replace(settings, 0);
  const path = join(dir, 'storages', 'skill-router', 'settings.json');
  const original = JSON.stringify({ revision: 1, settings });
  await writeFile(path, original);
  const reopened = new SkillConfigStore(dir);
  assert.equal(reopened.settings.enabled, false);
  assert.deepEqual(reopened.settings.pinnedSkills, ['审阅']);
  assert.equal(reopened.settings.budget, 4096);
  assert.equal(await readFile(path, 'utf8'), original);
});
