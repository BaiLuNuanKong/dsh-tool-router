export function createManagementApi(remote) {
  if (!remote?.toolRouter || typeof remote.toolRouter.invoke !== 'function') {
    throw new TypeError('Remote 中缺少 toolRouter.invoke');
  }
  return async (method, args = {}, signal) => {
    const result = await remote.toolRouter.invoke(method, JSON.stringify(args), signal);
    if (!result || result.ok !== true) throw result?.error ?? new Error('工具路由管理请求失败');
    if (typeof result.value !== 'string') throw new TypeError('工具路由管理响应不是 JSON 文本');
    return JSON.parse(result.value);
  };
}
