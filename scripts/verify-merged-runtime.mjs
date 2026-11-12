import { runMcpRuntimeScenario } from '../test/skill-runtime-mcp-scenario.mjs';

const capture = await runMcpRuntimeScenario();
console.log('Merged runtime verification passed.');
console.log(JSON.stringify(capture, null, 2));
