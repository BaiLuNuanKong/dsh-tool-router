import assert from 'node:assert/strict';
import { runMcpRuntimeScenario } from '../test/skill-runtime-mcp-scenario.mjs';

const captures = [];
for (const toolLoading of ['eager', 'on-demand']) {
  const capture = await runMcpRuntimeScenario({ toolLoading });
  assert.equal(capture.revokedSkillBlocked, true);
  assert.equal(capture.duplicateCatalogs, 0);
  assert.equal(capture.externalModelUsed, false);
  assert.equal(capture.credentialsUsed, false);
  assert.equal(capture.originalTaskCaptured, true);
  if (toolLoading === 'eager') {
    assert.equal(capture.toolDeclarationCapture.unchangedMcpTools, 33);
    assert.equal(capture.toolDeclarationCapture.firstRequestTools.length, 36);
  }
  captures.push(capture);
}
console.log('Merged runtime verification passed.');
console.log(JSON.stringify(captures, null, 2));
