import { SkillConfigStore, normalizeSkillSettings } from './skill-config.mjs';
import { SkillRouterEngine } from './skill-engine.mjs';
import { presentationModeTracker } from './presentation-mode.mjs';

const SEARCH_OUTPUT = {
  type: 'object',
  additionalProperties: false,
  properties: {
    results: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          name: { type: 'string' },
          description: { type: 'string' }
        },
        required: ['name', 'description']
      },
    },
    nextCursor: { oneOf: [{ type: 'string' }, { type: 'null' }] },
    status: {
      type: 'string',
      enum: ['ok', 'incomplete', 'unavailable', 'stale_cursor', 'invalid_cursor']
    }
  },
  required: ['results', 'nextCursor', 'status']
};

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
    status: { active: false, reason },
    metrics: { skillCount: 0, metadataBytes: 0, baselineBytes: 0, visibleBytes: 0 }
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

function searchTool(controller) {
  return {
    name: 'skill_search',
    description: 'Search model-invocable skill metadata by local lexical keyword matching, not translation or semantic search. At each new task or clear task shift, search with short capability keywords. If no result fits, reformulate, expand abbreviations, try translated keywords, then browse with an empty query and paginate. Returns candidates only; load a result with native skill. If the user names a skill, load it directly without searching. If matching skill content is already present inline, follow it without loading it again.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'What task, topic, or skill capability to find.' },
        limit: { type: 'integer', minimum: 1, maximum: 10, description: 'Number of results to return (1–10; default 5).' },
        cursor: { type: 'string', description: 'Continuation cursor returned by the previous page.' }
      },
      required: ['query'],
      additionalProperties: false
    },
    output: {
      schema: SEARCH_OUTPUT,
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }]
    },
    execute: (args, exec) => exec.agent
      ? controller.engine.search(exec.agent, args, { signal: exec.signal })
      : { results: [], nextCursor: null, status: 'unavailable' }
  };
}

export class SkillRouterController {
  constructor(ctx, profileDir, { store } = {}) {
    this.ctx = ctx;
    this.store = store ?? new SkillConfigStore(profileDir);
    this.runtimeConflicts = [];
    this.searchTool = searchTool(this);
    this.engine = new SkillRouterEngine({
      getSettings: () => this.store.settings,
      getSnapshot: async (agent, signal) => {
        let cwd;
        try {
          cwd = await resolveCwd(ctx, agent, signal);
        } catch (error) {
          if (isAbortError(error, signal)) throw error;
          return { cwd: undefined, unavailable: true };
        }
        const registry = agent?.ctx?.get?.('skills');
        if (!registry || typeof registry.snapshot !== 'function') return { skills: [], complete: false, cwd };
        try {
          const snapshot = await registry.snapshot({ cwd, scope: agent, signal });
          return { ...snapshot, cwd };
        } catch (error) {
          if (isAbortError(error, signal)) throw error;
          return { cwd, unavailable: true };
        }
      },
      getMode: (agent) => presentationModeTracker.modeFor(ctx.tools, agent),
      getConflicts: (agent) => {
        const conflicts = [...this.runtimeConflicts];
        if (activeCatalogConflict(ctx)) conflicts.push('catalog-controller');
        let current;
        try { current = ctx.tools.get('skill_search', agent); } catch { current = undefined; }
        if (current !== undefined && current !== this.searchTool) conflicts.push('skill_search-registration');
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
    const status = this.store.error ? { active: false, reason: 'config-error' } : inspected.status;
    return {
      revision: persisted.revision,
      settings: persisted.settings,
      sessions,
      selectedSessionId: agent.id,
      skills: inspected.skills.map(publicSkill),
      status,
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
