import { RouterController } from './controller.mjs';
import { SkillRouterController } from './skill-controller.mjs';
import { SEARCH_TOOL, LOAD_TOOL } from './engine.mjs';
import { mountManagementApi } from './remote.mjs';
import { presentationModeTracker } from './presentation-mode.mjs';
import { clearNativeDescribe, nativeDescribeCapture, prepareNativeExecutor, setNativeDescribe } from './native-executor.mjs';

export const name = 'dsh-tool-router';
export const inject = ['tools', 'systemPrompt', 'credentials', 'profileContext', 'typert', 'skills'];
const output = { schema: {}, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] };
const defineTool = definition => definition;

export async function apply(ctx) {
  const profile = ctx.get('profileContext');
  if (!profile?.dir) throw new Error('dsh-tool-router 需要受管理的 profileContext.dir');
  const controller = new RouterController(ctx, profile.dir);
  const skillController = new SkillRouterController(ctx, profile.dir);
  const { engine } = controller;
  const nativeAgents = new Set();
  const nativeAttachments = new WeakMap();
  const collision = [SEARCH_TOOL, LOAD_TOOL].filter(tool => ctx.tools.get(tool));
  if (collision.length) controller.runtimeConflicts.push(`路由入口重名：${collision.join(', ')}`);
  if (!collision.length) {
    ctx.tools.register(defineTool({
      name: SEARCH_TOOL,
      description: 'Search the compact catalog of currently permitted deferred tools. Returns names and summaries, never activates tools. Then choose a tool and call tool_router_load. Chinese and English queries are supported; empty/no-match queries browse the catalog.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string' },
          group: { type: 'string' },
          source: { type: 'string' },
          cursor: { type: 'string' },
          limit: { type: 'integer' },
        },
        additionalProperties: false,
      },
      output,
      execute: (args, exec) => exec.agent ? engine.search(exec.agent, args, { signal: exec.signal }) : { status: 'inactive', reason: '需要 Agent 会话' },
    }));
    ctx.tools.register(defineTool({
      name: LOAD_TOOL,
      description: 'Load one tool by its exact name for the NEXT model step. The result reports status and bytes, not the full schema. After this result, make a later ordinary call using the original tool name and parameters. This never executes the target tool.',
      parameters: {
        type: 'object',
        properties: { name: { type: 'string' } },
        required: ['name'],
        additionalProperties: false,
      },
      output,
      execute: (args, exec) => exec.agent ? engine.load(exec.agent, args) : { status: 'inactive', reason: '需要 Agent 会话' },
    }));
  }
  let removeSkillSearch;
  let existingSkillSearch;
  try { existingSkillSearch = ctx.tools.get('skill_search'); }
  catch { skillController.runtimeConflicts.push('skill_search-registration'); }
  if (existingSkillSearch === undefined && skillController.runtimeConflicts.length === 0) {
    try { removeSkillSearch = ctx.tools.register(skillController.searchTool); }
    catch { skillController.runtimeConflicts.push('skill_search-registration'); }
  }
  const attachNativeRouter = agent => {
    if (typeof ctx.tools?.modeFor === 'function') return undefined;
    let pending = nativeAttachments.get(agent);
    if (pending) return pending;
    pending = (async () => {
      const adapter = await prepareNativeExecutor(ctx, agent);
      if (!adapter) return;
      setNativeDescribe(agent, native => {
        const presentation = engine.assemble(agent, { tools: native.schemas, contexts: [] });
        return { schemas: presentation.tools, contexts: presentation.contexts ?? [] };
      });
      nativeAgents.add(agent);
    })().finally(() => nativeAttachments.delete(agent));
    nativeAttachments.set(agent, pending);
    return pending;
  };
  ctx.on('agent/disposed', ({ agent }) => {
    clearNativeDescribe(agent);
    nativeAgents.delete(agent);
  });
  ctx.on('system-prompt/assemble', async (_assembly, context, next) => {
    const settled = await next();
    const agent = context?.scope;
    if (!agent?.ctx) return settled;
    presentationModeTracker.observe(ctx.tools, agent, settled);
    const capture = nativeDescribeCapture(agent);
    const signal = context?.signal;
    let cwd;
    try {
      const workingDirectory = ctx.get('workingDirectory');
      const ensure = workingDirectory?.ensure;
      cwd = typeof ensure === 'function'
        ? await ensure.call(workingDirectory, agent, signal)
        : agent?.session?.header?.cwd;
    } catch (error) {
      if (signal?.aborted || error?.name === 'AbortError' || error?.code === 'ABORT_ERR') throw error;
      cwd = undefined;
    }
    skillController.engine.observeAssembly(agent, {
      ...settled,
      ...(capture ? { tools: capture.visibleSchemas } : {}),
      cwd,
    });
    if (!capture) return settled;
    controller.observe(agent, { tools: capture.originalSchemas });
    const contexts = Array.isArray(settled.contexts) ? settled.contexts : [];
    const routerContext = capture.contexts.find(item => item?.name === 'dsh-tool-router');
    return {
      ...settled,
      contexts: routerContext
        ? [...contexts.filter(item => item?.name !== 'dsh-tool-router'), routerContext]
        : contexts,
    };
  }, { prepend: true });
  ctx.on('agent/pre-step', async (payload, next) => {
    const decision = await next();
    return skillController.engine.filterPreStep(payload, decision);
  }, { prepend: true });
  ctx.on('agent/disposed', ({ agent }) => skillController.disposeAgent(agent));
  ctx.on('agent/pre-step', async (payload, next) => {
    try {
      return await next();
    } finally {
      engine.markNextStep(payload.agent);
    }
  });
  ctx.on('system-prompt/assemble', async (_assembly, context, next) => {
    const settled = await next();
    const agent = context.scope;
    if (!agent?.ctx) return settled;
    controller.observe(agent, settled);
    return engine.assemble(agent, settled);
  });
  ctx.tools.guard(exec => exec.agent ? engine.guard(exec.agent, exec.name) : undefined);
  ctx.on('tools/execute', async (exec, next) => {
    if (!exec.agent) return next();
    engine.executionStart(exec.agent, exec.name);
    try { return await next(); } finally { engine.executionEnd(exec.agent, exec.name); }
  });
  ctx.on('agent/disposed', ({ agent }) => engine.disposeAgent(agent));
  ctx.on('agent/created', ({ agent }) => attachNativeRouter(agent));
  const liveAgents = ctx.get('agents')?.list?.() ?? [];
  for (const agent of liveAgents) await attachNativeRouter(agent);
  mountManagementApi(ctx, controller, skillController);
  return () => {
    for (const agent of nativeAgents) clearNativeDescribe(agent);
    nativeAgents.clear();
    return removeSkillSearch?.();
  };
}
