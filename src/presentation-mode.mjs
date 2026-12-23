// Inspect only the current scope. A server namespace alone is not provenance.
import { detectToolHub } from './routing-facts.mjs';

export function projectSchema({ name, description, parameters, deferLoading }) {
  return { name, description, parameters, ...(deferLoading === true ? { deferLoading } : {}) };
}

function hubEndpoint(config) {
  if (config?.transport !== 'streamable-http' || typeof config.url !== 'string') return false;
  try {
    const url = new URL(config.url);
    return !url.username && !url.password && ['http:', 'https:'].includes(url.protocol) &&
      ['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname) &&
      /^\/mcp\/magpie\/hub\/dsh\/?$/u.test(url.pathname);
  } catch { return false; }
}

const pair = ['find_tools', 'call_tool'];

export function toolHubFor(ctx, definitions, observation = {}) {
  const instances = [];
  const namespaces = new Map();
  const candidates = definitions.filter(({ name }) => /(?:^|__)(?:find_tools|call_tool)$/u.test(name));
  const byName = new Map(candidates.map(tool => [tool.name, tool]));
  function inspect(config, connected, handle) {
    const server = config?.serverName;
    if (typeof server === 'string') namespaces.set(server, (namespaces.get(server) ?? 0) + 1);
    const trusted = hubEndpoint(config);
    if (!trusted && server !== 'magpie') return;
    if (trusted) {
      observation.magpieEndpoint = true;
      (observation.hubs ??= []).push({
        server, connected, onDemand: config.toolLoading === 'on-demand',
        registers: typeof handle?.registers === 'function' ? handle.registers.bind(handle) : undefined,
      });
    }
    // rc.4 exposes plain status snapshots to unrelated plugins, not the owning
    // MCP handle. Without an identity check, a matching pair is only a hint.
    const verifies = typeof handle?.registers === 'function';
    const tools = new Map();
    for (const raw of pair) {
      const name = 'mcp__' + server + '__' + raw;
      const def = byName.get(name);
      if (def) tools.set(def, raw);
    }
    instances.push({ trusted: trusted && verifies, connected, tools, registers: handle?.registers?.bind(handle) });
  }
  try {
    const loader = ctx.get('loader');
    if (loader) for (const entry of loader.entries()) {
      if (entry.options?.name !== '@deepseek-ai/dsh-mcp-client' || entry.disabled === true) continue;
      inspect(entry.options.config, entry.fiber?.state === 2);
    }
    const manager = ctx.get('mcpManager');
    if (manager) {
      const servers = manager.config?.servers?.get?.();
      for (const row of manager.list()) {
        if (row.status?.state === 'disabled') continue;
        const config = servers?.[row.name];
        const status = row.status?.current?.() ?? row.status;
        inspect({ ...config, serverName: row.name }, status?.state === 'connected', row.status);
      }
    }
  } catch {
    observation.hubs = [];
    return 'unknown';
  }
  observation.ambiguous = observation.hubs?.some(hub => namespaces.get(hub.server) > 1) ?? false;
  // Unattributed discovery tools, even from different servers, must never trigger a takeover.
  return detectToolHub(definitions, { complete: candidates.length === 0, instances });
}

// rc.4 reserves mcp__ for MCP projections, including shortened and renamed tools.
// This only opts a declaration out of local loading. It never grants access.
export function hostManaged({ name, deferLoading }) {
  return name.startsWith('mcp__') || name === 'load_tools' || deferLoading === true;
}

export function officialTools(definitions) {
  return new Set(definitions.filter(hostManaged).map(tool => tool.name));
}
