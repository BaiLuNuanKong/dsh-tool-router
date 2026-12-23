import { RouterController } from './controller.mjs';
import { SkillRouterController } from './skill-controller.mjs';
import { SEARCH_TOOL, LOAD_TOOL } from './engine.mjs';
import { mountManagementApi } from './remote.mjs';
import { NativeRoutes } from './native-executor.mjs';
import { projectSchema } from './presentation-mode.mjs';

export const name = 'dsh-tool-router';
export const inject = ['tools', 'systemPrompt', 'credentials', 'profileContext', 'typert', 'skills'];
const output = { schema: {}, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] };

function discovery(controller) {
  const invoke = (method, args, { agent, signal }) => {
    if (!agent) return { status: 'inactive' };
    signal?.throwIfAborted();
    const { engine, routes } = controller;
    routes.refreshToolRoute(agent);
    if (method === 'search') return engine.search(agent, args, { signal });
    const result = engine.load(agent, args);
    if (result.status === 'loaded') routes.refreshToolRoute(agent);
    return result;
  };
  return [{
    name: SEARCH_TOOL,
    description: 'Find loadable local tools by keyword, name or alias. Empty queries browse the catalog.',
    parameters: { type: 'object', additionalProperties: false, properties: {
      query: { type: 'string' }, group: { type: 'string' }, source: { type: 'string' },
      cursor: { type: 'string' }, limit: { type: 'integer' },
    } },
    output, execute: (args, exec) => invoke('search', args, exec),
  }, {
    name: LOAD_TOOL,
    description: 'Load a local catalog tool by exact name. Call the original tool next step.',
    parameters: { type: 'object', additionalProperties: false, required: ['name'], properties: { name: { type: 'string' } } },
    output, execute: (args, exec) => invoke('load', args, exec),
  }];
}

export function apply(ctx) {
  const profile = ctx.get('profileContext');
  if (!profile?.dir) throw new Error('dsh-tool-router 需要受管理的 profileContext.dir');
  const controller = new RouterController(ctx, profile.dir);
  const skillController = new SkillRouterController(ctx, profile.dir);
  const { engine } = controller;
  const routes = new NativeRoutes(ctx, controller, discovery(controller));
  controller.routes = routes;
  const observedSteps = new WeakSet();
  const owners = new WeakMap();

  const attach = agent => {
    if (agent.session) owners.set(agent.session, agent);
    routes.refreshToolRoute(agent);
  };
  ctx.on('agent/created', ({ agent }) => attach(agent));
  ctx.on('session/event', (session, event) => {
    if (event.type === 'step/end' && owners.has(session)) routes.refreshToolRoute(owners.get(session));
  });
  ctx.on('agent/disposed', ({ agent }) => {
    owners.delete(agent.session);
    routes.releaseToolRoute(agent);
    skillController.disposeAgent(agent);
  });
  ctx.on('agent/status', ({ agent, status }) => {
    if (status === 'running') routes.refreshToolRoute(agent);
  });
  ctx.on('tools/change', () => routes.refreshAll());
  ctx.on('mcp-manager/status', () => routes.refreshAll());
  ctx.on('system-prompt/assemble', async (_assembly, context, next) => {
    const settled = await next();
    const agent = context.scope;
    const state = routes.states.get(agent);
    if (!state) return settled;
    const step = context.toolStep;
    const declared = step?.agent === agent ? step.declarations : undefined;
    if (step && step.agent === agent && !observedSteps.has(step)) {
      observedSteps.add(step);
      engine.beginStep(agent);
    }
    engine.observeDeclaration(agent, declared?.map(projectSchema), state.catalog);
    if (!state.instruction || !declared || !routes.entries.every(entry => declared.includes(entry))) return settled;
    return { ...settled, contexts: [...(settled.contexts ?? []), state.instruction] };
  }, { prepend: true });
  ctx.on('agent/pre-step', async (payload, next) => {
    const decision = await next();
    return skillController.engine.filterPreStep(payload, decision);
  }, { prepend: true });
  ctx.tools.guard(exec => exec.agent ? controller.guard(exec.agent, exec.name) : undefined);
  ctx.on('tools/execute', async (exec, next) => {
    if (!exec.agent) return next();
    engine.executionStart(exec.agent, exec.name);
    try { return await next(); } finally { engine.executionEnd(exec.agent, exec.name); }
  });
  for (const agent of ctx.get('agents')?.list?.() ?? []) attach(agent);
  mountManagementApi(ctx, controller, skillController);
  return () => routes.close();
}
