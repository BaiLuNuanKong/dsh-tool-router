import { magpieHint, measureMcp } from './magpie.mjs';
import { hostManaged } from './presentation-mode.mjs';
import { isCoreTool, policyFor } from './config.mjs';

export const SEARCH_TOOL = 'tool_router_search';
export const LOAD_TOOL = 'tool_router_load';

const DEFAULT_BUDGET = 128 * 1024;
const DEFAULT_PAGE_SIZE = 12;
const MAX_PAGE_SIZE = 40;
const ROUTER_TOOLS = new Set([SEARCH_TOOL, LOAD_TOOL]);
const ROUTER_CONTEXT = 'Use tool_router_search to find local tools. Search never loads. Call tool_router_load with an exact result name, then use the original tool next step. Disabled tools are unavailable. Use MCP servers’ own discovery entries.';

const byteLength = value => Buffer.byteLength(value, 'utf8');
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const compareNames = (a, b) => a < b ? -1 : a > b ? 1 : 0;

function clipped(value, maxCodePoints) {
  const text = String(value ?? '');
  const chars = [...text];
  return chars.length <= maxCodePoints ? text : `${chars.slice(0, maxCodePoints - 1).join('')}…`;
}

function toolName(tool) {
  if (typeof tool === 'string') return tool;
  if (!isObject(tool)) return undefined;
  return tool.name ?? tool.function?.name ?? tool.tool?.name ?? tool.schema?.name;
}

function schemaBytes(tool) {
  const name = toolName(tool);
  if (!name) return 0;
  const description = tool.description ?? tool.function?.description ?? '';
  const parameters = tool.parameters ?? tool.inputSchema ?? tool.input_schema ?? tool.function?.parameters ?? {};
  return byteLength(JSON.stringify({ name, description, parameters }));
}

function catalogEntries(catalog) {
  if (catalog instanceof Map) return [...catalog.entries()].map(([name, value]) => ({ name, ...value }));
  if (Array.isArray(catalog)) return catalog.filter(isObject).filter(tool => typeof tool.name === 'string');
  if (isObject(catalog)) return Object.entries(catalog).map(([name, value]) => ({ name, ...(isObject(value) ? value : {}) }));
  return [];
}

function compactTool(tool, toolPolicy, groups) {
  const groupId = toolPolicy?.group ?? '';
  const group = groups.find(value => value.id === groupId);
  const aliases = Array.isArray(toolPolicy?.aliases) ? toolPolicy.aliases.slice(0, 8).map(alias => clipped(alias, 80)) : [];
  return {
    name: tool.name,
    description: clipped(tool.description, 240),
    source: clipped(tool.source, 80),
    bytes: schemaBytes(tool),
    group: clipped(groupId, 80),
    groupName: clipped(group?.name, 80),
    aliases,
  };
}

function normalized(value) {
  return String(value ?? '').normalize('NFKC').toLowerCase().trim();
}

function compactName(value) {
  return normalized(value).replace(/[\s_-]+/gu, '');
}

function queryTokens(query) {
  const segments = normalized(query).match(/\p{Script=Han}+|[\p{L}\p{N}]+/gu) ?? [];
  const tokens = new Set();
  for (const segment of segments) {
    tokens.add(segment);
    if (/^\p{Script=Han}+$/u.test(segment)) {
      const chars = [...segment];
      if (chars.length === 1) tokens.add(chars[0]);
      for (let size = Math.min(4, chars.length); size >= 2; size--) {
        for (let index = 0; index + size <= chars.length; index++) tokens.add(chars.slice(index, index + size).join(''));
      }
    }
  }
  return [...tokens];
}

function scoreTool(tool, query, tokens) {
  const name = normalized(tool.name);
  const exactQuery = compactName(query);
  if (compactName(tool.name) === exactQuery) return { score: 1_000_000, exact: true };
  const aliases = tool.aliases.map(normalized);
  if (aliases.some(alias => compactName(alias) === exactQuery)) return { score: 900_000, exact: true };

  const fields = [
    { value: name, weight: 400 },
    ...aliases.map(value => ({ value, weight: 350 })),
    { value: normalized(`${tool.group} ${tool.groupName}`), weight: 240 },
    { value: normalized(tool.description), weight: 100 },
  ];
  let score = 0;
  const whole = normalized(query).replace(/\s+/gu, ' ');
  for (const field of fields) {
    if (whole && field.value.includes(whole)) score += field.weight + Math.min(whole.length, 40);
    for (const token of tokens) {
      if (field.value.includes(token)) score += field.weight + Math.min([...token].length * 2, 20);
    }
  }
  return { score, exact: false };
}

