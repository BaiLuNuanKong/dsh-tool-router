import { createHash, randomUUID } from 'node:crypto';

const DEFAULT_LIMIT = 5;
const MAX_LIMIT = 10;
const DESCRIPTION_LIMIT = 240;
const PINNED_DESCRIPTION_LIMIT = 500;
const MAX_CURSORS_PER_AGENT = 64;
const QUERY_STOP_WORDS = new Set([
  '并', '和', '与', '及', '或', '的', '了', '是', '在', '请', '请问', '我', '你', '他', '她', '它',
  '帮', '帮我', '帮忙', '要', '想', '一下', '如何', '怎么', '怎样', '什么', '哪里', '可以', '能否', '给我'
]);
const WORD_SEGMENTER = new Intl.Segmenter('zh-CN', { granularity: 'word' });

const makeAgentState = () => ({
  observation: null,
  lastAcceptedObservation: null,
  lastGood: null,
  nativeView: null,
  cwdObserved: false,
  observedCwd: undefined,
  cwdGeneration: 0,
  revisionObserved: false,
  revisionCwd: undefined,
  observedRevision: undefined,
  cursors: new Map()
});

function observeSnapshotIdentity(state, cwd, revision) {
  if (state.cwdObserved && state.observedCwd !== cwd) {
    state.cwdGeneration += 1;
    state.nativeView = null;
    state.lastAcceptedObservation = null;
  }
  state.cwdObserved = true;
  state.observedCwd = cwd;

  if (state.revisionObserved && state.revisionCwd === cwd && state.observedRevision !== revision) {
    state.nativeView = null;
  }
  state.revisionObserved = true;
  state.revisionCwd = cwd;
  state.observedRevision = revision;
}

function getAgentCwd(agent) {
  const cwd = agent?.session?.header?.cwd ?? agent?.cwd;
  return typeof cwd === 'string' && cwd.length > 0 ? cwd : undefined;
}

function markUnknownCwd(state) {
  state.cwdGeneration += 1;
  state.cwdObserved = true;
  state.observedCwd = undefined;
  state.revisionObserved = false;
  state.revisionCwd = undefined;
  state.observedRevision = undefined;
  state.nativeView = null;
  state.lastAcceptedObservation = null;
}

function throwIfAborted(signal) {
  if (!signal?.aborted) return;
  if (typeof signal.throwIfAborted === 'function') signal.throwIfAborted();
  throw signal.reason instanceof Error ? signal.reason : new DOMException('The operation was aborted.', 'AbortError');
}

function normalizeText(value) {
  return String(value ?? '').normalize('NFKC').toLowerCase().replace(/\s+/gu, ' ').trim();
}

function normalizeSummary(skill) {
  return {
    name: typeof skill?.name === 'string' ? skill.name : '',
    description: typeof skill?.description === 'string' ? skill.description : '',
    whenToUse: typeof skill?.whenToUse === 'string' ? skill.whenToUse : '',
    invocation: skill?.invocation && typeof skill.invocation === 'object'
      ? { ...skill.invocation }
      : undefined
  };
}

function modelInvocable(skill) {
  return skill?.invocation?.modelInvocable === true;
}

function orderedSkills(skills) {
  return skills
    .filter(modelInvocable)
    .map(normalizeSummary)
    .filter((skill) => skill.name.length > 0)
    .sort((left, right) => left.name < right.name ? -1 : left.name > right.name ? 1 : 0);
}

function catalogRevision(skills) {
  return createHash('sha256')
    .update(JSON.stringify(skills.map(({ name, description, whenToUse }) => [name, description, whenToUse])))
    .digest('hex');
}

function truncateCodePoints(value, max) {
  const points = [...value];
  if (points.length <= max) return value;
  return `${points.slice(0, max - 1).join('')}…`;
}

function cleanDescription(value, max) {
  return truncateCodePoints(String(value ?? '').replace(/\s+/gu, ' ').trim(), max);
}

