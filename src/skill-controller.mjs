import { SkillConfigStore, normalizeSkillSettings } from './skill-config.mjs';
import { SkillRouterEngine } from './skill-engine.mjs';

const KNOWN_CATALOG_CONTROLLERS = new Set([
  'dsh-skill-loader',
  'skill-loader',
  'dsh-skill-catalog',
  'skill-catalog',
  'dsh-tool-skill-catalog',
  'dsh-skill-catalog-controller'
]);

function currentAgents(ctx) {
  try {
    const agents = ctx.get('agents')?.list?.();
    return Array.isArray(agents) ? agents.filter((agent) => typeof agent?.id === 'string') : [];
  } catch {
    return [];
  }
}

function sessionLabel(agent) {
  const id = agent.id;
  const preset = agent.session?.header?.agentPreset;
  return typeof preset === 'string' && preset ? `${preset} · ${id}` : id;
}

function sessionCwd(agent) {
  const cwd = agent?.session?.header?.cwd;
  return typeof cwd === 'string' && cwd ? cwd : undefined;
}

function isAbortError(error, signal) {
  return Boolean(signal?.aborted || error?.name === 'AbortError' || error?.code === 'ABORT_ERR');
}

async function resolveCwd(ctx, agent, signal) {
  const workingDirectory = ctx.get('workingDirectory');
  const ensure = workingDirectory?.ensure;
  if (typeof ensure === 'function') return ensure.call(workingDirectory, agent, signal);
  return sessionCwd(agent);
}

function activeCatalogConflict(ctx) {
  let entries;
  try {
    entries = ctx.get('loader')?.entries?.() ?? [];
  } catch {
    return true;
  }
  for (const entry of entries) {
    const name = String(entry?.options?.name ?? entry?.name ?? '').toLowerCase();
    const id = String(entry?.options?.id ?? entry?.id ?? '').toLowerCase();
    const key = name === 'dsh-tool-router' || id === 'dsh-tool-router' ? '' : name;
    const idKey = id === 'dsh-tool-router' ? '' : id;
    if (entry?.fiber?.state === 2 && (KNOWN_CATALOG_CONTROLLERS.has(key) || KNOWN_CATALOG_CONTROLLERS.has(idKey))) return true;
  }
  return false;
}

function emptyInspection(reason = 'no-session') {
  return {
    skills: [],
    status: { active: false, reason, pendingRefresh: false },
    metrics: { skillCount: 0, metadataBytes: 0, baselineBytes: 0, visibleBytes: 0, overBudget: false }
  };
}

function publicSkill(skill) {
  return {
    name: skill.name,
    description: typeof skill.description === 'string' ? skill.description : '',
    whenToUse: typeof skill.whenToUse === 'string' ? skill.whenToUse : '',
    invocation: { modelInvocable: skill.invocation?.modelInvocable === true }
  };
}

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function validatePayload(method, payload) {
  if (method === 'snapshot') {
    if (payload.sessionId !== undefined && typeof payload.sessionId !== 'string') {
      const error = new Error('Invalid skill router session selection.');
      error.code = 'INVALID_ARGUMENT';
      throw error;
    }
    return;
  }
  if (method === 'save') {
    if (!isRecord(payload.settings) || typeof payload.settings.enabled !== 'boolean'
      || !Array.isArray(payload.settings.pinnedSkills)
      || !payload.settings.pinnedSkills.every((name) => typeof name === 'string')
      || !Number.isInteger(payload.expectedRevision) || payload.expectedRevision < 0
      || payload.sessionId !== undefined && typeof payload.sessionId !== 'string') {
      const error = new Error('Invalid skill router settings.');
      error.code = 'INVALID_ARGUMENT';
      throw error;
    }
    normalizeSkillSettings(payload.settings);
    return;
  }
  const error = new Error('Unknown skill router management method.');
  error.code = 'INVALID_ARGUMENT';
  throw error;
}

export class SkillRouterController {
  constructor(ctx, profileDir, { store } = {}) {
    this.ctx = ctx;
    this.store = store ?? new SkillConfigStore(profileDir);
    this.runtimeConflicts = [];
    this.engine = new SkillRouterEngine({
      getSettings: () => this.store.settings,
      getSnapshot: async (agent, signal) => {
        let cwd, host;
        try {
          const target = ctx.get('workingDirectory')?.host?.(agent.session);
          host = target?.id;
          cwd = target ? target.cwd : await resolveCwd(ctx, agent, signal);
        } catch (error) {
          if (isAbortError(error, signal)) throw error;
          return { cwd: undefined, unavailable: true };
        }
        const registry = agent?.ctx?.get?.('skills');
        if (!registry || typeof registry.snapshot !== 'function') return { skills: [], complete: false, cwd };
        try {
          // A PTC root exposes only run_code. A restricted Native root can
          // still receive rc.4 catalog drafts without a callable skill tool.
          if (!ctx.tools.get('skill', agent) && !ctx.tools.get('run_code', agent)) {
            return { cwd, unavailable: true };
          }
          const snapshot = await registry.snapshot({ cwd, host, scope: agent, signal });
          return { ...snapshot, cwd, host };
        } catch (error) {
          if (isAbortError(error, signal)) throw error;
          return { cwd, unavailable: true };
        }
      },
      getConfigError: () => Boolean(this.store.error),
      getConflicts: () => {
        const conflicts = [...this.runtimeConflicts];
        if (activeCatalogConflict(ctx)) conflicts.push('catalog-controller');
        return conflicts;
      }
    });
  }

  async snapshot(payload = {}, signal) {
    const agents = currentAgents(this.ctx);
    const sessions = agents.map((agent) => ({ id: agent.id, label: sessionLabel(agent) }));
    const selectedSessionId = payload.sessionId === undefined ? agents[0]?.id ?? '' : payload.sessionId;
    const agent = agents.find((candidate) => candidate.id === selectedSessionId);
    const persisted = this.store.get();
    if (!agent) {
      return {
        revision: persisted.revision,
        settings: persisted.settings,
        sessions,
        selectedSessionId: '',
        ...emptyInspection(this.store.error ? 'config-error' : 'no-session')
      };
    }

    const inspected = await this.engine.inspect(agent, { signal });
    return {
      revision: persisted.revision,
      settings: persisted.settings,
      sessions,
      selectedSessionId: agent.id,
      skills: inspected.skills.map(publicSkill),
      status: inspected.status,
      metrics: inspected.metrics
    };
  }

  async invoke(method, payload = {}, signal) {
    if (!isRecord(payload)) throw new Error('Management arguments must be a JSON object.');
    validatePayload(method, payload);
    signal?.throwIfAborted();
    if (method === 'snapshot') return this.snapshot(payload, signal);

    await this.store.replace(payload.settings, payload.expectedRevision);
    signal?.throwIfAborted();
    return this.snapshot(payload, signal);
  }

  disposeAgent(agent) {
    this.engine.disposeAgent(agent);
  }
}
