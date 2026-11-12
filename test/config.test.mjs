import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { ConfigStore, defaultSettings, normalizeSettings } from '../src/config.mjs';

test('default settings are secret-free, rerank opt-in, and reject unknown/invalid data', () => {
  const value = defaultSettings();
  assert.equal(value.rerank.enabled, false);
  assert.equal(value.budgetBytes, 131072);
  assert.throws(() => normalizeSettings({ ...value, apiKey: 'secret' }));
  assert.throws(() => normalizeSettings({ ...value, rerank: { ...value.rerank, apiKey: 'secret' } }));
  assert.throws(() => normalizeSettings({ ...value, rerank: { ...value.rerank, enabled: true } }));
  assert.throws(() => normalizeSettings({ ...value, rerank: { ...value.rerank, endpoint: 'file:///tmp/private' } }));
  assert.throws(() => normalizeSettings({ ...value, rerank: { ...value.rerank, endpoint: 'https://key@example.com/rerank' } }));
});
test('atomic profile-owned save, persistent revisions, concurrent conflict and no patch rewrite', async () => {
  const dir = await mkdtemp(join(import.meta.dirname, '.store-'));
  try {
    const patch = join(dir, 'cordis.patch.yml');
    await writeFile(patch, 'unchanged');
    const a = new ConfigStore(dir), b = new ConfigStore(dir);
    const next = defaultSettings(); next.budgetBytes = 64000;
    await a.replace(next, 0);
    assert.equal((new ConfigStore(dir)).get().budgetBytes, 64000);
    await assert.rejects(b.replace(defaultSettings(), 0), /更新/);
    const writes = await Promise.allSettled([a.replace(defaultSettings(), 1), a.replace(next, 1)]);
    assert.equal(writes.filter(r => r.status === 'fulfilled').length, 1);
    assert.equal(await readFile(patch, 'utf8'), 'unchanged');
    const document = JSON.parse(await readFile(a.path, 'utf8'));
    assert.equal(document.revision, 2);
    assert.equal(JSON.stringify(document).includes('apiKey'), false);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
test('broken document is preserved and does not become a host startup exception', async () => {
  const dir = await mkdtemp(join(import.meta.dirname, '.broken-'));
  try {
    const store = new ConfigStore(dir);
    await store.replace(defaultSettings(), 0);
    await writeFile(store.path, '{broken');
    const restarted = new ConfigStore(dir);
    assert.ok(restarted.error);
    await assert.rejects(restarted.replace(defaultSettings(), 0));
    assert.equal(await readFile(store.path, 'utf8'), '{broken');
  } finally { await rm(dir, { recursive: true, force: true }); }
});