function limitValue(value) {
  if (!Number.isFinite(value)) return DEFAULT_PAGE_SIZE;
  return Math.max(1, Math.min(MAX_PAGE_SIZE, Math.trunc(value)));
}

function cursorOffset(cursor) {
  if (typeof cursor === 'number' && Number.isSafeInteger(cursor) && cursor >= 0) return cursor;
  if (typeof cursor !== 'string' || !/^\d+$/u.test(cursor)) return 0;
  const value = Number(cursor);
  return Number.isSafeInteger(value) ? value : 0;
}

function abortError() {
  const error = new Error('Search cancelled');
  error.name = 'AbortError';
  return error;
}

function throwIfAborted(signal) {
  if (signal?.aborted) throw abortError();
}

function incomingTools(assembly) {
  if (Array.isArray(assembly)) return { tools: assembly, replace: value => value };
  if (!isObject(assembly)) return undefined;
  for (const key of ['tools', 'toolSchemas', 'tool_schemas']) {
    if (Array.isArray(assembly[key])) return { tools: assembly[key], replace: value => ({ ...assembly, [key]: value }) };
  }
  return undefined;
}

function appendRouterContext(assembly, magpie) {
  if (!isObject(assembly)) return assembly;
  const contexts = Array.isArray(assembly.contexts) ? assembly.contexts : [];
  return {
    ...assembly,
    contexts: [
      ...contexts.filter(context => context?.name !== 'dsh-tool-router'),
      { name: 'dsh-tool-router', text: [ROUTER_CONTEXT, magpieHint(magpie)].filter(Boolean).join(' '), interpolate: false },
    ],
  };
}

function cloneSettings(value) {
  if (!isObject(value)) return { budgetBytes: DEFAULT_BUDGET, rerank: { enabled: false }, presets: {} };
  return structuredClone(value);
}

function defaultCore(name) {
  return ROUTER_TOOLS.has(name) || isCoreTool(name);
}

function effectiveMode(name, policy) {
  if (ROUTER_TOOLS.has(name)) return 'eager';
  const configured = policy?.tools?.[name]?.mode;
  if (configured === 'eager' || configured === 'deferred' || configured === 'disabled') return configured;
  return defaultCore(name) ? 'eager' : 'deferred';
}

function sourceMatches(tool, source) {
  if (!source) return true;
  return normalized(tool.source) === normalized(source);
}

function agentId(agent, index) {
  if (typeof agent === 'string' || typeof agent === 'number') return String(agent);
  if (isObject(agent)) {
    const value = agent.id ?? agent.name ?? agent.sessionId ?? agent.ctx?.sessionId ?? agent.ctx?.id;
    if (value !== undefined && value !== null) return String(value);
  }
  return `agent-${index}`;
}

export class RouterEngine {
  constructor({ getSettings, getCatalog, getPreset, getMode, getConflicts, getRoute, getExempt, rerank } = {}) {
    this.getSettings = getSettings ?? (() => undefined);
    this.getCatalog = getCatalog ?? (() => []);
    this.getPreset = getPreset ?? (() => 'default');
    this.getMode = getMode ?? (() => 'native');
    this.getConflicts = getConflicts ?? (() => []);
    this.getRoute = getRoute;
    this.getExempt = getExempt;
    this.rerank = rerank;
    this.agents = new Map();
  }

