// This is a presentation hint, never a new trust or dispatch path. The static
// DSH client has no public ownership handle. Match its visible contract and
// keep the original definitions recoverable through the local loader.
const context7 = ['context7__resolve-library-id', 'context7__query-docs'];

function accepts(tool, fields) {
  const schema = tool?.parameters;
  return tool?.deferLoading !== true && typeof tool?.projectContent === 'function' &&
    schema?.type === 'object' && Object.entries(fields).every(([key, type]) => schema.properties?.[key]?.type === type) &&
    (schema.required === undefined || (Array.isArray(schema.required) && schema.required.every(key => Object.hasOwn(fields, key))));
}

export function magpieRoute(ctx, definitions, observation, policy) {
  const mode = policy.magpieMode ?? 'auto';
  if (mode === 'host') return { status: 'host' };
  const candidates = observation.hubs ?? [];
  if (!candidates.length) return { status: observation.magpieEndpoint ? 'unavailable' : 'absent' };
  if (observation.ambiguous || candidates.length !== 1) return { status: 'ambiguous' };
  const { server, connected, registers, onDemand } = candidates[0];
  if (typeof server !== 'string' || !connected || onDemand || !/^[\w-]{1,32}$/u.test(server) || server.includes('__')) return { status: 'unavailable' };
  const prefix = 'mcp__' + server + '__';
  const scoped = new Map(definitions.map(d => [d.name, d]));
  const status = { status: 'unavailable' };
  // Don't use a similarly named tool from another server, an Agent-local
  // shadow, or a tool removed by the host or disabled in this preset.
  const visible = raw => {
    const name = prefix + raw;
    const tool = scoped.get(name);
    if (!tool || policy.tools[name]?.mode === 'disabled' || ctx.tools.get(name) !== tool) return;
    if (registers && registers(tool) !== true) return;
    return tool;
  };
  try {
    const find = visible('find_tools');
    const call = visible('call_tool');
    if (!accepts(find, { query: 'string', server: 'string' }) || !accepts(call, { name: 'string', arguments: 'object' }) ||
      !find.description?.includes('call_tool') || !call.description?.includes('find_tools') || scoped.has(prefix + 'load_tools')) return status;
    const menu = find.description.split(/\r?\n/u);
    const entry = menu.find(line => /^- context7(?: \([^)]*\))?:/u.test(line));
    const names = entry?.split('Tools: ')[1]?.replace(/\.$/u, '').split(/,\s*/u);
    const [resolve, query] = context7.map(visible);
    const listed = names?.includes('resolve-library-id') && names.includes('query-docs');
    const complete = listed && accepts(resolve, { libraryName: 'string', query: 'string' }) &&
      accepts(query, { libraryId: 'string', query: 'string' });
    // Never suggest an alternate path to a partially restricted direct pair.
    if (!complete && (listed || context7.some(raw => scoped.has(prefix + raw)))) return status;
    const shortcuts = new Map();
    if (mode === 'auto' && complete) {
      for (const tool of [resolve, query]) {
        if (policy.tools[tool.name]?.mode !== 'eager') shortcuts.set(tool.name, tool);
      }
    }
    return {
      status: mode, server, shortcuts, eligible: mode === 'auto' && complete ? [resolve.name, query.name] : [],
      batch: accepts(visible('run_code'), { code: 'string' }),
      misaka: menu.some(line => /^- misakanet(?: \([^)]*\))?:/u.test(line)),
    };
  } catch {
    return status;
  }
}

export function magpieHint(route) {
  if (!route?.server) return '';
  const prefix = 'mcp__' + route.server + '__';
  const example = route.misaka ? 'e.g. server=misakanet, query=""' : 'server + empty query';
  return [
    'For Magpie use ' + prefix + 'find_tools (' + example + ' lists names), then ' + prefix + 'call_tool.',
    route.batch ? 'Use ' + prefix + 'run_code only to batch authorized read-only calls and return needed fields.' : '',
    route.shortcuts.size ? 'For Context7 use the Hub first. To restore direct tools, search locally for context7 and load by exact name.' : '',
    'Respect all restrictions and approvals.',
  ].filter(Boolean).join(' ');
}

const bytes = value => Buffer.byteLength(JSON.stringify(value));

// Count the last captured declarations, not a union of active agents. Store
// numbers and server names only, never a second copy of raw schemas.
export function measureMcp(declared, route) {
  if (!Array.isArray(declared)) return null;
  const mcp = declared.filter(tool => tool.name?.startsWith('mcp__'));
  const servers = new Map();
  for (const tool of mcp) {
    const server = tool.name.split('__')[1];
    if (!servers.has(server)) servers.set(server, []);
    servers.get(server).push(tool);
  }
  const names = new Set(mcp.map(t => t.name));
  const folded = [...(route?.shortcuts?.keys() ?? [])].filter(name => !names.has(name));
  return {
    count: mcp.length, bytes: mcp.length ? bytes(mcp) : 0, folded: folded.length,
    servers: [...servers].map(([name, tools]) => ({ name, count: tools.length, bytes: bytes(tools) })),
  };
}
