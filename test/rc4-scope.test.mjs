import assert from 'node:assert/strict';
import test from 'node:test';
import { defineTool, projectToolSchema } from '@deepseek-ai/dsh-tools';
import { createRuntimeHarness, userMessage } from './skill-runtime-harness.mjs';
import { executeToolCall, selectPtcToolExecutor } from './runtime-host.mjs';

function probe(name) {
  return defineTool({
    name, description: 'Scope fixture', parameters: {},
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: value }],
    },
    execute: () => 'ok',
  });
}

async function capture(harness, agent) {
  const count = harness.adapter.requests.length;
  agent.followup(userMessage('Capture tools.'));
  await agent.whenIdle();
  assert.equal(harness.adapter.requests.length, count + 1);
  return harness.adapter.requests.at(-1).tools.map(tool => tool.name);
}

async function probeAgentScope() {
  const h = await createRuntimeHarness({ withNativeSkill: false });
  try {
    await h.root.plugin({
      name: 'probe-provider', inject: ['tools'],
      apply(ctx) { ctx.tools.register(probe('probe_tool')); },
    });
    const a = await h.createAgent({ setup(ctx) { ctx.tools.register(probe('own_tool')); } });
    const b = await h.createAgent();
    const child = await h.createAgent({ parentAgent: a });
    const ptc = await h.createAgent({ setup: selectPtcToolExecutor });
    const definition = h.root.tools.getAll(a).find(tool => tool.name === 'probe_tool');
    assert.equal(projectToolSchema(definition, false).name, 'probe_tool');
    const release = a.ctx.tools.restrict({ deny: ['probe_tool', 'own_tool'] });
    const aCaptured = await capture(h, a);
    const bCaptured = await capture(h, b);
    assert.ok(aCaptured.includes('own_tool'));
    assert.ok((await capture(h, child)).includes('probe_tool'));
    assert.deepEqual(await capture(h, ptc), ['run_code']);
    release();
    const aReleased = await capture(h, a);
    const result = await executeToolCall(h.root, { callId: 'probe-call', name: 'probe_tool', args: {}, agent: a });
    assert.equal(result.isError, false);
    h.root.on('tools/pre-execute', async () => ({ kind: 'ask', reason: 'scope probe' }));
    const denied = await executeToolCall(h.root, { callId: 'probe-approval', name: 'probe_tool', args: {}, agent: a });
    assert.equal(denied.isError, true);
    assert.equal(denied.error.info.code, 'APPROVAL_UNAVAILABLE');
    return { aCaptured, bCaptured, aReleased, available: true, reason: undefined };
  } finally {
    await h.close();
  }
}

test('rc.4 isolates inherited tool masks and releases them before the next request', async () => {
  const r = await probeAgentScope();
  assert.deepEqual([r.aCaptured, r.bCaptured, r.aReleased].map(a => a.includes('probe_tool')), [false, true, true]);
});