  #state(agent) {
    let state = this.agents.get(agent);
    if (!state) {
      state = {
        agent,
        preset: undefined,
        step: 0,
        tick: 0,
        settings: undefined,
        policy: { tools: {}, groups: [] },
        budgetBytes: DEFAULT_BUDGET,
        loaded: new Map(),
        inflight: new Map(),
        incoming: undefined,
        routerReady: false,
        diagnostics: [],
        lastCatalogNames: new Set(),
        baselineBytes: 0,
        visibleBytes: 0,
        searchOrders: new Map(),
        needsBegin: true,
      };
      this.agents.set(agent, state);
    }
    return state;
  }

  #active(agent) {
    return this.getSettings(agent)?.routingEnabled !== false &&
      this.getMode(agent) === 'native' && !this.getConflicts(agent)?.length &&
      (!this.getRoute || this.getRoute(agent)?.tools === 'local');
  }

  #shortcut(state, name) {
    return this.getRoute?.(state.agent)?.magpie?.shortcuts?.get(name);
  }

  #mode(state, tool) {
    const mode = effectiveMode(tool.name, state.policy);
    if (mode !== 'deferred') return mode;
    if (this.getExempt?.(state.agent)?.has(tool.name)) return 'eager';
    return hostManaged(tool) && !this.#shortcut(state, tool.name) ? 'eager' : mode;
  }

  observeDeclaration(agent, schemas, registered) {
    const state = this.#state(agent);
    if (Array.isArray(registered)) state.registeredBytes = byteLength(JSON.stringify(registered));
    state.mcpLast = measureMcp(schemas, this.getRoute?.(agent)?.magpie);
    state.declaredBytes = Array.isArray(schemas) ? byteLength(JSON.stringify(schemas)) : null;
  }

  #currentCatalog(agent) {
    const entries = catalogEntries(this.getCatalog(agent));
    return new Map(entries.map(tool => [tool.name, tool]));
  }

  beginStep(agent) {
    return this.#refresh(agent, true);
  }

  refreshSettings(agent) {
    return this.#refresh(agent, false);
  }

  #refresh(agent, advance) {
    const state = this.#state(agent);
    const settings = cloneSettings(this.getSettings(agent));
    const preset = this.getPreset(agent) ?? 'default';
    if (state.preset !== undefined && state.preset !== preset) {
      state.loaded.clear();
      state.searchOrders.clear();
      state.incoming = undefined;
      state.routerReady = false;
      state.diagnostics = [];
    }
    state.preset = preset;
    state.settings = settings;
    state.policy = policyFor(settings, preset) ?? { tools: {}, groups: [] };
    state.budgetBytes = Number.isSafeInteger(settings.budgetBytes) && settings.budgetBytes > 0 ? settings.budgetBytes : DEFAULT_BUDGET;
    state.needsBegin = false;
    if (advance) {
      state.registeredBytes = null;
      state.declaredBytes = null;
      state.mcpLast = null;
      state.step += 1;
      for (const item of state.loaded.values()) {
        if (item.pinUntilStep < state.step) item.pinUntilStep = 0;
      }
    }
    const catalog = this.#currentCatalog(agent);
    this.#syncLoaded(state, catalog);
    this.#evictToBudget(state);
    return this.#snapshot(state, catalog);
  }

  markNextStep(agent) {
    this.#state(agent).needsBegin = true;
  }

  #ensureStep(agent) {
    const state = this.#state(agent);
    if (state.settings === undefined) this.beginStep(agent);
    return state;
  }

  #syncLoaded(state, catalog) {
    for (const [name, item] of state.loaded) {
      const tool = catalog.get(name);
      if (!tool || this.#mode(state, tool) !== 'deferred' || item.shortcut !== this.#shortcut(state, name)) {
        state.loaded.delete(name);
        continue;
      }
      item.bytes = schemaBytes(tool);
    }
  }

  #managedBytes(state) {
    let total = 0;
    for (const item of state.loaded.values()) total += item.bytes;
    return total;
  }

  #protected(state, name, item) {
    return (state.inflight.get(name) ?? 0) > 0 || item.pinUntilStep >= state.step;
  }

  #evictionPlan(state, name, bytes) {
    const current = this.#managedBytes(state);
    const remaining = [...state.loaded.entries()].filter(([other, item]) => other !== name && !this.#protected(state, other, item));
    remaining.sort((a, b) => a[1].lastUsed - b[1].lastUsed || compareNames(a[0], b[0]));
    if (bytes > state.budgetBytes) {
      const protectedOthers = [...state.loaded.entries()].some(([other, item]) => other !== name && this.#protected(state, other, item));
      return protectedOthers ? undefined : remaining.map(([other]) => other);
    }
    let projected = current + bytes;
    const evict = [];
    for (const [other, item] of remaining) {
      if (projected <= state.budgetBytes) break;
      projected -= item.bytes;
      evict.push(other);
    }
    return projected <= state.budgetBytes ? evict : undefined;
  }

  #evictToBudget(state) {
    if (this.#managedBytes(state) <= state.budgetBytes) return [];
    const candidates = [...state.loaded.entries()].filter(([name, item]) => !this.#protected(state, name, item));
    candidates.sort((a, b) => a[1].lastUsed - b[1].lastUsed || compareNames(a[0], b[0]));
    const evicted = [];
    for (const [name] of candidates) {
      if (this.#managedBytes(state) <= state.budgetBytes) break;
      if (state.loaded.size === 1 && state.loaded.get(name).bytes > state.budgetBytes) break;
      state.loaded.delete(name);
      evicted.push(name);
    }
    return evicted;
  }

  assemble(agent, assembly) {
    const state = this.#state(agent);
    if (state.settings === undefined || state.needsBegin) this.beginStep(agent);
    const input = incomingTools(assembly);
    if (!input) return assembly;
    const catalog = this.#currentCatalog(agent);
    this.#syncLoaded(state, catalog);
    this.#evictToBudget(state);
    const previousCatalogNames = state.lastCatalogNames;
    state.lastCatalogNames = new Set(catalog.keys());
    state.incoming = new Set(input.tools.map(toolName).filter(name => typeof name === 'string' && catalog.has(name)));
    if (state.declaredBytes == null) state.registeredBytes = byteLength(JSON.stringify(input.tools.map(tool => {
      if (!isObject(tool)) return tool;
      const { name, description, parameters, deferLoading, inputSchema, input_schema, type, function: fn, strict } = tool;
      return { name, description, parameters, deferLoading, inputSchema, input_schema, type, function: fn, strict };
    })));
    state.baselineBytes = input.tools.reduce((total, tool) => total + schemaBytes(tool), 0);
    const missingRouters = [...ROUTER_TOOLS].filter(name => !state.incoming.has(name));
    state.routerReady = missingRouters.length === 0;
    state.diagnostics = state.routerReady ? [] : ['router_tools_missing'];
    if (!this.#active(agent) || !state.routerReady) {
      state.visibleBytes = state.baselineBytes;
      return assembly;
    }
    const visible = [];
    for (const original of input.tools) {
      const name = toolName(original);
      const current = catalog.get(name);
      if (!current) {
        if (!previousCatalogNames.has(name)) visible.push(original);
        continue;
      }
      const mode = this.#mode(state, current);
      if (mode === 'disabled') continue;
      if (mode === 'deferred' && !state.loaded.has(name)) continue;
      visible.push(original);
    }
    state.visibleBytes = visible.reduce((total, tool) => total + schemaBytes(tool), 0);
    const output = input.replace(visible);
    const hasRouterTools = [SEARCH_TOOL, LOAD_TOOL].every(name => visible.some(tool => toolName(tool) === name));
    return hasRouterTools ? appendRouterContext(output, this.getRoute?.(agent)?.magpie) : output;
  }

  #matches(state, catalog, filters) {
    const groups = state.policy.groups ?? [];
    const groupFilter = normalized(filters.group);
    return [...catalog.values()].filter(tool => {
      if (ROUTER_TOOLS.has(tool.name)) return false;
      if (hostManaged(tool) && !this.#shortcut(state, tool.name)) return false;
      if (!state.incoming?.has(tool.name)) return false;
      if (effectiveMode(tool.name, state.policy) === 'disabled') return false;
      if (!sourceMatches(tool, filters.source)) return false;
      if (groupFilter) {
        const groupId = state.policy.tools?.[tool.name]?.group ?? '';
        const group = groups.find(value => value.id === groupId);
        if (normalized(groupId) !== groupFilter && normalized(group?.name) !== groupFilter) return false;
      }
      return true;
    }).map(tool => compactTool(tool, state.policy.tools?.[tool.name], groups));
  }

  async search(agent, { query = '', group, source, cursor, limit } = {}, { signal } = {}) {
    throwIfAborted(signal);
    const state = this.#ensureStep(agent);
    if (!this.#active(agent) || !state.routerReady) {
      const failure = this.#active(agent) ? 'router_tools_missing' : 'router_inactive';
      return { status: 'inactive', results: [], total: 0, cursor: null, fallback: false, mode: 'main', failure };
    }
    const catalog = this.#currentCatalog(agent);
    this.#syncLoaded(state, catalog);
    this.#evictToBudget(state);
    const pageSize = limitValue(limit);
    const offset = cursorOffset(cursor);
    const filters = { group, source };
    const available = this.#matches(state, catalog, filters);
    const fallbackCatalog = available.sort((a, b) => compareNames(a.name, b.name));
    const cleanQuery = String(query ?? '').trim();
    const tokens = queryTokens(cleanQuery);
    const scored = cleanQuery
      ? available.map(tool => ({ tool, ...scoreTool(tool, cleanQuery, tokens) })).filter(item => item.score > 0)
        .sort((a, b) => b.score - a.score || compareNames(a.tool.name, b.tool.name))
      : [];
    const exact = scored.some(item => item.exact);
    const fallback = !cleanQuery || scored.length === 0;
    let ordered = fallback ? fallbackCatalog : scored.map(item => item.tool);
    let mode = 'main';
    let failure;
    // Hub fallback metadata stays local even if remote reranking is enabled.
    const rerankEnabled = state.settings?.rerank?.enabled === true && !ordered.some(t => this.#shortcut(state, t.name));
    const orderKey = JSON.stringify([normalized(cleanQuery), normalized(group), normalized(source), pageSize]);
    if (!fallback && !exact && offset > 0) {
      const cached = state.searchOrders.get(orderKey);
      if (cached) {
        const byName = new Map(ordered.map(tool => [tool.name, tool]));
        ordered = [...cached.names.map(name => byName.get(name)).filter(Boolean), ...ordered.filter(tool => !cached.names.includes(tool.name))];
        mode = cached.mode;
        failure = cached.failure;
      }
    }
    if (!fallback && !exact && offset === 0 && rerankEnabled && typeof this.rerank === 'function') {
      throwIfAborted(signal);
      const candidates = ordered.slice(0, MAX_PAGE_SIZE);
      try {
        const result = await this.rerank({ query: cleanQuery, candidates, limit: pageSize, signal });
        throwIfAborted(signal);
        if (result?.mode === 'rerank' && Array.isArray(result.matches)) {
          const names = result.matches.map(match => typeof match === 'string' ? match : match?.name).filter(name => typeof name === 'string');
          const byName = new Map(ordered.map(tool => [tool.name, tool]));
          const seen = new Set();
          const ranked = [];
          for (const name of names) {
            if (byName.has(name) && !seen.has(name) && candidates.some(candidate => candidate.name === name)) {
              seen.add(name);
              ranked.push(byName.get(name));
            }
          }
          ordered = [...ranked, ...ordered.filter(tool => !seen.has(tool.name))];
          mode = 'rerank';
        } else {
          mode = 'main';
          failure = typeof result?.failure === 'string' ? result.failure : undefined;
        }
      } catch {
        throwIfAborted(signal);
        mode = 'main';
        failure = 'rerank_failed';
      }
      state.searchOrders.set(orderKey, { names: ordered.map(tool => tool.name), mode, failure });
      while (state.searchOrders.size > 16) state.searchOrders.delete(state.searchOrders.keys().next().value);
    }
    const total = ordered.length;
    const results = ordered.slice(offset, offset + pageSize);
    const nextOffset = offset + results.length;
    const nextCursor = nextOffset < total ? String(nextOffset) : null;
    throwIfAborted(signal);
    return { status: 'ok', results, total, cursor: nextCursor, fallback, mode, ...(failure ? { failure } : {}) };
  }

  load(agent, { name } = {}) {
    const state = this.#ensureStep(agent);
    if (!this.#active(agent) || !state.routerReady) {
      return { status: 'inactive', name, bytes: 0, evicted: [], oversize: false };
    }
    const catalog = this.#currentCatalog(agent);
    this.#syncLoaded(state, catalog);
    this.#evictToBudget(state);
    const tool = typeof name === 'string' ? catalog.get(name) : undefined;
    const result = (status, bytes = 0, evicted = [], oversize = false) => ({ status, name, bytes, evicted, oversize });
    if (!tool || !state.incoming?.has(name)) return result('not_found');
    const mode = this.#mode(state, tool);
    const bytes = schemaBytes(tool);
    if (mode === 'disabled') return result('disabled', bytes);
    if (mode === 'eager') return result('already_loaded', bytes);
    const existing = state.loaded.get(name);
    if (existing) {
      existing.bytes = bytes;
      existing.lastUsed = ++state.tick;
      existing.pinUntilStep = state.step + 1;
      return result('already_loaded', bytes, [], bytes > state.budgetBytes);
    }
    const plan = this.#evictionPlan(state, name, bytes);
    if (!plan) return result('budget_blocked', bytes, [], false);
    for (const evictedName of plan) state.loaded.delete(evictedName);
    state.loaded.set(name, { bytes, lastUsed: ++state.tick, pinUntilStep: state.step + 1,
      shortcut: this.#shortcut(state, name) });
    return result('loaded', bytes, plan, bytes > state.budgetBytes);
  }

  executionStart(agent, name) {
    const state = this.#ensureStep(agent);
    state.inflight.set(name, (state.inflight.get(name) ?? 0) + 1);
    const item = state.loaded.get(name);
    if (item) item.lastUsed = ++state.tick;
  }

  executionEnd(agent, name) {
    const state = this.#ensureStep(agent);
    const count = state.inflight.get(name) ?? 0;
    if (count <= 1) state.inflight.delete(name);
    else state.inflight.set(name, count - 1);
    this.#evictToBudget(state);
  }

  guard(agent, name) {
    const state = this.#ensureStep(agent);
    if (ROUTER_TOOLS.has(name)) return undefined;
    const catalog = this.#currentCatalog(agent);
    this.#syncLoaded(state, catalog);
    this.#evictToBudget(state);
    const tool = catalog.get(name);
    if (!tool) return undefined;
    const mode = this.#mode(state, tool);
    if (mode === 'disabled') return 'Tool is disabled by the active tool-router preset.';
    if (!this.#active(agent) || !state.routerReady) return undefined;
    if (state.incoming?.has(name) && mode === 'deferred' && !state.loaded.has(name)) return 'Tool schema is deferred. Search and load it with tool_router_search and tool_router_load first.';
    return undefined;
  }

  #snapshot(state, catalog = this.#currentCatalog(state.agent)) {
    this.#syncLoaded(state, catalog);
    this.#evictToBudget(state);
    const conflicts = this.getConflicts(state.agent) ?? [];
    const loaded = [...state.loaded.keys()].sort(compareNames);
    const managedBytes = this.#managedBytes(state);
    const magpie = this.getRoute?.(state.agent)?.magpie;
    return {
      id: agentId(state.agent, [...this.agents.values()].indexOf(state)),
      preset: state.preset,
      mode: this.getMode(state.agent),
      toolReason: this.getRoute?.(state.agent)?.toolReason ?? null,
      mcp: {
        status: magpie?.status ?? 'inactive', server: magpie?.server, batch: Boolean(magpie?.batch),
        misaka: Boolean(magpie?.misaka), shortcuts: [...(magpie?.shortcuts?.keys() ?? [])],
        last: state.mcpLast ?? null,
      },
      registeredBytes: state.registeredBytes ?? null,
      declaredBytes: state.declaredBytes ?? null,
      baselineBytes: state.baselineBytes,
      visibleBytes: state.visibleBytes,
      managedBytes,
      budgetBytes: state.budgetBytes,
      oversize: [...state.loaded.keys()].some(name => (catalog.get(name)?.name ? schemaBytes(catalog.get(name)) : 0) > state.budgetBytes) || managedBytes > state.budgetBytes,
      conflicts: Array.isArray(conflicts) ? [...conflicts] : [],
      loaded,
      ...(state.diagnostics.length ? { diagnostics: [...state.diagnostics] } : {}),
    };
  }

  snapshots() {
    return [...this.agents.values()].map(state => this.#snapshot(state));
  }

  disposeAgent(agent) {
    this.agents.delete(agent);
  }
}
