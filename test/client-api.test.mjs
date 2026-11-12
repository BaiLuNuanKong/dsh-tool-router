import test from 'node:test';
import assert from 'node:assert/strict';
import { createManagementApi } from '../src/client-api.mjs';

test('client management adapter unwraps RemoteResult and preserves JSON payloads', async () => {
  let received;
  const remote = {
    toolRouter: {
      async invoke(method, payload, signal) {
        received = { method, payload, signal };
        return { ok: true, value: JSON.stringify({ revision: 7 }) };
      },
    },
  };
  const api = createManagementApi(remote);
  const signal = new AbortController().signal;
  assert.deepEqual(await api('snapshot', { presetId: 'standard' }, signal), { revision: 7 });
  assert.deepEqual(received, {
    method: 'snapshot',
    payload: '{"presetId":"standard"}',
    signal,
  });
});

test('client management adapter throws the typed Remote failure', async () => {
  const failure = Object.assign(new Error('permission denied'), { code: 'permission-denied' });
  const remote = {
    toolRouter: {
      async invoke() { return { ok: false, error: failure }; },
    },
  };
  await assert.rejects(() => createManagementApi(remote)('save', {}), error => error === failure);
});

test('client management adapter reports a missing Remote namespace', () => {
  assert.throws(() => createManagementApi({}), /toolRouter\.invoke/);
});
