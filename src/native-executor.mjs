import { presentationModeTracker } from './presentation-mode.mjs';

const adapters = new WeakMap();
const DUPLICATE_EXECUTOR_MESSAGE = 'Only one tool executor may be registered in each scope';

/**
 * Probe the public prompt assembly and install an Agent-owned Native executor
 * only when its effective presentation is Native. The executor keeps the
 * official batch implementation; callers may replace only its describe view.
 */
export async function prepareNativeExecutor(ctx, agent) {
  if (typeof ctx.tools?.modeFor === 'function') return undefined;

  const assembly = await ctx.systemPrompt.assemble({ agent, scope: agent });
  presentationModeTracker.observe(ctx.tools, agent, assembly);
  if (presentationModeTracker.modeFor(ctx.tools, agent) !== 'native') return undefined;

  const existing = adapters.get(agent);
  if (existing) return existing;

  const loader = ctx.get('loader');
  const nativeModule = typeof loader?.import === 'function'
    ? await loader.import('@deepseek-ai/dsh-tool-executor-native')
    : await import('@deepseek-ai/dsh-tool-executor-native');
  if (typeof nativeModule?.NativeToolExecutor !== 'function') throw new Error('宿主未导出 NativeToolExecutor');

  const state = { describe: undefined, capture: undefined };
  const NativeToolExecutor = nativeModule.NativeToolExecutor;
  let duplicateExecutor = false;
  const fiber = agent.ctx.inject(['tools', 'systemPrompt'], liveCtx => {
    class RoutedNativeToolExecutor extends NativeToolExecutor {
      describe(definitions) {
        const native = super.describe(definitions);
        state.capture = {
          originalSchemas: native.schemas,
          visibleSchemas: native.schemas,
          contexts: [],
        };
        if (!state.describe) return native;

        const routed = state.describe(native, definitions);
        state.capture = {
          originalSchemas: native.schemas,
          visibleSchemas: routed?.schemas ?? native.schemas,
          contexts: routed?.contexts ?? [],
        };
        return { ...native, schemas: state.capture.visibleSchemas };
      }
    }

    const executor = new RoutedNativeToolExecutor(liveCtx);
    try {
      liveCtx.tools.setExecutor(executor);
      state.executor = executor;
    } catch (error) {
      if (!(error instanceof Error) || error.message !== DUPLICATE_EXECUTOR_MESSAGE) throw error;
      duplicateExecutor = true;
    }
  });
  await fiber;
  if (duplicateExecutor) {
    await fiber.dispose();
    presentationModeTracker.setMode(agent, 'unknown');
    return undefined;
  }

  adapters.set(agent, state);
  return state;
}

export function setNativeDescribe(agent, describe) {
  const state = adapters.get(agent);
  if (!state) return false;
  state.describe = typeof describe === 'function' ? describe : undefined;
  state.capture = undefined;
  return true;
}

export function nativeDescribeCapture(agent) {
  return adapters.get(agent)?.capture;
}

export function clearNativeDescribe(agent) {
  return setNativeDescribe(agent, undefined);
}