function escapeXml(value) {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

function entriesFor(skills) {
  return skills.map((skill) => ({
    name: skill.name,
    description: cleanDescription(skill.description, PINNED_DESCRIPTION_LIMIT)
  }));
}

function renderEntries(entries) {
  return entries.map((entry) => `- \`${entry.name}\`: ${escapeXml(entry.description)}`);
}

function renderRouterCatalog(entries) {
  return [
    '<system-reminder>',
    'This is the latest skill-router catalog for this step. It supersedes all earlier skill catalogs and skill-search routing instructions in the session.',
    'Pinned entries are preloaded summaries only; they do not load skill instructions.',
    'At each new task or clear task shift, search `skill_search` with short capability keywords. It matches local lexical metadata, not translation or semantic search. If no result fits, reformulate the query or expand abbreviations, try translated keywords, then browse with an empty query and paginate.',
    'If the user names a skill, call the native `skill` tool directly without searching. Otherwise, load a relevant search result with native `skill` before acting.',
    'If instructions for a matching skill are already present inline in its `<skill_content name="...">` block, including from `/name` or a native skill result, follow those instructions without calling the `skill` tool again.',
    '',
    '<available_skills>',
    ...renderEntries(entries),
    '</available_skills>',
    '</system-reminder>'
  ].join('\n');
}

function renderNativeCatalog(entries, { unavailable = false, update = true } = {}) {
  const lead = update
    ? 'The available skill catalog changed. This complete catalog replaces every earlier available-skills list in this session:'
    : 'The following skills are available in this session:';
  const availability = unavailable
    ? [
        'No authoritative native skill catalog is available for this step. Use only the currently visible native tools and do not follow earlier skill-router search instructions.'
      ]
    : entries.length === 0
      ? [
          'No skills are currently available through the `skill` tool. Do not use names from earlier skill catalogs.',
          'A user may still invoke a skill directly; follow the resulting skill instructions without calling the `skill` tool again.'
        ]
      : [
          'If the user names a listed skill, or the task clearly matches a skill description, call the native `skill` tool with the exact name before acting.',
          'A user may also invoke a skill directly; follow the resulting skill instructions without calling the `skill` tool again.',
          'If instructions for a matching skill are already present inline in its `<skill_content name="...">` block, follow them without calling the native `skill` tool again.'
        ];
  return [
    '<system-reminder>',
    lead,
    '',
    '<available_skills>',
    ...renderEntries(entries),
    '</available_skills>',
    '',
    ...availability,
    '</system-reminder>'
  ].join('\n');
}

function messageWithCatalog(template, entries, renderedText, { own, update = false } = {}) {
  const source = own
    ? { kind: 'skill-catalog', form: 'catalog', ...(update ? { update: true } : {}), skillRouter: true, entries }
    : { kind: 'skill-catalog', form: 'catalog', ...(update ? { update: true } : {}), entries };
  const message = template
    ? { ...template, content: [{ type: 'text', text: renderedText }], source }
    : { id: randomUUID(), role: 'user', content: [{ type: 'text', text: renderedText }], source };
  return message;
}

function readEntries(source) {
  if (!Array.isArray(source?.entries)) return undefined;
  const entries = [];
  for (const entry of source.entries) {
    if (!entry || typeof entry !== 'object' || typeof entry.name !== 'string' || !entry.name || typeof entry.description !== 'string') {
      return undefined;
    }
    entries.push({ name: entry.name, description: entry.description });
  }
  return entries;
}

function isCatalogMessage(message) {
  return message?.source?.kind === 'skill-catalog'
    && message.source.form === 'catalog'
    && readEntries(message.source) !== undefined;
}

function isOwnCatalog(message) {
  return isCatalogMessage(message) && message.source.skillRouter === true;
}

function sameEntries(left, right) {
  return left.length === right.length && left.every((entry, index) => (
    entry.name === right[index]?.name && entry.description === right[index]?.description
  ));
}

function latestVisibleCatalog(agent) {
  const session = agent?.session;
  if (!session || !Array.isArray(session.surface?.nodes) || !Number.isInteger(session.seq) || typeof session.eventAt !== 'function') {
    return undefined;
  }
  const visible = new Set(session.surface.nodes);
  for (let index = session.seq - 1; index >= 0; index -= 1) {
    const event = session.eventAt(index);
    if (!event || event.type !== 'user/message') continue;
    const eventSeq = event.seq ?? index;
    if (!visible.has(eventSeq)) continue;
    const source = event.data?.source;
    const entries = readEntries(source);
    if (source?.kind === 'skill-catalog' && source.form === 'catalog' && entries !== undefined) {
      return { own: source.skillRouter === true, entries };
    }
  }
  return undefined;
}

function queryTokens(value) {
  const seen = new Set();
  const tokens = [];
  for (const part of WORD_SEGMENTER.segment(value)) {
    if (!part.isWordLike) continue;
    const token = normalizeText(part.segment);
    if (!token || QUERY_STOP_WORDS.has(token) || seen.has(token)) continue;
    seen.add(token);
    tokens.push(token);
  }
  return tokens;
}

function scoreSkill(skill, query) {
  if (!query) return 0;
  const name = normalizeText(skill.name);
  const description = normalizeText(skill.description);
  const whenToUse = normalizeText(skill.whenToUse);
  if (name === query) return 1_000_000;
  if (name.includes(query)) return 100_000 + Math.max(0, 100 - name.length);
  if (description.includes(query)) return 20_000 + Math.max(0, 100 - description.length);
  if (whenToUse.includes(query)) return 10_000 + Math.max(0, 100 - whenToUse.length);

  const tokens = queryTokens(query);
  if (tokens.length === 0) return 0;
  let score = 0;
  let matched = 0;
  for (const token of tokens) {
    if (name.includes(token)) { score += 1_000; matched += 1; }
    else if (description.includes(token)) { score += 100; matched += 1; }
    else if (whenToUse.includes(token)) { score += 50; matched += 1; }
  }
  return matched >= Math.ceil(tokens.length / 2) ? score : 0;
}

function toolNames(assembly) {
  const value = assembly?.tools;
  const tools = Array.isArray(value) ? value : value && typeof value === 'object' ? Object.values(value) : [];
  return new Set(tools.map((tool) => tool?.name ?? tool?.function?.name).filter((name) => typeof name === 'string'));
}

function copySkill(skill) {
  return { ...skill, invocation: skill.invocation ? { ...skill.invocation } : undefined };
}

function resultFor(status, results = [], nextCursor = null) {
  return { results, nextCursor, status };
}

export class SkillRouterEngine {
  #getSettings;
  #getSnapshot;
  #getMode;
  #getConflicts;
  #agents = new WeakMap();

  constructor({ getSettings, getSnapshot, getMode, getConflicts }) {
    this.#getSettings = getSettings;
    this.#getSnapshot = getSnapshot;
    this.#getMode = getMode;
    this.#getConflicts = getConflicts;
  }

  #stateFor(agent) {
    if (!agent || (typeof agent !== 'object' && typeof agent !== 'function')) return makeAgentState();
    let state = this.#agents.get(agent);
    if (!state) {
      state = makeAgentState();
      this.#agents.set(agent, state);
    }
    return state;
  }

  observeAssembly(agent, assembly) {
    const state = this.#stateFor(agent);
    const names = toolNames(assembly);
    const hasExplicitCwd = assembly && Object.hasOwn(assembly, 'cwd');
    state.observation = {
      cwd: hasExplicitCwd
        ? typeof assembly.cwd === 'string' && assembly.cwd.length > 0 ? assembly.cwd : undefined
        : getAgentCwd(agent),
      hasSkill: names.has('skill'),
      hasSearch: names.has('skill_search')
    };
  }

  async #snapshot(agent, signal, state) {
    throwIfAborted(signal);
    let raw;
    try {
      raw = await this.#getSnapshot(agent, signal);
      throwIfAborted(signal);
    } catch (error) {
      if (signal?.aborted) throwIfAborted(signal);
      if (error?.name === 'AbortError' || error?.code === 'ABORT_ERR') throw error;
      markUnknownCwd(state);
      const cwd = undefined;
      const revision = catalogRevision([]);
      return {
        status: 'unavailable',
        cwd,
        skills: [],
        revision,
        usable: false
      };
    }

    const hasExplicitCwd = raw && Object.hasOwn(raw, 'cwd');
    const cwd = hasExplicitCwd
      ? typeof raw.cwd === 'string' && raw.cwd.length > 0 ? raw.cwd : undefined
      : getAgentCwd(agent);
    if (cwd === undefined) {
      markUnknownCwd(state);
      return {
        status: 'unavailable',
        cwd: undefined,
        skills: [],
        revision: catalogRevision([]),
        usable: false
      };
    }
    if (!Array.isArray(raw?.skills)) {
      const lastGood = state.lastGood?.cwd === cwd ? state.lastGood : null;
      const revision = lastGood?.revision ?? catalogRevision([]);
      observeSnapshotIdentity(state, cwd, revision);
      return {
        status: 'unavailable', cwd, skills: lastGood?.skills ?? [],
        revision, usable: Boolean(lastGood)
      };
    }

    if (raw.complete === true) {
      const skills = orderedSkills(raw.skills);
      const revision = catalogRevision(skills);
      observeSnapshotIdentity(state, cwd, revision);
      state.lastGood = { cwd, skills, revision };
      return { status: 'ok', cwd, skills, revision, usable: true };
    }

    const lastGood = state.lastGood?.cwd === cwd ? state.lastGood : null;
    const revision = lastGood?.revision ?? catalogRevision([]);
    observeSnapshotIdentity(state, cwd, revision);
    return {
      status: 'incomplete',
      cwd,
      skills: lastGood?.skills ?? [],
      revision,
      usable: Boolean(lastGood)
    };
  }

  #policy(agent, observation, snapshot) {
    let settings;
    let mode;
    let conflicts;
    try { settings = this.#getSettings(agent); } catch { settings = undefined; }
    try { mode = this.#getMode(agent); } catch { mode = undefined; }
    try { conflicts = this.#getConflicts(agent); } catch { conflicts = undefined; }

    const enabled = settings?.enabled === true;
    const conflict = !Array.isArray(conflicts) || conflicts.length > 0;
    let reason = 'active';
    let active = true;
    if (!enabled) { active = false; reason = 'disabled'; }
    else if (mode !== 'native') {
      active = false;
      reason = mode === 'ptc' ? 'mode' : mode === 'unavailable' ? 'mode-unavailable' : 'mode-unknown';
    }
    else if (conflict) { active = false; reason = 'conflict'; }
    else if (!snapshot.usable) { active = false; reason = snapshot.status === 'incomplete' ? 'incomplete' : 'unavailable'; }
    else if (!observation?.hasSkill || !observation?.hasSearch || observation.cwd !== snapshot.cwd) { active = false; reason = 'tools-unavailable'; }
    else if (snapshot.status === 'incomplete' || snapshot.status === 'unavailable') reason = snapshot.status;

    return {
      active,
      reason,
      settings: {
        enabled,
        pinnedSkills: Array.isArray(settings?.pinnedSkills) ? settings.pinnedSkills.filter((name) => typeof name === 'string') : []
      }
    };
  }

  async search(agent, args = {}, { signal } = {}) {
    const state = this.#stateFor(agent);
    const snapshot = await this.#snapshot(agent, signal, state);
    const query = normalizeText(typeof args?.query === 'string' ? args.query : '');
    const requestedLimit = Number.isInteger(args?.limit) ? args.limit : DEFAULT_LIMIT;
    const limit = Math.max(1, Math.min(MAX_LIMIT, requestedLimit));
    let offset = 0;

    if (args?.cursor !== undefined) {
      const cursor = typeof args.cursor === 'string' ? args.cursor : '';
      const record = state.cursors.get(cursor);
      if (!record) return resultFor('invalid_cursor');
      state.cursors.delete(cursor);
      if (record.cwd !== snapshot.cwd
        || record.revision !== snapshot.revision
        || record.cwdGeneration !== state.cwdGeneration) return resultFor('stale_cursor');
      if (record.query !== query || record.limit !== limit) return resultFor('invalid_cursor');
      offset = record.offset;
    }

    if (!snapshot.usable) return resultFor(snapshot.status);

    const ranked = snapshot.skills
      .map((skill) => ({ skill, score: scoreSkill(skill, query) }))
      .filter(({ score }) => query.length === 0 || score > 0)
      .sort((left, right) => right.score - left.score || (left.skill.name < right.skill.name ? -1 : left.skill.name > right.skill.name ? 1 : 0));
    const page = ranked.slice(offset, offset + limit).map(({ skill }) => ({
      name: skill.name,
      description: cleanDescription(skill.description, DESCRIPTION_LIMIT)
    }));
    const hasMore = offset + page.length < ranked.length;
    let nextCursor = null;
    if (hasMore) {
      nextCursor = randomUUID();
      state.cursors.set(nextCursor, {
        cwd: snapshot.cwd,
        cwdGeneration: state.cwdGeneration,
        revision: snapshot.revision,
        query,
        limit,
        offset: offset + page.length
      });
      while (state.cursors.size > MAX_CURSORS_PER_AGENT) {
        state.cursors.delete(state.cursors.keys().next().value);
      }
    }
    return resultFor(snapshot.status, page, nextCursor);
  }

  async filterPreStep(payload, decision) {
    const agent = payload?.agent;
    const state = this.#stateFor(agent);
    const observation = state.observation;
    state.observation = null;
    if (decision?.kind === 'reject' || payload?.signal?.aborted) return decision;

    const snapshot = await this.#snapshot(agent, payload?.signal, state).catch((error) => {
      if (payload?.signal?.aborted || error?.name === 'AbortError' || error?.code === 'ABORT_ERR') return null;
      throw error;
    });
    if (!snapshot || payload?.signal?.aborted) return decision;

    const messages = Array.isArray(decision?.messages) ? decision.messages : [];
    const recognized = messages.filter(isCatalogMessage);
    const nativeDraft = recognized.find((message) => !isOwnCatalog(message));
    let nativeEntries = readEntries(nativeDraft?.source);
    if (nativeDraft && nativeEntries !== undefined && snapshot.status === 'ok') {
      state.nativeView = {
        cwd: snapshot.cwd,
        revision: snapshot.revision,
        entries: nativeEntries.map((entry) => ({ ...entry }))
      };
    } else if (state.nativeView && state.nativeView.cwd === snapshot.cwd && state.nativeView.revision === snapshot.revision) {
      nativeEntries = state.nativeView.entries;
    } else {
      nativeEntries = undefined;
    }
    const latest = latestVisibleCatalog(agent);
    const scopedObservation = observation?.cwd === snapshot.cwd ? observation : null;
    state.lastAcceptedObservation = scopedObservation ? { ...scopedObservation } : null;
    const policy = this.#policy(agent, scopedObservation, snapshot);
    const recognizedSet = new Set(recognized);

    if (policy.active) {
      let viewSkills = snapshot.skills;
      if (nativeEntries !== undefined) {
        const visibleNames = new Set(nativeEntries.map((entry) => entry.name));
        const descriptions = new Map(nativeEntries.map((entry) => [entry.name, entry.description]));
        viewSkills = viewSkills
          .filter((skill) => visibleNames.has(skill.name))
          .map((skill) => ({ ...skill, description: descriptions.get(skill.name) }));
      }
      const skillsByName = new Map(viewSkills.map((skill) => [skill.name, skill]));
      const pinned = [];
      const seen = new Set();
      for (const name of policy.settings.pinnedSkills) {
        if (seen.has(name)) continue;
        const skill = skillsByName.get(name);
        if (!skill) continue;
        seen.add(name);
        pinned.push(skill);
      }
      const entries = entriesFor(pinned);
      const rendered = renderRouterCatalog(entries);
      if (latest?.own && sameEntries(latest.entries, entries)) {
        if (recognized.length === 0) return decision;
        return { ...decision, messages: messages.filter((message) => !recognizedSet.has(message)) };
      }
      const template = recognized[0];
      const replacement = messageWithCatalog(template, entries, rendered, {
        own: true,
        update: Boolean(latest)
      });
      if (template) {
        let replaced = false;
        const nextMessages = [];
        for (const message of messages) {
          if (!recognizedSet.has(message)) {
            nextMessages.push(message);
          } else if (!replaced) {
            nextMessages.push(replacement);
            replaced = true;
          }
        }
        return { ...decision, messages: nextMessages };
      }
      return { ...decision, messages: [...messages, replacement] };
    }

    const withoutOwnDrafts = messages.filter((message) => !isOwnCatalog(message));
    if (withoutOwnDrafts.some((message) => message !== undefined && isCatalogMessage(message) && !isOwnCatalog(message))) {
      if (withoutOwnDrafts.length === messages.length) return decision;
      return { ...decision, messages: withoutOwnDrafts };
    }
    if (!latest?.own) {
      if (withoutOwnDrafts.length === messages.length) return decision;
      return { ...decision, messages: withoutOwnDrafts };
    }

    const canListNativeSkills = scopedObservation?.hasSkill === true && snapshot.usable;
    const cachedNativeEntries = state.nativeView && state.nativeView.cwd === snapshot.cwd && state.nativeView.revision === snapshot.revision
      ? state.nativeView.entries
      : null;
    const restoredEntries = canListNativeSkills
      ? cachedNativeEntries ?? entriesFor(snapshot.skills)
      : [];
    const restored = messageWithCatalog(
      undefined,
      restoredEntries,
      renderNativeCatalog(restoredEntries, {
        unavailable: !snapshot.usable || scopedObservation?.hasSkill !== true,
        update: true
      }),
      { own: false, update: true }
    );
    return { ...decision, messages: [...withoutOwnDrafts, restored] };
  }

  async inspect(agent, { signal } = {}) {
    const state = this.#stateFor(agent);
    const snapshot = await this.#snapshot(agent, signal, state);
    const observation = state.observation ?? state.lastAcceptedObservation;
    const policy = this.#policy(agent, observation, snapshot);
    const metadata = snapshot.skills.map(({ name, description, whenToUse }) => ({ name, description, whenToUse }));
    const hasNativeSkill = observation?.hasSkill === true && observation.cwd === snapshot.cwd;
    const cachedNativeView = state.nativeView && state.nativeView.cwd === snapshot.cwd && state.nativeView.revision === snapshot.revision
      ? state.nativeView.entries
      : null;
    const nativeEntries = hasNativeSkill
      ? cachedNativeView ?? (snapshot.usable ? entriesFor(snapshot.skills) : [])
      : [];
    const visibleNames = new Set(nativeEntries.map((entry) => entry.name));
    const visibleDescriptions = new Map(nativeEntries.map((entry) => [entry.name, entry.description]));
    const visibleSkills = snapshot.skills
      .filter((skill) => visibleNames.has(skill.name))
      .map((skill) => ({ ...skill, description: visibleDescriptions.get(skill.name) }));
    const baselineText = renderNativeCatalog(nativeEntries, { update: false, unavailable: !snapshot.usable });
    const visibleText = policy.active
      ? renderRouterCatalog(entriesFor(visibleSkills.filter((skill) => policy.settings.pinnedSkills.includes(skill.name))))
      : baselineText;
    return {
      skills: snapshot.skills.map(copySkill),
      status: { active: policy.active, reason: policy.reason },
      metrics: {
        skillCount: snapshot.skills.length,
        metadataBytes: Buffer.byteLength(JSON.stringify(metadata), 'utf8'),
        baselineBytes: Buffer.byteLength(baselineText, 'utf8'),
        visibleBytes: Buffer.byteLength(visibleText, 'utf8')
      }
    };
  }

  disposeAgent(agent) {
    if (agent && (typeof agent === 'object' || typeof agent === 'function')) this.#agents.delete(agent);
  }
}
