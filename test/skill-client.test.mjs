import assert from 'node:assert/strict';
import test from 'node:test';

let skillClient;
let skillClientApi;
try {
  skillClient = await import('../src/skill-client.mjs');
} catch (error) {
  if (error?.code !== 'ERR_MODULE_NOT_FOUND') throw error;
}
try {
  skillClientApi = await import('../src/skill-client-api.mjs');
} catch (error) {
  if (error?.code !== 'ERR_MODULE_NOT_FOUND') throw error;
}

test('skill management API sends JSON through skillRouter and forwards cancellation', async () => {
  assert.equal(typeof skillClientApi?.createSkillManagementApi, 'function', 'the skill management API should be available');

  const calls = [];
  const api = skillClientApi.createSkillManagementApi({
    skillRouter: {
      async invoke(...args) {
        calls.push(args);
        return { ok: true, value: '{"revision":4,"settings":{"enabled":true,"pinnedSkills":["review"]}}' };
      },
    },
  });
  const signal = new AbortController().signal;
  assert.deepEqual(await api('snapshot', { sessionId: 'session-4' }, signal), {
    revision: 4,
    settings: { enabled: true, pinnedSkills: ['review'] },
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], 'snapshot');
  assert.equal(calls[0][1], '{"sessionId":"session-4"}');
  assert.equal(calls[0][2], signal);
});

test('skill management API rejects a missing namespace and failed or malformed responses', async () => {
  assert.equal(typeof skillClientApi?.createSkillManagementApi, 'function', 'the skill management API should be available');
  assert.throws(() => skillClientApi.createSkillManagementApi({}), /skillRouter\.invoke/);

  const rejected = skillClientApi.createSkillManagementApi({
    skillRouter: { async invoke() { return { ok: false, error: Object.assign(new Error('denied'), { code: 'permission-denied' }) }; } },
  });
  await assert.rejects(rejected('snapshot'), { code: 'permission-denied' });

  const malformed = skillClientApi.createSkillManagementApi({
    skillRouter: { async invoke() { return { ok: true, value: '{bad json' }; } },
  });
  await assert.rejects(malformed('snapshot'), SyntaxError);
});

test('skill page shows summary limits and warnings without legacy pin controls', () => {
  assert.equal(typeof skillClient?.createSkillRouterPage, 'function', 'the skill management page should be available');
  const snapshot = {
    revision: 4,
    settings: { enabled: true, maxChars: 80, budget: 4096, pinnedSkills: ['review'] },
    sessions: [{ id: 'session-4', label: '当前会话' }],
    selectedSessionId: 'session-4',
    skills: [{ name: 'review', description: 'Review code', whenToUse: 'When code changes', invocation: { modelInvocable: true } }],
    status: { active: true, reason: 'absent', pendingRefresh: true },
    metrics: { overBudget: true, metadataBytes: 4, baselineBytes: 12, visibleBytes: 8 },
  };
  const states = [snapshot, snapshot.settings, 'session-4', '', false, false, '', '', false];
  let cursor = 0;
  const fakeReact = {
    Fragment: Symbol('Fragment'),
    createElement(type, props, ...children) {
      return { type, props: { ...props, children: children.length === 1 ? children[0] : children } };
    },
    useState(initial) {
      const index = cursor++;
      return [index < states.length ? states[index] : initial, () => {}];
    },
    useRef(current) { return { current }; },
    useId() { return 'fixture'; },
    useEffect() {},
  };
  const Page = skillClient.createSkillRouterPage(fakeReact, {}, async () => ({}));
  const tree = Page();
  const find = (node, predicate) => {
    if (!node || typeof node !== 'object') return undefined;
    if (predicate(node)) return node;
    const children = node.props?.children;
    for (const child of Array.isArray(children) ? children : [children]) {
      const result = find(child, predicate);
      if (result) return result;
    }
    return undefined;
  };
  const textContent = node => {
    if (node == null || typeof node === 'boolean') return '';
    if (typeof node === 'string' || typeof node === 'number') return String(node);
    if (Array.isArray(node)) return node.map(textContent).join('');
    return textContent(node.props?.children);
  };

  assert.match(textContent(tree), /本地精简/);
  assert.match(textContent(tree), /目录待刷新/);
  snapshot.status = { active: false, reason: 'unknown', detail: 'source',
    sourceIssue: { provider: 'local-addon', reason: 'directory' } };
  cursor = 0;
  assert.match(textContent(Page()), /local-addon · 仅提供资源目录/);
  assert.match(textContent(tree), /已超出预算/);
  assert.match(textContent(tree), /每条摘要上限/);
  assert.equal(find(tree, node => node.props?.['aria-label'] === '常驻 review'), undefined);
});
