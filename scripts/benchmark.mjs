import { performance } from 'node:perf_hooks';
import { defaultSettings } from '../src/config.mjs';
import { LOAD_TOOL, RouterEngine, SEARCH_TOOL } from '../src/engine.mjs';

const byteLength = value => Buffer.byteLength(JSON.stringify(value), 'utf8');
const tool = (name, source) => ({
  name,
  source,
  description: `Tool ${name}`,
  parameters: {
    type: 'object',
    properties: { value: { type: 'string', description: '' } },
  },
});

const coreNames = ['read', 'write', 'edit', 'bash', 'pwsh', 'glob', 'grep', 'skill', SEARCH_TOOL, LOAD_TOOL];
const reaNames = Array.from({ length: 125 }, (_, index) => `rea_tool_${String(index).padStart(3, '0')}`);
reaNames[73] = 'capture_process_scenario';
const otherNames = Array.from({ length: 219 }, (_, index) => `other_tool_${String(index).padStart(3, '0')}`);
const catalog = [
  ...reaNames.map(name => tool(name, 'rea')),
  ...coreNames.map(name => tool(name, 'core')),
  ...otherNames.map(name => tool(name, 'filesystem')),
];

const fixedBytes = catalog.reduce((sum, item) => sum + byteLength({
  name: item.name,
  description: item.description,
  parameters: item.parameters,
}), 0);
const extra = 181 * 1024 - fixedBytes;
const quotient = Math.floor(extra / catalog.length);
const remainder = extra % catalog.length;
for (let index = 0; index < catalog.length; index++) {
  catalog[index].parameters.properties.value.description = 'x'.repeat(quotient + (index < remainder ? 1 : 0));
}

const settings = defaultSettings();
const engine = new RouterEngine({
  getSettings: () => settings,
  getCatalog: () => catalog,
  getPreset: () => 'benchmark',
  getMode: () => 'native',
  getConflicts: () => [],
});
const agent = { id: 'benchmark-agent' };

const started = performance.now();
engine.beginStep(agent);
engine.assemble(agent, catalog);
const firstPage = await engine.search(agent, { source: 'rea', limit: 40 });
const secondPage = await engine.search(agent, { source: 'rea', limit: 40, cursor: firstPage.cursor });
const exact = await engine.search(agent, { query: 'capture_process_scenario' });
const elapsedMs = performance.now() - started;
const snapshot = engine.snapshots()[0];

console.log(JSON.stringify({
  catalogTools: catalog.length,
  reaTools: catalog.filter(item => item.source === 'rea').length,
  baselineBytes: snapshot.baselineBytes,
  visibleBytes: snapshot.visibleBytes,
  reductionPercent: Number((100 * (1 - snapshot.visibleBytes / snapshot.baselineBytes)).toFixed(2)),
  discovery: {
    firstPage: firstPage.results.length,
    firstCursor: firstPage.cursor,
    secondPage: secondPage.results.length,
    exactFirst: exact.results[0]?.name,
  },
  elapsedMs: Number(elapsedMs.toFixed(2)),
}, null, 2));
