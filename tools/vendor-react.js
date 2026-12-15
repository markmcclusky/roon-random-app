#!/usr/bin/env node
/**
 * Copies the installed React UMD builds into renderer/vendor/ so the UI loads
 * React locally (no CDN) in both Electron and the web server.
 * Run after upgrading react/react-dom: npm run vendor (tools/vendor-react.js)
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const vendorDir = path.join(root, 'renderer', 'vendor');

const files = [
  ['react', 'umd/react.production.min.js'],
  ['react-dom', 'umd/react-dom.production.min.js'],
];

fs.mkdirSync(vendorDir, { recursive: true });

for (const [pkg, file] of files) {
  const pkgDir = path.join(root, 'node_modules', pkg);
  const { version } = JSON.parse(
    fs.readFileSync(path.join(pkgDir, 'package.json'), 'utf8')
  );
  const target = path.join(vendorDir, path.basename(file));
  fs.copyFileSync(path.join(pkgDir, file), target);
  console.log(`${pkg}@${version} -> ${path.relative(root, target)}`);
}
