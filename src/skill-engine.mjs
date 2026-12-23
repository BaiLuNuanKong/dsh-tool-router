import { createHash } from 'node:crypto';
import { realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { detectSkillHub } from './routing-facts.mjs';
import { decideRoutes } from './routing-policy.mjs';
import { summarizeEntries } from './skill-summary.mjs';

function render(entries) {
  const lines = entries.map(({ name, description }) => {
    const escaped = description.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
    return `- \`${name}\`: ${escaped}`;
  });
  return ['<available_skills>', ...lines, '</available_skills>'].join('\n');
}

function latestCatalog(session) {
  if (!Array.isArray(session?.surface?.nodes) || typeof session.eventAt !== 'function') return;
  const visible = new Set(session.surface.nodes);
  for (let index = session.seq - 1; index >= 0; index--) {
    if (!visible.has(index)) continue;
    const event = session.eventAt(index);
    if (event?.type === 'user/message' && event.data?.source?.kind === 'skill-catalog') return event.data;
  }
}

function validEntries(source) {
  return source?.form === 'catalog' && Array.isArray(source.entries)
    && source.entries.every(entry => typeof entry?.name === 'string' && entry.name && typeof entry.description === 'string');
}

function matches(source, entries, scope, incomplete) {
  return validEntries(source) && source.skillRouterScope === scope
    && Boolean(source.incomplete) === Boolean(incomplete)
    && source.entries.length === entries.length && entries.every(({ name, description }, i) =>
      name === source.entries[i].name && description === source.entries[i].description);
}

// rc.4 virtual providers have no file. A missing Magpie installation does
// not excuse a broken skill path, which still has to resolve independently.
const DIRECTORY_PROVIDERS = new Set(['dsh-office', 'dsh-windows-acl', 'dsh-badge']);

async function skillHub(skills, root, resolvePath, onUnknown) {
  const files = [];
  for (const skill of skills) {
    if (!skill.provider || !skill.source) return onUnknown(skill, 'metadata');
    if (skill.resourceBase?.host) return onUnknown(skill, 'remote');
    if (skill.path !== undefined) {
      files.push(skill);
    } else if (skill.provider === 'filesystem') {
      return onUnknown(skill, 'missingPath');
    } else if (skill.resourceBase?.kind === 'directory') {
      // These rc.4 providers keep the bundled instruction file in their
      // private locator. The public directory contains supporting assets.
      if (skill.source !== 'bundled' || !DIRECTORY_PROVIDERS.has(skill.provider)) {
        return onUnknown(skill, 'directory');
      }
    }
  }
  return detectSkillHub(files, {
    routerRoot: root, onUnknown,
    async realpath(path) {
      try {
        return await resolvePath(path);
      } catch (error) {
        if (path === root && error?.code === 'ENOENT') return root;
        throw error;
      }
    }
  });
}

export class SkillRouterEngine {
  #lastRoute = new WeakMap();

  constructor({ getSettings, getSnapshot, getConflicts = () => [], getConfigError = () => false,
    routerRoot = join(homedir(), '.config', 'magpie', 'skill-router'), resolvePath = realpath }) {
    Object.assign(this, { getSettings, getSnapshot, getConflicts, getConfigError, routerRoot, resolvePath });
  }

  async #view(agent, signal, draft) {
    signal?.throwIfAborted();
    let snapshot;
    try {
      snapshot = await this.getSnapshot(agent, signal);
    } catch (error) {
      if (signal?.aborted || error?.name === 'AbortError' || error?.code === 'ABORT_ERR') throw error;
    }
    const scope = createHash('sha256').update(JSON.stringify([
      agent.id, agent.session?.header?.agentPreset, snapshot?.cwd, snapshot?.host
    ])).digest('hex');
    const latest = latestCatalog(agent.session);
    const previous = this.#lastRoute.get(agent);
    // Native pass-through drafts have no router scope. Only trust their
    // visibility boundary when this agent observed that exact ID here.
    const sameScope = latest?.source?.skillRouterScope === scope
      || (latest?.id && previous?.draftId === latest.id && previous.scope === scope);
    const boundary = draft ?? (sameScope && validEntries(latest.source) ? latest.source : undefined);
    const names = boundary && new Set(boundary.entries.map(entry => entry.name));
    const available = snapshot?.cwd && !snapshot.unavailable && Array.isArray(snapshot.skills);
    const candidates = available ? snapshot.skills.filter(skill => !names || names.has(skill?.name)) : [];
    const skills = candidates.filter(s => s?.invocation?.modelInvocable === true);
    const known = available && snapshot.complete === true && !snapshot.host
      && !boundary?.incomplete && candidates.every(s => typeof s?.invocation?.modelInvocable === 'boolean');
    // Keep diagnostics bounded to public provider identifiers in the current scope.
    // Paths, locator data and resolver errors never leave the backend.
    let sourceIssue;
    const unknown = (skill, reason) => {
      const id = skill?.provider;
      const provider = typeof id === 'string' && /^[a-zA-Z0-9_-]{1,64}$/u.test(id) ? id : 'other';
      sourceIssue ??= { provider, reason };
      return 'unknown';
    };
    const hub = known ? await skillHub(skills, this.routerRoot, this.resolvePath, unknown) : 'unknown';
    signal?.throwIfAborted();
    const settings = this.getSettings();
    const policy = decideRoutes({ skillHub: hub, skillsEnabled: settings.enabled,
      skillConflict: this.getConflicts(agent).length > 0 });
    const reason = this.getConfigError() ? 'config-error' : policy.skillReason;
    const detail = reason !== 'unknown' ? undefined
      : snapshot?.host ? 'remote' : !available ? 'unavailable'
        : !snapshot.complete || boundary?.incomplete ? 'incomplete' : 'source';
    const active = reason === 'absent';
    const route = JSON.stringify([scope, reason, settings.maxChars, settings.budget]);
    return { skills, settings, scope, route, active, reason, detail, latest, sourceIssue };
  }

  async filterPreStep({ agent, signal }, decision) {
    if (!agent || signal?.aborted || decision?.kind === 'reject' || !Array.isArray(decision?.messages)) return decision;
    const drafts = decision.messages.filter(m => m?.source?.kind === 'skill-catalog');
    if (drafts.length !== 1) return decision;
    const [draft] = drafts;
    const { source, content } = draft;
    if (draft.role !== 'user' || !validEntries(source) || source.skillRouter) return decision;
    const passThrough = source.incomplete || !source.entries.length;
    const original = passThrough ? undefined : render(source.entries);
    if (!passThrough && (content?.length !== 1 || content[0]?.type !== 'text'
      || typeof content[0].text !== 'string' || !content[0].text.includes(original))) return decision;
    try {
      const { active, scope, skills, settings, route } = await this.#view(agent, signal, source);
      if (signal?.aborted) return decision;
      this.#lastRoute.set(agent, { route, scope, draftId: draft.id });
      if (passThrough || !active) return decision;
      const allowed = new Set(skills.map(skill => skill.name));
      if (source.entries.some(entry => !allowed.has(entry.name))) return decision;
      const { entries } = summarizeEntries(source.entries, settings);
      if (matches(latestCatalog(agent.session)?.source, entries, scope, source.incomplete)) {
        if (signal?.aborted) return decision;
        return { ...decision, messages: decision.messages.filter(message => message !== draft) };
      }
      const text = content[0].text.replace(original, () => render(entries));
      const replacement = { ...draft, source: { ...source, entries, skillRouterScope: scope },
        content: [{ ...content[0], text }] };
      return { ...decision, messages: decision.messages.map(message => message === draft ? replacement : message) };
    } catch {
      return decision;
    }
  }

  async inspect(agent, { signal } = {}) {
    const { skills, settings, route, active, reason, detail, scope, latest, sourceIssue } = await this.#view(agent, signal);
    const previous = this.#lastRoute.get(agent)?.route;
    const pendingRefresh = previous !== undefined ? previous !== route
      : Boolean(latest && (active ? latest.source.skillRouterScope !== scope : latest.source.skillRouterScope));
    const metadata = skills.map(({ name, description = '', whenToUse }) => ({ name, description, whenToUse }));
    const summary = summarizeEntries(metadata, settings);
    return {
      skills,
      status: { active, reason, detail, pendingRefresh, ...(detail === 'source' && sourceIssue ? { sourceIssue } : {}) },
      metrics: {
        skillCount: skills.length, metadataBytes: Buffer.byteLength(JSON.stringify(metadata)),
        baselineBytes: Buffer.byteLength(render(metadata)),
        visibleBytes: Buffer.byteLength(render(active ? summary.entries : metadata)),
        overBudget: active && summary.overBudget
      }
    };
  }

  disposeAgent(agent) {
    this.#lastRoute.delete(agent);
  }
}
