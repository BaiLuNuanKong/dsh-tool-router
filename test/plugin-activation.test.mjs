import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { Context, Service } from '@deepseek-ai/cordis';
import SkillRegistry from '@deepseek-ai/dsh-skill';
import SystemPrompt from '@deepseek-ai/dsh-system-prompt';
import TypertRegistry from '@deepseek-ai/dsh-typert-registry';
import { apply as applyRouter } from '../src/index.mjs';
import { LOAD_TOOL, SEARCH_TOOL } from '../src/engine.mjs';
import { installToolRuntime } from './runtime-host.mjs';

class Credentials extends Service {
  constructor(ctx) {
    super(ctx, 'credentials');
    this.values = new Map();
  }

  async describe(ref) {
    return { ref: String(ref), configured: this.values.has(String(ref)) };
  }

  async resolve(ref) {
    return this.values.has(String(ref)) ? { value: this.values.get(String(ref)) } : undefined;
  }

  async set(ref, value) {
    this.values.set(String(ref), value);
  }

  async unset(ref) {
    this.values.delete(String(ref));
  }
}

class ProfileContext extends Service {
  constructor(ctx, dir) {
    super(ctx, 'profileContext');
    this.dir = dir;
  }
}

test('the exported apply callback is directly mountable under Cordis', async () => {
  const root = new Context();
  const profileDir = await mkdtemp(join(import.meta.dirname, '..', '.activation-'));
  try {
    await root.plugin({
      name: 'runtime-system-prompt',
      inject: [],
      apply: ctx => {
        new SystemPrompt(ctx, {});
      },
    });
    await root.plugin({
      name: 'runtime-tool-host',
      inject: ['systemPrompt'],
      apply: async ctx => {
        await installToolRuntime(ctx);
        new Credentials(ctx);
        new ProfileContext(ctx, profileDir);
        new TypertRegistry(ctx);
        new SkillRegistry(ctx);
      },
    });

    await root.plugin({
      name: 'dsh-tool-router',
      inject: ['tools', 'systemPrompt', 'credentials', 'profileContext', 'typert', 'skills'],
      apply: applyRouter,
    });
    assert(root.tools.get(SEARCH_TOOL));
    assert(root.tools.get(LOAD_TOOL));
    assert(root.tools.get('skill_search'), 'the merged entry should register the native skill summary search hook');
    assert(root.get('toolRouter') instanceof Service);
    assert(root.get('toolRouter')?.controller);
    assert(root.get('skillRouter') instanceof Service);
    assert.equal(typeof root.get('skillRouter')?.invoke, 'function');
  } finally {
    await root.fiber.dispose?.();
    await rm(profileDir, { recursive: true, force: true });
  }
});
