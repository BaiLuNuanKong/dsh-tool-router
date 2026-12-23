import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { SkillConfigStore } from '../src/skill-config.mjs';
import { ConfigStore } from '../src/config.mjs';
import { runInNewContext } from 'node:vm';
import { Context, Service } from '@deepseek-ai/cordis';
import { apply as applyRemote } from '@deepseek-ai/dsh-api-gateway/client';
import TypertRegistry from '@deepseek-ai/dsh-typert-registry';
import React from 'react';
import { createManagementApi } from '../src/client-api.mjs';

let createSkillManagementApi;
try {
  ({ createSkillManagementApi } = await import('../src/skill-client-api.mjs'));
} catch (error) {
  if (error?.code !== 'ERR_MODULE_NOT_FOUND') throw error;
}

async function loadPackedClient() {
  let client;
  runInNewContext(await readFile(new URL('../dist/client.js', import.meta.url), 'utf8'), {
    window: { __ModuleLoader__: { load: ({ factory }) => {
      client = factory(name => {
        if (name === 'react') return React;
        if (name === '@deepseek-ai/dsh-client-ui-primitives') return {};
        throw new Error(`Unexpected external ${name}`);
      });
    } } },
  });
  return client;
}

async function createHarness({ failRegistration = false, hasSettingsSection = true } = {}) {
  const root = new Context();
  const registered = new Map();
  const calls = [];
  await root.plugin({ apply(ctx) {
    new TypertRegistry(ctx);
    class Connection extends Service {
      constructor() {
        super(ctx, 'connection');
        this.interactions = 'none';
        this.rpc = {
          open() {},
          async call(...args) {
            calls.push(args);
            return args[1] === 'skillRouter/invoke'
              ? { ok: true, value: '{"revision":2,"settings":{"enabled":true,"pinnedSkills":["review"]}}' }
              : { ok: true, value: '{"revision":1}' };
          },
        };
      }
    }
    class Slots extends Service {
      constructor() { super(ctx, 'slots'); }
      inject(key, callback) {
        if (key === 'settings.section' && !hasSettingsSection) return () => {};
        return this.ctx.effect(callback, `fixture slots.inject(${key})`);
      }
      register(options, Page) {
        if (failRegistration) {
          assert.equal(typeof root.get('remote.skillRouter')?.invoke, 'function', 'both namespaces must mount before page registration');
          throw new Error('slot registration failed');
        }
        const value = { options, Page };
        registered.set(options.name, value);
        return () => { if (registered.get(options.name) === value) registered.delete(options.name); };
      }
    }
    new Connection();
    new Slots();
  } });
  await root.plugin({ inject: ['typert', 'connection'], apply: applyRemote });
  return { root, calls, registered };
}

test('packed client mounts both management namespaces and shares the page between two entrances', { timeout: 5000 }, async () => {
  const client = await loadPackedClient();
  assert.equal(typeof client?.apply, 'function', 'build should expose a Cordis client plugin');
  const harness = await createHarness();
  const { root, calls } = harness;
  try {
    assert.equal(root.get('remote.toolRouter'), undefined);
    assert.equal(root.get('remote.skillRouter'), undefined);

    const pluginFiber = root.plugin(client);
    await pluginFiber;
    const pluginSettings = harness.registered.get('plugins.bundle.config');
    const settingsSection = harness.registered.get('settings.section');
    assert.equal(pluginSettings?.options.key, 'dsh-tool-router');
    assert.equal(pluginSettings?.options.id, 'dsh-tool-router');
    assert.equal(typeof pluginSettings?.Page, 'function');
    assert.equal(settingsSection?.options.id, 'dsh-tool-router');
    assert.equal(settingsSection?.options.label, '工具与技能路由');
    assert.equal(settingsSection?.Page, pluginSettings.Page);
    assert.equal(typeof root.get('remote.toolRouter')?.invoke, 'function');
    assert.equal(typeof root.get('remote.skillRouter')?.invoke, 'function');

    const signal = new AbortController().signal;
    const consumer = root.inject(['remote', 'remote.toolRouter', 'remote.skillRouter'], async ctx => {
      assert.deepEqual(await createManagementApi(ctx.remote)('snapshot', { presetId: 'standard' }, signal), { revision: 1 });
      assert.deepEqual(await createSkillManagementApi(ctx.remote)('snapshot', { sessionId: 'session-9' }, signal), {
        revision: 2,
        settings: { enabled: true, pinnedSkills: ['review'] },
      });
    });
    await consumer;

    assert.equal(calls.length, 2);
    assert.equal(calls[0][1], 'toolRouter/invoke');
    assert.equal(calls[0][2].args.payload, '{"presetId":"standard"}');
    assert.equal(calls[1][1], 'skillRouter/invoke');
    assert.equal(calls[1][2].args.payloadJSON, '{"sessionId":"session-9"}');

    await consumer.dispose();
    await pluginFiber.dispose();
    assert.equal(harness.registered.size, 0);
    assert.equal(root.get('remote.toolRouter'), undefined);
    assert.equal(root.get('remote.skillRouter'), undefined);
  } finally {
    await root.fiber.dispose();
  }
});

test('without settings navigation the packed client still registers the Plugins entry', { timeout: 5000 }, async () => {
  const client = await loadPackedClient();
  const { root, registered } = await createHarness({ hasSettingsSection: false });
  try {
    await root.plugin(client);
    assert.deepEqual([...registered.keys()], ['plugins.bundle.config']);
    assert.equal(typeof root.get('remote.toolRouter')?.invoke, 'function');
    assert.equal(typeof root.get('remote.skillRouter')?.invoke, 'function');
  } finally {
    await root.fiber.dispose();
  }
});

test('packed client removes both namespaces when the shared page slot fails to register', { timeout: 5000 }, async () => {
  const client = await loadPackedClient();
  const { root } = await createHarness({ failRegistration: true });
  try {
    await assert.rejects(async () => await root.plugin(client), /slot registration failed/);
    assert.equal(root.get('remote.toolRouter'), undefined);
    assert.equal(root.get('remote.skillRouter'), undefined);
  } finally {
    await root.fiber.dispose();
  }
});

test('two clients read each other’s saved routing settings and reject stale revisions', async t => {
  const dir = await mkdtemp(join(import.meta.dirname, '.clients-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const tools = new ConfigStore(dir);
  const skills = new SkillConfigStore(dir);
  const bind = store => ({
    async invoke(method, payload) {
      const { settings, expectedRevision } = JSON.parse(payload);
      if (method === 'save') await store.replace(settings, expectedRevision);
      return { ok: true, value: JSON.stringify({ revision: store.revision, settings: store.settings }) };
    }
  });
  const remote = { toolRouter: bind(tools), skillRouter: bind(skills) };
  for (const [create, patch] of [
    [createManagementApi, { routingEnabled: false }],
    [createSkillManagementApi, { enabled: false, maxChars: 28, budget: 880, pinnedSkills: ['审阅'] }],
  ]) {
    const first = create(remote);
    const second = create(remote);
    const { revision, settings } = await first('snapshot');
    const update = { expectedRevision: revision, settings: { ...settings, ...patch } };
    await second('save', update);
    assert.deepEqual(await first('snapshot'), { revision: revision + 1, settings: update.settings });
    await assert.rejects(first('save', update), /修改|changed/);
  }
});
