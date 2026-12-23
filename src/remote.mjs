import { TYPERT } from './remote-schema.mjs';

const SKILL_REMOTE_ERRORS = new Map([
  ['INVALID_ARGUMENT', '管理参数无效。'],
  ['INVALID_REVISION', '配置版本无效。'],
  ['REVISION_CONFLICT', '设置已在其他位置变化，请读取最新版本后再保存。'],
  ['PERSIST_FAILED', '设置保存失败，原设置仍保留。']
]);

class RemoteError extends Error {
  constructor(code, message, details, options) {
    super(message, options);
    this.code = code;
    this.details = details;
    this.name = 'RemoteError';
    this.isDSHRemoteError = true;
  }
}

function provideInvocationAccessor(ctx) {
  const root = ctx[ctx.constructor.root];
  if (Object.hasOwn(root.reflect.props, 'invocation')) return;
  root.accessor('invocation', { get: () => undefined });
}

function hostServiceBase(ctx) {
  for (const name of ['credentials', 'tools']) {
    let prototype = Object.getPrototypeOf(ctx.get(name));
    while (prototype && prototype !== Object.prototype) {
      if (prototype.constructor?.name === 'Service') return prototype.constructor;
      prototype = Object.getPrototypeOf(prototype);
    }
  }
  throw new Error('dsh-tool-router cannot resolve the host Cordis Service base');
}

export function createToolRouterRemote(ctx, controller) {
  provideInvocationAccessor(ctx);
  const ServiceBase = hostServiceBase(ctx);
  return new (class ToolRouterRemote extends ServiceBase {
    constructor() {
      super(ctx, 'toolRouter');
      this.controller = controller;
      this.typertRemote = Object.freeze({ service: this, serviceKey: this.name, namespace: this.name });
    }

    async invoke(method, payload, signal) {
      // A peer identity is host-established; wire callers cannot assert owner.
      if (this.ctx.invocation?.peer?.principal?.kind !== 'owner') throw new RemoteError('permission-denied', '仅宿主所有者可以管理工具路由');
      signal?.throwIfAborted();
      let args;
      try { args = JSON.parse(payload); } catch { throw new RemoteError('invalid-argument', '管理参数不是有效 JSON'); }
      try {
        return JSON.stringify(await controller.invoke(method, args, signal));
      } catch (error) {
        signal?.throwIfAborted();
        // Controller errors are deliberately value-free; never forward provider errors.
        throw new RemoteError('invalid-argument', error.message ?? '工具路由操作失败');
      }
    }
  })();
}

export function createSkillRouterRemote(ctx, controller) {
  provideInvocationAccessor(ctx);
  const ServiceBase = hostServiceBase(ctx);
  return new (class SkillRouterRemote extends ServiceBase {
    constructor() {
      super(ctx, 'skillRouter');
      this.controller = controller;
      this.typertRemote = Object.freeze({ service: this, serviceKey: this.name, namespace: this.name });
    }

    async invoke(method, payloadJSON, signal) {
      if (this.ctx.invocation?.peer?.principal?.kind !== 'owner') throw new RemoteError('permission-denied', '仅宿主所有者可以管理技能路由');
      signal?.throwIfAborted();
      if (typeof payloadJSON !== 'string') throw new RemoteError('INVALID_ARGUMENT', SKILL_REMOTE_ERRORS.get('INVALID_ARGUMENT'));
      let args;
      try { args = JSON.parse(payloadJSON); } catch { throw new RemoteError('INVALID_ARGUMENT', SKILL_REMOTE_ERRORS.get('INVALID_ARGUMENT')); }
      if (args === null || typeof args !== 'object' || Array.isArray(args)) throw new RemoteError('INVALID_ARGUMENT', SKILL_REMOTE_ERRORS.get('INVALID_ARGUMENT'));
      try {
        const value = await controller.invoke(method, args, signal);
        signal?.throwIfAborted();
        return JSON.stringify(value);
      } catch (error) {
        signal?.throwIfAborted();
        const code = typeof error?.code === 'string' && SKILL_REMOTE_ERRORS.has(error.code)
          ? error.code
          : 'INVALID_ARGUMENT';
        throw new RemoteError(code, SKILL_REMOTE_ERRORS.get(code));
      }
    }
  })();
}

export function mountManagementApi(ctx, controller, skillController) {
  ctx.typert.register(TYPERT);
  const toolRouter = createToolRouterRemote(ctx, controller);
  const skillRouter = skillController ? createSkillRouterRemote(ctx, skillController) : undefined;
  return { toolRouter, ...(skillRouter ? { skillRouter } : {}) };
}
