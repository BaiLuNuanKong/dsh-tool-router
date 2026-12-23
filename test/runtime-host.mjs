import ToolRuntime from '@deepseek-ai/dsh-tools';
import * as NativeRegistry from '@deepseek-ai/dsh-tool-registry-native';
import { PtcToolRegistry } from '@deepseek-ai/dsh-tool-registry-ptc';

export async function installToolRuntime(ctx) {
  const fiber = ctx.plugin(ToolRuntime, {});
  await fiber;
  await ctx.plugin(NativeRegistry, {});
  return fiber.ctx.get('tools');
}

export async function selectPtcToolExecutor(ctx) {
  await ctx.plugin({
    name: 'skill-router-test-ptc-mode',
    inject: ['tools', 'systemPrompt'],
    apply(scopedCtx) {
      // Schema-only fixture. No program is executed.
      new PtcToolRegistry(scopedCtx, {
        name: 'run_code', host: 'bound',
        runtime: { language: 'typescript', programFormat: 'function-body' },
      }).mountRoot();
    },
  });
}

export async function executeToolCall(ctx, { callId, name, args, agent, signal = new AbortController().signal }) {
  const batch = await ctx.tools.execute({
    calls: [{ type: 'tool-call', id: callId, name, arguments: JSON.stringify(args) }],
    agent,
    signal,
  });
  const settled = batch.results.find(result => result.callId === callId);
  if (!settled) throw new Error(`tool batch did not return call ${callId}`);
  return settled.result;
}
