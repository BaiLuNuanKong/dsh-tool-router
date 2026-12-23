import { policyFor } from './config.mjs';
import { magpieRoute } from './magpie.mjs';
import { decideRoutes } from './routing-policy.mjs';
import { officialTools, projectSchema, toolHubFor } from './presentation-mode.mjs';

// rc.4 captures the tool step before prompt assembly. Only scope effects installed
// before capture affect it. Never replace the root, dispatch or approval pipeline.
export class NativeRoutes {
  constructor(ctx, controller, entries) {
    this.ctx = ctx;
    this.controller = controller;
    this.entries = entries;
    this.states = new Map();
    this.busy = false;
    this.closed = false;
    try {
      // Offer local discovery only to eligible viewers, never to a PTC root.
      const list = scope => scope === undefined || this.states.get(scope)?.offer ? entries : [];
      ctx.tools.include({
        get: (name, scope) => list(scope).find(entry => entry.name === name),
        getAll: list,
      });
    } catch {
      controller.runtimeConflicts.push('router-registration');
    }
  }

  releaseToolRoute(agent) {
    const state = this.states.get(agent);
    this.states.delete(agent);
    if (!state) return;
    try { state.release?.(); } finally { this.controller.engine.disposeAgent(agent); }
  }

  refreshAll() {
    if (this.closed || this.busy) return;
    for (const agent of this.states.keys()) this.refreshToolRoute(agent);
  }

  refreshToolRoute(agent) {
    if (this.closed || this.busy || !agent?.ctx) return;
    const { ctx, controller } = this;
    const state = this.states.get(agent) ?? {};
    this.states.set(agent, state);
    this.busy = true;
    try {
      state.release?.();
      state.release = undefined;
      state.offer = false;
      const preset = controller.presetOf(agent);
      if (state.preset !== undefined && state.preset !== preset) controller.engine.markNextStep(agent);
      state.preset = preset;
      const defs = ctx.tools.getAll(agent);
      const native = !defs.some(tool => tool.name === 'run_code');
      state.mode = native ? 'native' : 'ptc';
      state.catalog = defs.map(projectSchema);
      const conflict = controller.conflicts(agent).length > 0;
      const observation = {};
      const settings = controller.store.get();
      const routes = decideRoutes({
        native, toolConflict: conflict, toolHub: toolHubFor(ctx, defs, observation),
        toolsEnabled: settings.routingEnabled !== false,
      });
      state.route = { tools: routes.tools, toolReason: controller.store.error ? 'config-error' : routes.toolReason };
      if (state.route.toolReason === 'coexist' && observation.magpieEndpoint) {
        state.route.toolReason = 'magpie-unverified';
      }
      if (state.route.tools === 'local') {
        state.offer = true;
        const allowed = ctx.tools.getAll(agent);
        if (this.entries.every(entry => allowed.includes(entry)) && typeof agent.ctx.tools.restrict === 'function') {
          state.catalog = allowed.map(projectSchema);
          state.route.magpie = magpieRoute(ctx, allowed, observation, policyFor(settings, preset));
        } else {
          state.offer = false;
          state.route = { tools: 'native', toolReason: 'unknown' };
        }
      }
      state.exempt = officialTools(state.catalog);
      for (const name of state.route.magpie?.shortcuts?.keys() ?? []) state.exempt.delete(name);
      const projected = controller.engine.assemble(agent, { tools: state.catalog, contexts: [] });
      state.instruction = projected.contexts[0];
      if (!state.offer) return state.route;
      const visible = new Set(projected.tools.map(tool => tool.name));
      const deny = state.catalog.filter(tool => !visible.has(tool.name)).map(tool => tool.name);
      if (deny.length) {
        state.release = agent.ctx.tools.restrict({ deny });
        // Agent-owned entries are intentionally outside the inherited mask.
        // Treat these as native, including the host loader's newly added tools.
        for (const tool of ctx.tools.getAll(agent)) {
          if (!visible.has(tool.name)) state.exempt.add(tool.name);
        }
      }
      return state.route;
    } catch {
      state.offer = false;
      state.catalog = [];
      state.exempt = new Set();
      state.instruction = undefined;
      state.route = { tools: 'native', toolReason: 'unknown' };
      state.release?.();
      state.release = undefined;
      return state.route;
    } finally {
      this.busy = false;
    }
  }

  close() {
    this.closed = true;
    for (const agent of this.states.keys()) this.releaseToolRoute(agent);
  }
}
