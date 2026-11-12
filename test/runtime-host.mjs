import ToolRuntime from '@deepseek-ai/dsh-tools';

export async function installToolRuntime(ctx) {
  const fiber = ctx.plugin(ToolRuntime, {});
  await fiber;
  const tools = fiber.ctx.get('tools');
  if (typeof tools.setExecutor === 'function') {
    const { NativeToolExecutor } = await import('@deepseek-ai/dsh-tool-executor-native');
    tools.setExecutor(new NativeToolExecutor(fiber.ctx));
  }
  return tools;
}

export async function selectPtcToolExecutor(ctx) {
  await ctx.plugin({
    name: 'skill-router-test-ptc-mode',
    inject: ['tools', 'systemPrompt'],
    async apply(scopedCtx) {
      // The scenario only asks the PTC schema projector for an ordinary
      // model request; it never executes run_code.
      scopedCtx.provide('ptcRuntime', { language: 'typescript', programFormat: 'function-body' });
      if (typeof scopedCtx.tools.setExecutor !== 'function') {
        return scopedCtx.tools.presentAs('ptc');
      }

      const { PtcExecutor } = await import('@deepseek-ai/dsh-tool-executor-ptc');
      scopedCtx.tools.setExecutor(new PtcExecutor(scopedCtx));
    },
  });
}

export async function executeToolCall(ctx, { callId, name, args, agent, signal = new AbortController().signal }) {
  if (typeof ctx.tools.setExecutor === 'function') {
    const batch = await ctx.tools.execute({
      calls: [{ type: 'tool-call', id: callId, name, arguments: JSON.stringify(args) }],
      agent,
      signal,
    });
    const settled = batch.results.find(result => result.callId === callId);
    if (!settled) throw new Error(`tool batch did not return call ${callId}`);
    return settled.result;
  }

  return ctx.tools.execute({ callId, name, arguments: args, agent, signal });
}
