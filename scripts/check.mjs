import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
const root = join(import.meta.dirname, '..');
async function walk(dir) {
  let files = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory() && !entry.name.startsWith('.')) files.push(...await walk(path));
    else if (entry.isFile() && /\.(mjs|js)$/.test(entry.name)) files.push(path);
  }
  return files;
}
const files = (await Promise.all(['src', 'scripts', 'test'].map(dir => walk(join(root, dir))))).flat();
for (const file of files) {
  const result = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
  if (result.status !== 0) { process.stderr.write(result.stderr); process.exit(1); }
}
console.log(`Syntax checked: ${files.length} files`);
