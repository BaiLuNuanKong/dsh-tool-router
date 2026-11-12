import { build } from 'esbuild';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
const root = join(import.meta.dirname, '..');
await mkdir(join(root, 'dist'), { recursive: true });
await build({
  entryPoints: [join(root, 'src/client-entry.mjs')], outfile: join(root, 'dist/client.js'),
  bundle: true, format: 'cjs', platform: 'browser', target: 'es2022', minify: true,
  external: ['react', '@deepseek-ai/dsh-client-ui-primitives'],
  banner: { js: "window.__ModuleLoader__.load({id:'dsh-tool-router',factory:(require)=>{var module={exports:{}};var exports=module.exports;" },
  footer: { js: 'return module.exports;}});' },
  legalComments: 'eof',
});
console.log('Built dist/client.js (DSH browser factory, shared host React/components).');
