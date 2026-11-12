// Audit exactly the staged Git snapshot; never print matched credential text.
import { execFileSync } from 'node:child_process';
const rootFiles = new Set([
  '.gitignore', '.gitattributes', 'AGENTS.md', 'CONTRACT.md', 'LICENSE', 'README.md', 'TEST_REPORT.md',
  'THIRD_PARTY_NOTICES.md', 'cordis.patch.yml', 'package.json', 'package-lock.json',
]);
const scripts = new Set(['build.mjs', 'check.mjs', 'benchmark.mjs', 'verify-runtime.mjs', 'check-upload.mjs', 'verify-merged-runtime.mjs']);
const files = execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8' }).split('\0').filter(Boolean);
if (!files.length) throw new Error('No staged files to audit');
const rules = [
  ['GitHub token', /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{30,})\b/],
  ['API secret', /\bsk-(?:proj-)?[A-Za-z0-9_-]{24,}\b/],
  ['private key', /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/],
  ['local account or profile path', /[A-Z]:[\\/]+(?:Users|AgentData|AgentWork)[\\/]+[^\s'"\\/]+/i],
  ['recorded session identity', /session-[a-f0-9]{8}-[a-f0-9-]{27,}/i],
  ['launch credential URL', /[?&](?:launch_)?token=[A-Za-z0-9_-]{16,}/],
];
const failures = [];
let bytes = 0;
for (const file of files) {
  const allowed = rootFiles.has(file) || file === 'dist/client.js' || file === 'docs/HANDOFF.md'
    || file === '.planning/.active_plan'
    || /^\.planning\/(?:workspace-handoff|adapt-rc5-merge|compat-02x)\/(?:task_plan|findings|progress)\.md$/.test(file)
    || ['test/skill-runtime-harness.mjs', 'test/skill-runtime-mcp-scenario.mjs', 'test/skill-mcp-fixture.mjs', 'test/runtime-host.mjs'].includes(file)
    || /^src\/[\w-]+\.mjs$/.test(file) || /^test\/[\w-]+\.test\.mjs$/.test(file)
    || (file.startsWith('scripts/') && scripts.has(file.slice(8)));
  if (!allowed) { failures.push(`${file}: outside upload allowlist`); continue; }
  const body = execFileSync('git', ['show', `:${file}`], { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 });
  bytes += Buffer.byteLength(body, 'utf8');
  for (const [name, pattern] of rules) if (pattern.test(body)) failures.push(`${file}: ${name}`);
  if (file === 'package-lock.json') {
    for (const entry of Object.values(JSON.parse(body).packages ?? {})) {
      if (entry.resolved && new URL(entry.resolved).hostname !== 'registry.npmjs.org') {
        failures.push(`${file}: unexpected dependency registry`);
      }
    }
  }
}
if (failures.length) throw new Error(`Upload audit failed:\n${failures.join('\n')}`);
console.log(`Upload audit passed: ${files.length} allowlisted files, ${bytes} UTF-8 bytes; no matched sensitive patterns.`);
