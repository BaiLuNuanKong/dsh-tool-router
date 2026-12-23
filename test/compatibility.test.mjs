import test from 'node:test';
import assert from 'node:assert/strict';
import { toolHubFor, officialTools, projectSchema } from '../src/presentation-mode.mjs';
import { projectToolSchema } from '@deepseek-ai/dsh-tools';

const pair = ['find_tools', 'call_tool'].map(raw => ({ name: 'mcp__bird__' + raw }));
const server = { name: '@deepseek-ai/dsh-mcp-client', config: {
  transport: 'streamable-http', serverName: 'bird', url: 'http://localhost:1234/mcp/magpie/hub/dsh' } };
function host(active, options = server) {
  return {
    get: key => key === 'loader' ? { entries: () => [{ options, fiber: { state: active ? 2 : 0 } }] } : undefined,
    tools: { get: name => pair.find(tool => tool.name === name) },
  };
}

test('a connected scoped pair requires a trusted endpoint and matching registered identities', () => {
  const ctx = host(true);
  // A static plugin may be active while disconnected. The snapshot lacks ownership.
  assert.equal(toolHubFor(ctx, pair), 'unknown');
  const status = { current: () => ({ state: 'connected' }), registers: def => pair.includes(def) };
  const manager = { list: () => [{ name: 'bird', status }], config: { servers: { get: () => ({ bird: server.config }) } } };
  const managed = { ...ctx, get: key => key === 'mcpManager' ? manager : undefined };
  assert.equal(toolHubFor(managed, pair), 'active');
  status.registers = def => def === pair[0];
  assert.equal(toolHubFor(managed, pair), 'unknown');
  status.current = () => ({ state: 'reconnecting' });
  status.registers = def => pair.includes(def);
  assert.equal(toolHubFor(managed, pair), 'unknown');
  assert.equal(toolHubFor(host(false), pair), 'unknown');
  assert.equal(toolHubFor(ctx, [pair[0]]), 'unknown');
  assert.equal(toolHubFor(ctx, []), 'unknown');
  assert.equal(toolHubFor(ctx, pair.map(def => ({ ...def }))), 'unknown');
  assert.equal(toolHubFor(host(true, { ...server, config: { ...server.config, url: 'https://example.org/mcp/magpie/hub/dsh' } }), pair), 'unknown');
  assert.equal(toolHubFor({ get() {} }, pair), 'unknown');
  assert.equal(toolHubFor({ get() {} }, []), 'absent');
});

test('all MCP namespaces stay with the host, including eager and native deferred entries', () => {
  const definitions = ['mcp__one__load_tools', 'mcp__one__read', 'mcp__two__read'].map(name => ({ name }));
  definitions.push({ name: 'lazy', deferLoading: true });
  assert.deepEqual([...officialTools(definitions)], ['mcp__one__load_tools', 'mcp__one__read', 'mcp__two__read', 'lazy']);
});

test('schema projection matches rc4 without leaking execution functions', () => {
  const definition = { name: 'probe', parameters: {}, description: '中文', deferLoading: true, execute() {} };
  assert.deepEqual(projectSchema(definition), projectToolSchema(definition, false));
});
