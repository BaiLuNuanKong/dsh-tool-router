import { isDeepStrictEqual } from 'node:util';

const PTC_TOOL = 'run_code';

function toolName(tool) {
  return tool?.name ?? tool?.function?.name;
}

export class PresentationModeTracker {
  #modes = new WeakMap();

  observe(tools, agent, assembly) {
    if (typeof tools?.modeFor === 'function') return;
    if (!agent || (typeof agent !== 'object' && typeof agent !== 'function')) return;
    if (!Array.isArray(assembly?.tools)) return;

    const presented = assembly.tools;
    if (presented.length === 0) {
      this.#modes.set(agent, 'unavailable');
      return;
    }
    if (presented.some(tool => toolName(tool) === PTC_TOOL)) {
      this.#modes.set(agent, 'ptc');
      return;
    }

    let registered;
    try { registered = tools.schemas(agent); }
    catch { registered = undefined; }
    const byName = new Map(Array.isArray(registered) ? registered.map(schema => [toolName(schema), schema]) : []);
    const directProjection = presented.every(schema => {
      const name = toolName(schema);
      return typeof name === 'string' && byName.has(name) && isDeepStrictEqual(schema, byName.get(name));
    });
    this.#modes.set(agent, directProjection ? 'native' : 'unknown');
  }

  modeFor(tools, agent) {
    if (typeof tools?.modeFor === 'function') return tools.modeFor(agent);
    return this.#modes.get(agent) ?? 'unavailable';
  }

  setMode(agent, mode) {
    if (!agent || (typeof agent !== 'object' && typeof agent !== 'function')) return;
    if (!['native', 'ptc', 'unknown', 'unavailable'].includes(mode)) throw new TypeError(`Unsupported presentation mode: ${mode}`);
    this.#modes.set(agent, mode);
  }
}

export const presentationModeTracker = new PresentationModeTracker();
