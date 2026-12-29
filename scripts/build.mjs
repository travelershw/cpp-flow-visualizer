import { build } from 'esbuild';
import { copyFileSync, existsSync, mkdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const src = path.join(root, 'src');
const out = path.join(root, 'public');
const vendor = path.join(out, 'vendor');

mkdirSync(vendor, { recursive: true });

await build({
  entryPoints: [path.join(src, 'main.js')],
  outfile: path.join(out, 'app.js'),
  bundle: true,
  format: 'esm',
  platform: 'browser',
  target: ['es2020'],
  minify: true,
  sourcemap: false,
  legalComments: 'none',
  external: ['module', 'fs', 'path', 'url'],
  logLevel: 'warning',
});

copyFileSync(path.join(src, 'index.html'), path.join(out, 'index.html'));
copyFileSync(path.join(src, 'styles.css'), path.join(out, 'styles.css'));
copyFileSync(path.join(src, 'favicon.svg'), path.join(out, 'favicon.svg'));

const copies = [
  ['node_modules/web-tree-sitter/tree-sitter.wasm', 'tree-sitter.wasm'],
  ['node_modules/tree-sitter-wasms/out/tree-sitter-c.wasm', 'tree-sitter-c.wasm'],
  ['node_modules/tree-sitter-wasms/out/tree-sitter-cpp.wasm', 'tree-sitter-cpp.wasm'],
];
for (const [from, to] of copies) {
  const source = path.join(root, from);
  if (!existsSync(source)) throw new Error(`Missing vendor file: ${from}`);
  copyFileSync(source, path.join(vendor, to));
}

function kb(file) {
  return `${(statSync(file).size / 1024).toFixed(0)} KB`;
}

console.log('Build complete → public/');
console.log(`  app.js        ${kb(path.join(out, 'app.js'))}`);
console.log(`  index.html    ${kb(path.join(out, 'index.html'))}`);
console.log(`  styles.css    ${kb(path.join(out, 'styles.css'))}`);
console.log(`  tree-sitter.wasm      ${kb(path.join(vendor, 'tree-sitter.wasm'))}`);
console.log(`  tree-sitter-c.wasm    ${kb(path.join(vendor, 'tree-sitter-c.wasm'))}`);
console.log(`  tree-sitter-cpp.wasm  ${kb(path.join(vendor, 'tree-sitter-cpp.wasm'))}`);
