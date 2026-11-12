import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';

import { SkillConfigStore, defaultSkillSettings, normalizeSkillSettings } from '../src/skill-config.mjs';

test('defaults keep routing disabled and no pinned skills', () => {
  assert.deepEqual(defaultSkillSettings(), { enabled: false, pinnedSkills: [] });
});

test('normalization copies, trims, and de-duplicates valid pinned skill names', () => {
  const input = { enabled: true, pinnedSkills: ['  image-gen ', '', 3, 'image-gen', 'review'] };
  const normalized = normalizeSkillSettings(input);

  assert.deepEqual(normalized, { enabled: true, pinnedSkills: ['image-gen', 'review'] });
  assert.deepEqual(input.pinnedSkills, ['  image-gen ', '', 3, 'image-gen', 'review']);
  assert.deepEqual(normalizeSkillSettings({ enabled: 'true', pinnedSkills: null }), {
    enabled: false,
    pinnedSkills: []
  });
});

test('ConfigStore persists a revisioned profile setting and reloads a detached copy', async (t) => {
  const profileDir = await mkdtemp(join(import.meta.dirname, '..', '.skill-router-config-'));
  t.after(() => rm(profileDir, { recursive: true, force: true }));

  const store = new SkillConfigStore(profileDir);
  assert.deepEqual(store.get(), { revision: 0, settings: defaultSkillSettings() });
  const committed = await store.replace({ enabled: true, pinnedSkills: ['review'] }, 0);

  assert.deepEqual(committed, { revision: 1, settings: { enabled: true, pinnedSkills: ['review'] } });
  assert.deepEqual(store.get(), committed);
  committed.settings.pinnedSkills.push('mutated-outside');
  assert.deepEqual(store.get().settings.pinnedSkills, ['review']);
  assert.equal(store.error, null);

  const file = JSON.parse(await readFile(join(profileDir, 'storages', 'skill-router', 'settings.json'), 'utf8'));
  assert.deepEqual(file, { revision: 1, settings: { enabled: true, pinnedSkills: ['review'] } });
  const reopened = new SkillConfigStore(profileDir);
  assert.deepEqual(reopened.get(), { revision: 1, settings: { enabled: true, pinnedSkills: ['review'] } });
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
  assert.deepEqual(store.get(), { revision: 1, settings: { enabled: true, pinnedSkills: ['first'] } });
});
