// Audit exactly the staged Git snapshot; never print matched credential text.
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
const rootFiles = new Set([
  '.gitignore', '.gitattributes', 'AGENTS.md', 'CONTRACT.md', 'LICENSE', 'README.md', 'TEST_REPORT.md',
  'THIRD_PARTY_NOTICES.md', 'cordis.patch.yml', 'package.json', 'package-lock.json',
]);
const scripts = new Set(['build.mjs', 'check.mjs', 'benchmark.mjs', 'verify-runtime.mjs', 'check-upload.mjs', 'verify-merged-runtime.mjs']);
const files = execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8' }).split('\0').filter(Boolean);
if (!files.length) throw new Error('No staged files to audit');
const rules = [
  ['credential in URL', /https?:\/\/[^/\s?#"']+@/i],
  ['bearer credential', /\bBearer\s+[A-Za-z0-9_.+/=-]{20,}/i],
  ['private directory', /(?:\b[A-Z]:[\\/]+(?:Codex|WorkSpace|Worktrees|AppData|Agent)|[\\/]+(?:home|Users)[\\/]+[\w.-]+)[\\/]+/i],
  ['recorded UUID', /\b[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}\b/i],
  ['email address', /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/i],
  ['non-public key', /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b|\b(?:npm_|xox[baprs]-)[A-Za-z0-9_-]{24,}/],
  ['GitHub token', /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{30,})\b/],
  ['API secret', /\bsk-(?:proj-)?[A-Za-z0-9_-]{24,}\b/],
  ['private key', /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/],
  ['local account or profile path', /[A-Z]:[\\/]+(?:Users|AgentData|AgentWork)[\\/]+[^\s'"\\/]+/i],
  ['recorded session identity', /session-[a-f0-9]{8}-[a-f0-9-]{27,}/i],
  ['launch credential URL', /[?&](?:launch_)?token=[A-Za-z0-9_-]{16,}/],
];
const failures = [];
const packaged = new Map();
const packagedRoots = new Set(['package.json', 'README.md', 'TEST_REPORT.md', 'LICENSE', 'THIRD_PARTY_NOTICES.md', 'cordis.patch.yml', 'dist/client.js']);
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
  if (packagedRoots.has(file) || file.startsWith('src/')) packaged.set('package/' + file, Buffer.from(body));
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

// Optional: compare every member of the actual npm archive with the audited
// index. Never extract files to disk, and do not log untrusted archive names.
if (process.argv.length > 2) {
  if (process.argv.length !== 4 || process.argv[2] !== '--archive') {
    throw new Error('Usage: node scripts/check-upload.mjs [--archive path.tgz]');
  }
  const archive = resolve(process.argv[3]);
  const tar = args => execFileSync('tar', args, { maxBuffer: 8 * 1024 * 1024 });
  const list = tar(['-tzf', archive]).toString('utf8').trimEnd().split(/\r?\n/u);
  if (list.length !== packaged.size || new Set(list).size !== list.length || list.some(name => !packaged.has(name))) {
    throw new Error('Archive contains missing, extra or duplicate paths');
  }
  for (const name of list) {
    const actual = tar(['-xOzf', archive, name]);
    if (!actual.equals(packaged.get(name))) throw new Error('Archive differs from staged bytes for ' + name);
  }
  console.log('Archive matches the audited index (' + list.length + ' files).');
}
