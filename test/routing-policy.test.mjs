import test from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { decideRoutes } from '../src/routing-policy.mjs';
import { detectSkillHub, detectToolHub } from '../src/routing-facts.mjs';

test('each route depends only on its own facts', () => {
  const route = overrides => {
    const { skills, tools } = decideRoutes({
      skillsEnabled: true, toolsEnabled: true, native: true,
      skillHub: 'absent', toolHub: 'absent', ...overrides
    });
    return [skills, tools];
  };
  assert.deepEqual(route({ toolHub: 'unknown' }), ['compact', 'local']);
  const hubs = ['active', 'absent'];
  const pairs = hubs.flatMap(skillHub => hubs.map(toolHub => route({ skillHub, toolHub })));
  assert.deepEqual(pairs, [['magpie','local'],['magpie','local'],['compact','local'],['compact','local']]);
  for (const option of [{ skillsEnabled: false }, { skillConflict: true }, { skillHub: 'unknown' }])
    assert.deepEqual(route(option), ['native', 'local']);
  for (const option of [{ toolsEnabled: false }, { toolConflict: true }, { native: false }])
    assert.deepEqual(route(option), ['compact', 'native']);
});

test('skill provenance follows real paths and excludes shortcuts', async () => {
  const routerRoot = resolve('skill-router');
  const target = resolve(routerRoot, 'abcdef123456/SKILL.md');
  const alias = resolve('renamed/SKILL.md');
  const options = { routerRoot, realpath: path => path === alias ? target : path };
  const check = skill => detectSkillHub([skill], options);
  assert.equal(await check({ path: alias, name: 'renamed' }), 'active');
  assert.equal(await check({ path: alias, disableModelInvocation: true }), 'absent');
  assert.equal(await check({ path: resolve('skill-router-other/abcdef123456/SKILL.md'), name: 'magpie' }), 'absent');
  assert.equal(await check({ path: resolve(routerRoot, 'abcdef123456-slash/name/SKILL.md') }), 'absent');
  assert.equal(await detectSkillHub(null, options), 'unknown');
  assert.equal(await detectSkillHub([{ path: alias }], { routerRoot, realpath() { throw Error(); } }), 'unknown');
});

test('tool provenance requires a live pair owned by one instance', () => {
  const splitPair = [{ name: 'renamed1' }, { name: 'renamed2' }];
  const tools = [[splitPair[0], 'find_tools'], [splitPair[1], 'call_tool']];
  const instance = entries => ({ trusted: true, connected: true, tools: new Map(entries) });
  const evidence = { complete: true, instances: tools.map(entry => instance([entry])) };
  assert.equal(detectToolHub(splitPair, evidence), 'unknown');
  const hub = instance(tools);
  evidence.instances = [hub];
  const detect = () => detectToolHub(splitPair, evidence);
  assert.equal(detect(), 'active');
  hub.connected = false;
  assert.equal(detect(), 'unknown');
  hub.connected = true;
  assert.equal(detect(), 'active');
  assert.equal(detectToolHub(splitPair.map(d => ({ ...d })), evidence), 'unknown');
  hub.registers = () => false;
  assert.equal(detect(), 'unknown');
  hub.registers = () => true;
  hub.trusted = false;
  assert.equal(detect(), 'unknown');
  evidence.instances = [];
  assert.equal(detect(), 'absent');
  evidence.complete = false;
  assert.equal(detect(), 'unknown');
});

test('unknown router roots report an opaque reason without disclosing paths', async () => {
  const skill = { path: resolve('normal/SKILL.md') };
  for (const routerRoot of ['relative', resolve('router')]) {
    const issues = [];
    const hub = await detectSkillHub([skill], { routerRoot, realpath: () => 'not-absolute',
      onUnknown: (row, reason) => issues.push([row, reason]) });
    assert.equal(hub, 'unknown');
    assert.deepEqual(issues, [[undefined, 'routerRoot']]);
  }
});
