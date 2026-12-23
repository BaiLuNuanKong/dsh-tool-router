import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { dirname, isAbsolute, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Context, Service } from '@deepseek-ai/cordis';
import AgentRegistry from '@deepseek-ai/dsh-agent';
import AgentLoop from '@deepseek-ai/dsh-agent-loop';
import LlmRuntime, { LlmAdapter, createUserMessage } from '@deepseek-ai/dsh-llm';
import { SessionId } from '@deepseek-ai/dsh-session';
import SessionDataService from '@deepseek-ai/dsh-session-data-persisted';
import SessionStore from '@deepseek-ai/dsh-session-store';
import * as JsonlSessionPersistence from '@deepseek-ai/dsh-session-persistence-jsonl';
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection';
import SkillRegistry from '@deepseek-ai/dsh-skill';
import { apply as applyNativeSkill, inject as nativeSkillInject, name as nativeSkillName } from '@deepseek-ai/dsh-tool-skill';
import TypertRegistry from '@deepseek-ai/dsh-typert-registry';
import SystemPrompt from '@deepseek-ai/dsh-system-prompt';
import WorkingDirectory from '@deepseek-ai/dsh-working-directory';
import { installToolRuntime } from './runtime-host.mjs';

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
let nextAgentId = 0;

class FixtureProfileContext extends Service {
  constructor(ctx, dir) {
    super(ctx, 'profileContext');
    this.dir = dir;
  }
}

export function fixturePlugin(name, inject, apply, Config) {
  return { name, inject, apply, ...(Config === undefined ? {} : { Config }) };
}

export function makeFixtureSkill({
  name,
  description = `Fixture skill ${name}`,
  whenToUse,
  content = `Fixture body for ${name}`,
  modelInvocable = true,
  userInvocable = true,
  source = 'user-dsh',
  provider,
  rank = 100,
}) {
  if (!provider) throw new TypeError('makeFixtureSkill requires a provider name');
  return {
    name,
    description,
    ...(whenToUse === undefined ? {} : { whenToUse }),
    invocation: { modelInvocable, userInvocable },
    source,
    provider,
    rank,
    content,
  };
}

export function installFixtureProvider(ctx, { name, skills, include = () => true, onList, onGet }) {
  return ctx.skills.registerProvider(() => ({
    name,
    async list(options) {
      onList?.({ provider: name, cwd: options.cwd, scope: options.scope, signal: options.signal });
      return {
        candidates: skills
          .filter(skill => include(skill, options))
          .map(({ content, rank, ...summary }) => ({ ...summary, rank, locator: { content, ...summary } })),
        complete: true,
      };
    },
    async get(candidate, options) {
      onGet?.({ provider: name, name: candidate.name, cwd: options.cwd, scope: options.scope, signal: options.signal });
      return candidate.locator;
    },
  }));
}

export class DeterministicAdapter extends LlmAdapter {
  requests = [];

  constructor(respond) {
    super();
    if (typeof respond !== 'function') throw new TypeError('DeterministicAdapter requires a response function');
    this.respond = respond;
  }

  async *stream(options) {
    this.requests.push(options);
    const response = await this.respond(options, this.requests.length);
    if (response?.toolCall !== undefined) {
      const { name, args } = response.toolCall;
      yield { type: 'block-start', index: 0, blockType: 'tool-call' };
      yield {
        type: 'tool-call-delta',
        index: 0,
        id: `fixture-call-${this.requests.length}`,
        name,
        argumentsDelta: JSON.stringify(args),
      };
      yield { type: 'finish', reason: { kind: 'tool-calls' } };
      return;
    }
    yield { type: 'block-start', index: 0, blockType: 'text' };
    yield { type: 'text-delta', index: 0, text: response?.text ?? 'fixture complete' };
    yield { type: 'finish', reason: { kind: 'stop' } };
  }
}

