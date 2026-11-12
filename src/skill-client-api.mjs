export function createSkillManagementApi(remote) {
  if (!remote?.skillRouter || typeof remote.skillRouter.invoke !== 'function') {
    throw new TypeError('Remote 中缺少 skillRouter.invoke');
  }

  return async (method, args = {}, signal) => {
    const result = await remote.skillRouter.invoke(method, JSON.stringify(args), signal);
    if (!result || result.ok !== true) throw result?.error ?? new Error('技能路由管理请求失败');
    if (typeof result.value !== 'string') throw new TypeError('技能路由管理响应不是 JSON 文本');
    return JSON.parse(result.value);
  };
}
