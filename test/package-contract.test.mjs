import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { evaluatePluginCompatibility } from '@deepseek-ai/dsh-app-boot';

const manifest = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
const DSH_RANGE = '>=0.3.0-rc.4 <0.4.0-0';
const CORDIS_RANGE = '>=4.2.1 <5.0.0-0';
const DSH_DEV_VERSION = '0.3.0-rc.4';
const CORDIS_DEV_VERSION = '4.2.1';

test('manifest ranges pass candidate versions at the native DSH compatibility gate', () => {
  assert.equal(evaluatePluginCompatibility(manifest, {}, '0.3.0-rc.4'), undefined);
  assert.equal(manifest.name, 'dsh-tool-router');
  assert.equal(manifest.version, '0.3.2');
  assert.equal(manifest.engines.dsh, DSH_RANGE);
  assert.equal(manifest.peerDependencies['@deepseek-ai/cordis'], CORDIS_RANGE);
  assert.equal(manifest.devDependencies['@deepseek-ai/cordis'], CORDIS_DEV_VERSION);
  // These are native gate checks only; future versions are not runtime-tested here.
  for (const version of ['0.3.0', '0.3.9']) {
    assert.equal(evaluatePluginCompatibility(manifest, {}, version), undefined, version);
  }
  for (const version of ['0.2.1-rc.2', '0.3.0-rc.3', '0.4.0']) {
    assert.ok(evaluatePluginCompatibility(manifest, {}, version), version);
  }
  for (const [name, version] of Object.entries(manifest.peerDependencies)) {
    if (name.startsWith('@deepseek-ai/dsh')) assert.equal(version, DSH_RANGE, name);
  }
  for (const [name, version] of Object.entries(manifest.devDependencies)) {
    if (name.startsWith('@deepseek-ai/dsh')) assert.equal(version, DSH_DEV_VERSION, name);
  }
});

test('malformed compatibility requirements and runtime versions are rejected', () => {
  const malformedRange = evaluatePluginCompatibility({
    ...manifest,
    engines: { ...manifest.engines, dsh: 'not a semver range' },
  }, {}, '0.3.0-rc.4');
  assert.deepEqual(malformedRange.requirements, { 'engines.dsh': 'not a semver range' });
  assert.throws(() => evaluatePluginCompatibility(manifest, {}, 'not-a-version'), /Invalid dsh runtime version/);
});

test('the old installed version is rejected by the same rc.4 host gate', () => {
  const issue = evaluatePluginCompatibility({
    name: 'dsh-tool-router', version: '0.1.5', engines: { dsh: '0.2.1-rc.2' },
  }, {}, '0.3.0-rc.4');
  assert.equal(issue.exempted, false);
  assert.deepEqual(issue.requirements, { 'engines.dsh': '0.2.1-rc.2' });
});
