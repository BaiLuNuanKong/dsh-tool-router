import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { Context, Service } from '@deepseek-ai/cordis';
import SystemPrompt from '@deepseek-ai/dsh-system-prompt';
import TypertRegistry from '@deepseek-ai/dsh-typert-registry';

import { defaultSettings, isCoreTool } from '../src/config.mjs';
import { LOAD_TOOL, RouterEngine, SEARCH_TOOL } from '../src/engine.mjs';
import { apply as applyRouter } from '../src/index.mjs';
import { createSkillRouterRemote } from '../src/remote.mjs';
import { SkillConfigStore, defaultSkillSettings } from '../src/skill-config.mjs';
import { TYPERT, TYPERT_REMOTE } from '../src/remote-schema.mjs';
import { installToolRuntime } from './runtime-host.mjs';

class Credentials extends Service {
  constructor(ctx) {
    super(ctx, 'credentials');
    this.values = new Map();
  }
  async describe(ref) { return { ref: String(ref), configured: this.values.has(String(ref)) }; }
  async resolve(ref) { return this.values.has(String(ref)) ? { value: this.values.get(String(ref)) } : undefined; }
  async set(ref, value) { this.values.set(String(ref), value); }
  async unset(ref) { this.values.delete(String(ref)); }
}

class ProfileContext extends Service {
  constructor(ctx, dir) {
    super(ctx, 'profileContext');
    this.dir = dir;
  }
}

class Skills extends Service {
  constructor(ctx) { super(ctx, 'skills'); }
  async snapshot({ cwd }) { return { skills: [], complete: true, cwd }; }
}

test('skill summaries are enabled by default and persist under skill-router storage', async () => {
  const profileDir = await mkdtemp(join(import.meta.dirname, '.merge-skill-config-'));
  try {
    const store = new SkillConfigStore(profileDir);
    assert.deepEqual(defaultSkillSettings(), { enabled: true, maxChars: 80, budget: 4096, pinnedSkills: [] });
    assert.deepEqual(store.get(), { revision: 0, settings: { enabled: true, maxChars: 80, budget: 4096, pinnedSkills: [] } });

    const saved = await store.replace({ enabled: true, pinnedSkills: [' review ', 'review', 'image-gen'] }, 0);
    assert.deepEqual(saved.settings, { ...defaultSkillSettings(), pinnedSkills: ['review', 'image-gen'] });
    const path = join(profileDir, 'storages', 'skill-router', 'settings.json');
    assert.deepEqual(JSON.parse(await readFile(path, 'utf8')), {
      revision: 1,
      settings: { ...defaultSkillSettings(), pinnedSkills: ['review', 'image-gen'] }
    });
  } finally {
    await rm(profileDir, { recursive: true, force: true });
  }
});

test('the shared tool policy keeps native skills and explicit core operations eager by default', () => {
  for (const name of [
    'skill', 'ops_bash', 'ops_read_files', 'ops_grep',
    'ops_glob', 'ops_inspect_local_file', 'working_directory'
  ]) assert.equal(isCoreTool(name), true, `${name} should be eager by default`);
});

test('an explicit disabled setting still hides an eager core tool', () => {
  const settings = defaultSettings();
  settings.presets.standard = { tools: { skill_search: { mode: 'disabled', aliases: [] } }, groups: [] };
  const tools = [
    { name: 'skill' },
    { name: 'skill_search' },
    { name: SEARCH_TOOL },
    { name: LOAD_TOOL }
  ];
  const engine = new RouterEngine({
    getSettings: () => settings,
    getCatalog: () => tools,
    getPreset: () => 'standard',
    getMode: () => 'native',
    getConflicts: () => []
  });
  const agent = {};
  engine.beginStep(agent);
  assert.deepEqual(engine.assemble(agent, tools).map(({ name }) => name), ['skill', SEARCH_TOOL, LOAD_TOOL]);
  assert.match(engine.guard(agent, 'skill_search'), /disabled/u);
});

