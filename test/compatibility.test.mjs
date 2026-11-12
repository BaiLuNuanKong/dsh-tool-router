import test from 'node:test';
import assert from 'node:assert/strict';
import { defaultSettings } from '../src/config.mjs';
import { RouterController } from '../src/controller.mjs';
import { defaultSkillSettings } from '../src/skill-config.mjs';
import { SkillRouterController } from '../src/skill-controller.mjs';
import { presentationModeTracker } from '../src/presentation-mode.mjs';

const SEARCH = { name: 'tool_router_search', description: 'Search tools', parameters: {} };
const LOAD = { name: 'tool_router_load', description: 'Load a tool', parameters: {} };
const DEFERRED = { name: 'fixture_deferred', description: 'Deferred tool', parameters: {} };
let skillAgentSequence = 0;

function createController({ registries = new Map(), modeFor } = {}) {
  const tools = {
    schemas: agent => registries.get(agent) ?? [],
    get: () => undefined,
    ...(modeFor ? { modeFor } : {}),
  };
  const settings = defaultSettings();
  const store = { settings, revision: 0, error: null, get: () => settings };
  const ctx = {
    tools,
    credentials: { resolve: async () => undefined, describe: async () => ({ configured: false }) },
    get: () => undefined,
  };
  return new RouterController(ctx, 'compatibility-test-profile', { store });
}

test('new runtime native assembly activates routing and reports supported ranges', async () => {
  const agent = { id: 'native-agent', ctx: {} };
  const registry = [SEARCH, LOAD, DEFERRED];
  const controller = createController({ registries: new Map([[agent, registry]]) });
  const assembly = { tools: registry };

  controller.observe(agent, assembly);
  const result = controller.engine.assemble(agent, assembly);

  assert.deepEqual(result.tools.map(tool => tool.name), [SEARCH.name, LOAD.name]);
  assert.equal(controller.engine.snapshots()[0].mode, 'native');
  const snapshot = await controller.snapshot();
  assert.equal(snapshot.compat.supportedRange, 'DSH >=0.2.1-rc.5 <0.3.0-0; Cordis >=4.0.5 <5.0.0-0');
  assert.equal(snapshot.compat.runtime, snapshot.compat.supportedRange);
});

test('new runtime classifies PTC, unknown projections, and missing presentations without filtering', () => {
  const ptcAgent = { id: 'ptc-agent', ctx: {} };
  const unknownAgent = { id: 'unknown-agent', ctx: {} };
  const registry = [SEARCH, LOAD, DEFERRED];
  const controller = createController({ registries: new Map([
    [ptcAgent, registry],
    [unknownAgent, registry],
  ]) });
  const ptcAssembly = { tools: [{ name: 'run_code', description: 'Run a program', parameters: {} }] };
  const unknownAssembly = { tools: [...registry, { name: 'unregistered_projection', description: 'Unknown', parameters: {} }] };

  controller.observe(ptcAgent, ptcAssembly);
  controller.observe(unknownAgent, unknownAssembly);
  const ptcResult = controller.engine.assemble(ptcAgent, ptcAssembly);
  const unknownResult = controller.engine.assemble(unknownAgent, unknownAssembly);
  const modes = new Map(controller.engine.snapshots().map(snapshot => [snapshot.id, snapshot.mode]));

  assert.deepEqual(ptcResult, ptcAssembly);
  assert.deepEqual(unknownResult, unknownAssembly);
  assert.equal(modes.get('ptc-agent'), 'ptc');
  assert.equal(modes.get('unknown-agent'), 'unknown');

  const unavailableAgent = { id: 'unavailable-agent', ctx: {} };
  const unavailableController = createController({ registries: new Map([[unavailableAgent, registry]]) });
  const unavailableResult = unavailableController.engine.assemble(unavailableAgent, { tools: registry });
  assert.deepEqual(unavailableResult.tools, registry);
  assert.equal(unavailableController.engine.snapshots()[0].mode, 'unavailable');
});

test('new runtime presentation mode stays scoped to each agent', () => {
  const nativeAgent = { id: 'native-agent', ctx: {} };
  const ptcAgent = { id: 'ptc-agent', ctx: {} };
  const registry = [SEARCH, LOAD, DEFERRED];
  const controller = createController({ registries: new Map([
    [nativeAgent, registry],
    [ptcAgent, registry],
  ]) });

  controller.observe(nativeAgent, { tools: registry });
  controller.observe(ptcAgent, { tools: [{ name: 'run_code', description: 'Run a program', parameters: {} }] });
  controller.engine.assemble(nativeAgent, { tools: registry });
  controller.engine.assemble(ptcAgent, { tools: [{ name: 'run_code', description: 'Run a program', parameters: {} }] });

  const modes = new Map(controller.engine.snapshots().map(snapshot => [snapshot.id, snapshot.mode]));
  assert.equal(modes.get('native-agent'), 'native');
  assert.equal(modes.get('ptc-agent'), 'ptc');
});

test('legacy modeFor remains authoritative when available', () => {
  const agent = { id: 'legacy-agent', ctx: {} };
  const registry = [SEARCH, LOAD, DEFERRED];
  const controller = createController({ registries: new Map([[agent, registry]]), modeFor: () => 'ptc' });
  controller.observe(agent, { tools: registry });
  controller.engine.assemble(agent, { tools: registry });

  assert.equal(controller.engine.snapshots()[0].mode, 'ptc');
});

test('skill routing shares new-runtime native, PTC, unknown, and unavailable presentation modes', async () => {
  const cwd = 'C:\\compatibility-test';
  const skill = { name: 'fixture-skill', description: 'Fixture skill', whenToUse: 'Testing', invocation: { modelInvocable: true } };
  const skillTool = { name: 'skill', description: 'Load skill', parameters: {} };
  const searchTool = { name: 'skill_search', description: 'Search skills', parameters: {} };
  const unknownTool = { name: 'unregistered_projection', description: 'Unknown', parameters: {} };

  async function inspectMode(assembly, registry = [skillTool, searchTool]) {
    const agent = {
      id: `skill-${++skillAgentSequence}`,
      session: { header: { cwd } },
      ctx: { get: name => name === 'skills' ? { snapshot: async () => ({ complete: true, cwd, skills: [skill] }) } : undefined },
    };
    const tools = {
      schemas: scope => scope === agent ? registry : [],
      get: () => undefined,
    };
    const settings = defaultSkillSettings();
    settings.enabled = true;
    const controller = new SkillRouterController({
      tools,
      get: name => name === 'workingDirectory' ? { ensure: async () => cwd } : undefined,
    }, 'compatibility-test-profile', {
      store: { settings, error: null, get: () => ({ revision: 0, settings }) },
    });
    presentationModeTracker.observe(tools, agent, assembly);
    controller.engine.observeAssembly(agent, { ...assembly, cwd });
    return (await controller.engine.inspect(agent)).status;
  }

  assert.deepEqual(await inspectMode({ tools: [skillTool, searchTool] }), { active: true, reason: 'active' });
  assert.deepEqual(await inspectMode({ tools: [{ name: 'run_code', description: 'Run program', parameters: {} }] }), { active: false, reason: 'mode' });
  assert.deepEqual(await inspectMode({ tools: [skillTool, searchTool, unknownTool] }), { active: false, reason: 'mode-unknown' });
  assert.deepEqual(await inspectMode({ tools: [] }), { active: false, reason: 'mode-unavailable' });
});
