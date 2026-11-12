import test from 'node:test';
import assert from 'node:assert/strict';
import { RerankClient } from '../src/rerank.mjs';
const candidates = [{ name: 'read', description: '读取文件' }, { name: 'git_diff', description: '查看差异' }];
const config = { enabled: true, endpoint: 'https://example.invalid/rerank', model: 'rank-model', timeoutMs: 3000 };
const client = fetchImpl => new RerankClient({ getSettings: () => ({ rerank: config }), resolveKey: async () => 'test-key-never-echo', fetchImpl });

test('default disabled mode makes zero network/credential calls', async () => {
  const c = new RerankClient({ getSettings: () => ({ rerank: { ...config, enabled: false } }), resolveKey: () => assert.fail('key lookup'), fetchImpl: () => assert.fail('network') });
  assert.equal((await c.rank({ query: '文件', candidates })).mode, 'main');
});
test('dedicated protocol sends only compact candidates, reads key per call and validates ranking', async () => {
  let calls = 0;
  const c = client(async (endpoint, options) => {
    calls++;
    assert.equal(endpoint, config.endpoint);
    assert.equal(options.headers.authorization, 'Bearer test-key-never-echo');
    assert.equal(options.redirect, 'error');
    assert.deepEqual(JSON.parse(options.body), { model: 'rank-model', query: '差异', documents: ['read: 读取文件', 'git_diff: 查看差异'], top_n: 2 });
    return Response.json({ results: [{ index: 1, relevance_score: 0.9 }, { index: 0, relevance_score: 0.1 }] });
  });
  const result = await c.rank({ query: '差异', candidates });
  assert.equal(result.matches[0].name, 'git_diff');
  assert.equal(result.mode, 'rerank');
  assert.equal(calls, 1);
  assert.ok(!JSON.stringify(c.status).includes('test-key'));
});
for (const status of [401, 429, 500]) test(`HTTP ${status} falls back without echoing raw provider text or retrying`, async () => {
  let calls = 0;
  const c = client(async () => { calls++; return new Response('secret provider text', { status }); });
  const result = await c.rank({ query: 'x', candidates });
  assert.deepEqual(result.matches, candidates);
  assert.equal(result.failure, `http_${status}`);
  assert.equal(result.mode, 'main');
  assert.equal(calls, 1);
  assert.ok(!JSON.stringify(c.status).includes('secret'));
});
for (const data of [null, {}, { results: [] }, { results: [{ index: 99, relevance_score: 1 }] }, { results: [{ index: 0, relevance_score: '1' }] }, { results: [{ index: 0, relevance_score: 1 }, { index: 0, relevance_score: 0 }] }]) test(`invalid rerank result ${JSON.stringify(data)} falls back`, async () => {
  assert.equal((await client(async () => Response.json(data)).rank({ query: 'x', candidates })).failure, 'invalid_response');
});
test('malformed JSON, oversized response and disconnected service fall back', async () => {
  for (const response of [new Response('not json'), new Response('x'.repeat(1024 * 1024 + 1))]) {
    assert.equal((await client(async () => response).rank({ query: 'x', candidates })).failure, 'invalid_response');
  }
  assert.equal((await client(async () => { throw new Error('secret network details'); }).rank({ query: 'x', candidates })).failure, 'network_error');
});
test('timeout falls back but explicit user cancellation remains cancellation', async () => {
  const c = client((_url, { signal }) => new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true })));
  const timed = await c.rank({ query: 'x', candidates, config: { ...config, timeoutMs: 10 } });
  assert.equal(timed.failure, 'timeout');
  const controller = new AbortController();
  const pending = c.rank({ query: 'x', candidates, signal: controller.signal });
  controller.abort(new Error('user stopped'));
  await assert.rejects(pending, /user stopped/);
  const already = AbortSignal.abort(new Error('already cancelled'));
  await assert.rejects(c.rank({ query: 'x', candidates, signal: already }), /already cancelled/);
});