test('a single 181 KiB tool loads over the default 128 KiB budget without returning its schema', () => {
  const targetBytes = 181 * 1024;
  const oversized = {
    name: 'large_schema_tool',
    description: 'Large tool schema fixture',
    parameters: { type: 'object', properties: { payload: { type: 'string', description: '' } } }
  };
  const baseBytes = Buffer.byteLength(JSON.stringify({
    name: oversized.name,
    description: oversized.description,
    parameters: oversized.parameters
  }), 'utf8');
  oversized.parameters.properties.payload.description = 'x'.repeat(targetBytes - baseBytes);
  const serializedSchema = JSON.stringify({
    name: oversized.name,
    description: oversized.description,
    parameters: oversized.parameters
  });
  assert.equal(Buffer.byteLength(serializedSchema, 'utf8'), targetBytes);

  const search = { name: SEARCH_TOOL, description: '', parameters: { type: 'object', properties: {} } };
  const load = { name: LOAD_TOOL, description: '', parameters: { type: 'object', properties: {} } };
  const catalog = [oversized, search, load];
  const settings = defaultSettings();
  assert.equal(settings.budgetBytes, 128 * 1024);
  const engine = new RouterEngine({
    getSettings: () => settings,
    getCatalog: () => catalog,
    getPreset: () => 'standard',
    getMode: () => 'native',
    getConflicts: () => []
  });
  const agent = { id: 'single-oversize-tool' };

  engine.beginStep(agent);
  assert.equal(engine.assemble(agent, catalog).some(({ name }) => name === oversized.name), false);
  const result = engine.load(agent, { name: oversized.name });
  assert.equal(result.status, 'loaded');
  assert.equal(result.bytes, targetBytes);
  assert.equal(result.oversize, true);
  const resultJSON = JSON.stringify(result);
  assert.ok(resultJSON.length < 512);
  assert.equal(resultJSON.includes('parameters'), false);
  assert.equal(resultJSON.includes(oversized.parameters.properties.payload.description), false);

  engine.markNextStep(agent);
  const nextAssembly = engine.assemble(agent, catalog);
  assert.deepEqual(nextAssembly.find(({ name }) => name === oversized.name), oversized);
});

test('the combined remote contract exposes both owner namespaces under one package', () => {
  assert.equal(TYPERT_REMOTE.package, 'dsh-tool-router');
  assert.equal(TYPERT.package, 'dsh-tool-router');
  assert.deepEqual(TYPERT_REMOTE.descriptors.map(({ id, service, namespace, method, parameters }) => ({
    id, service, namespace, method, parameters: parameters.map(({ name }) => name)
  })), [
    {
      id: 'dsh-tool-router#toolRouter/invoke', service: 'toolRouter', namespace: 'toolRouter',
      method: 'invoke', parameters: ['method', 'payload']
    },
    {
      id: 'dsh-tool-router#skillRouter/invoke', service: 'skillRouter', namespace: 'skillRouter',
      method: 'invoke', parameters: ['method', 'payloadJSON']
    }
  ]);
  assert.deepEqual(TYPERT.invocations.map(({ id }) => id), TYPERT_REMOTE.descriptors.map(({ id }) => id));
});

test('one Cordis entry mounts both router services without a separate skill search tool', async () => {
  const root = new Context();
  const profileDir = await mkdtemp(join(import.meta.dirname, '.merge-activation-'));
  try {
    await root.plugin({
      name: 'runtime-system-prompt',
      inject: [],
      apply: (ctx) => { new SystemPrompt(ctx, {}); }
    });
    await root.plugin({
      name: 'runtime-tool-host',
      inject: ['systemPrompt'],
      apply: async (ctx) => {
        await installToolRuntime(ctx);
        new Credentials(ctx);
        new ProfileContext(ctx, profileDir);
        new Skills(ctx);
        new TypertRegistry(ctx);
      }
    });
    await root.plugin({
      name: 'dsh-tool-router',
      inject: ['tools', 'systemPrompt', 'credentials', 'profileContext', 'typert', 'skills'],
      apply: applyRouter
    });

    assert(root.tools.get(SEARCH_TOOL));
    assert(root.tools.get(LOAD_TOOL));
    assert.equal(root.tools.get('skill_search'), undefined);
    assert(root.get('toolRouter') instanceof Service);
    assert(root.get('toolRouter')?.controller);
    assert(root.get('skillRouter') instanceof Service);
    assert(root.get('skillRouter')?.controller);
  } finally {
    await root.fiber.dispose?.();
    await rm(profileDir, { recursive: true, force: true });
  }
});

test('owner skill remote preserves the stable revision-conflict code', async () => {
  const root = new Context();
  new SystemPrompt(root, {});
  await installToolRuntime(root);
  new Credentials(root);
  root.accessor('invocation', {
    get: () => ({ peer: { principal: { kind: 'owner' } } })
  });
  const remote = createSkillRouterRemote(root, {
    async invoke() {
      const error = new Error('Skill router settings changed; reload before saving.');
      error.code = 'REVISION_CONFLICT';
      throw error;
    }
  });
  try {
    await assert.rejects(remote.invoke('save', JSON.stringify({})), (error) => {
      assert.equal(error.code, 'REVISION_CONFLICT');
      return true;
    });
  } finally {
    await root.fiber.dispose?.();
  }
});