export async function createRuntimeHarness({
  respond = () => ({ text: 'fixture complete' }),
  withNativeSkill = true,
  localFileSystem = false,
  router = false,
  routerOrder = 'native-first',
  routerConfig = {},
  configureRouter,
  beforeMount,
  extraPlugins = [],
  persistenceRoot,
  profileDir: profileDirOverride,
} = {}) {
  if (!['native-first', 'router-first'].includes(routerOrder)) throw new TypeError(`unknown router order: ${routerOrder}`);

  const runtimeParent = resolve(projectRoot, '.runtime');
  await mkdir(runtimeParent, { recursive: true });
  const runtimeRoot = await mkdtemp(resolve(runtimeParent, 'skill-router-'));
  const profileDir = profileDirOverride === undefined ? resolve(runtimeRoot, 'profile') : resolve(profileDirOverride);
  const resolvedProfile = resolve(projectRoot);
  if (!profileDir.startsWith(`${resolvedProfile}${sep}`)) throw new Error(`refusing to use fixture profile outside project: ${profileDir}`);
  await mkdir(profileDir, { recursive: true });
  const resolvedPersistenceRoot = typeof persistenceRoot === 'function'
    ? resolve(persistenceRoot(runtimeRoot))
    : persistenceRoot === undefined ? undefined : resolve(persistenceRoot);
  if (resolvedPersistenceRoot !== undefined && !resolvedPersistenceRoot.startsWith(`${resolvedProfile}${sep}`)) {
    throw new Error(`refusing to use fixture persistence outside project: ${resolvedPersistenceRoot}`);
  }
  const root = new Context();
  const handles = [];
  const adapter = new DeterministicAdapter(respond);
  let closed = false;
  let runtimeRootRemoved = false;
  let invocation = { peer: { principal: { kind: 'owner' } } };

  const dispose = async ({ preserveRuntimeRoot = false } = {}) => {
    if (!closed) {
      closed = true;
      for (const handle of handles.toReversed()) {
        try { await handle.dispose(); } catch { /* Root teardown remains authoritative. */ }
      }
      await root.fiber.dispose();
    }
    if (!preserveRuntimeRoot && !runtimeRootRemoved) {
      const resolvedRoot = resolve(projectRoot);
      const resolvedTarget = resolve(runtimeRoot);
      if (!resolvedTarget.startsWith(`${resolvedRoot}${sep}`)) throw new Error(`refusing to remove fixture path outside project: ${resolvedTarget}`);
      await rm(resolvedTarget, { recursive: true, force: true });
      runtimeRootRemoved = true;
    }
  };

  try {
    // Typert protocol installs an invocation accessor when its first remote
    // service is bound. Declare the fixture first so its getter can model the
    // owner principal while still using Cordis's real accessor semantics.
    await root.plugin(fixturePlugin('skill-router-fixture-profile', [], ctx => {
      new FixtureProfileContext(ctx, profileDir);
      root.reflect.accessor('invocation', { get: () => invocation });
      ctx.provide('credentials', {
        async resolve() { return undefined; },
        async describe() { return { configured: false }; },
        async set() { throw new Error('fixture credentials are read-only'); },
        async unset() { return undefined; },
      });
    }));
    await root.plugin(SessionDataService);
    await root.plugin(SessionStore);
    await root.plugin(SessionProjectionRegistry);
    if (resolvedPersistenceRoot) {
      await mkdir(resolvedPersistenceRoot, { recursive: true });
      await root.plugin(fixturePlugin(
        JsonlSessionPersistence.name,
        [],
        JsonlSessionPersistence.apply,
        JsonlSessionPersistence.Config
      ), { root: resolvedPersistenceRoot, compression: 'none' });
    }
    await root.plugin(SystemPrompt);
    await root.plugin(LlmRuntime);
    await installToolRuntime(root);
    await root.plugin(AgentRegistry);
    await root.plugin(SkillRegistry);
    await root.plugin(TypertRegistry);
    if (localFileSystem) {
      const { default: LocalFileSystem } = await import('@deepseek-ai/dsh-fs-local');
      await root.plugin(LocalFileSystem, { cwd: runtimeRoot });
    } else {
      await root.plugin(fixturePlugin('skill-router-fixture-fs', [], ctx => {
        ctx.provide('fs', {
          async resolve(path, options = {}) {
            const base = options.cwd ?? process.cwd();
            return resolve(base, path);
          },
          async stat(path) {
            return { type: isAbsolute(path) ? 'directory' : 'file' };
          },
          processPath(path) { return resolve(path); },
        });
      }));
    }
    await root.plugin(WorkingDirectory, { defaultDirectory: process.cwd() });
    await root.plugin(AgentLoop);
    await root.plugin(fixturePlugin('skill-router-fixture-llm', ['llm'], ctx => {
      ctx.llm.registerAdapter(['skill-router-fixture'], adapter);
    }));

    const mountRouter = async () => {
      const { apply, inject, name, Config } = await import('../src/index.mjs');
      await root.plugin(fixturePlugin(name, inject, apply, Config), routerConfig);
    };
    const mountExtras = async (order) => {
      for (const extra of extraPlugins) {
        if (extra.order !== order) continue;
        const plugin = extra.plugin;
        if (!plugin?.name || typeof plugin.apply !== 'function') throw new TypeError('extra plugin requires name and apply exports');
        await root.plugin(fixturePlugin(plugin.name, plugin.inject ?? [], plugin.apply, plugin.Config), extra.config);
      }
    };
    const mountNativeSkill = async () => {
      if (withNativeSkill) await root.plugin(fixturePlugin(nativeSkillName, nativeSkillInject, applyNativeSkill));
    };

    await beforeMount?.({ root, profileDir, runtimeRoot });
    if (routerOrder === 'router-first') {
      await mountExtras('before-router');
      if (router) await mountRouter();
      await mountExtras('after-router');
      await mountNativeSkill();
    } else {
      await mountNativeSkill();
      await mountExtras('before-router');
      if (router) await mountRouter();
      await mountExtras('after-router');
    }
    await configureRouter?.(root.get('skillRouter'), root);

    return {
      root,
      adapter,
      runtimeRoot,
      profileDir,
      runtimeRoot,
      async createAgent({ id, parentAgent, cwd = process.cwd(), setup, seed, inheritedEventCount, sessionMeta = {} } = {}) {
        const agentId = id ?? `skill-router-fixture-agent-${++nextAgentId}`;
        const handle = await root.agents.create({
          sessionId: SessionId(agentId),
          agentOptions: { provider: 'skill-router-fixture', model: 'deterministic-fixture' },
          meta: { cwd, ...sessionMeta },
          ...(parentAgent === undefined ? {} : { parentAgent }),
          ...(setup === undefined ? {} : { setup }),
          ...(seed === undefined ? {} : { seed }),
          ...(inheritedEventCount === undefined ? {} : { inheritedEventCount }),
        });
        handles.push(handle);
        return handle.agent;
      },
      async resumeAgent(sessionId, { setup } = {}) {
        const handle = await root.agents.resume({
          resumeSessionId: SessionId(sessionId),
          agentOptions: { provider: 'skill-router-fixture', model: 'deterministic-fixture' },
          ...(setup === undefined ? {} : { setup }),
        });
        handles.push(handle);
        return handle.agent;
      },
      async close(options) { await dispose(options); },
    };
  } catch (error) {
    await dispose();
    throw error;
  }
}

export function userMessage(text) {
  return createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } });
}

export async function saveRouterSettings(root, settings, { expectedRevision = 0, sessionId } = {}) {
  const service = root.get('skillRouter');
  if (!service) throw new Error('skillRouter service is not mounted');
  const input = { settings, expectedRevision, ...(sessionId === undefined ? {} : { sessionId }) };
  const result = await service.invoke('save', JSON.stringify(input));
  return typeof result === 'string' ? JSON.parse(result) : result;
}
