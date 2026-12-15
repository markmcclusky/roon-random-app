/**
 * Guards the Docker image's file allowlist (.dockerignore)
 *
 * .dockerignore excludes everything and re-includes what the web server
 * needs. If a new module is imported by the server but not allowlisted, the
 * image would build and then crash at startup; this test catches that.
 */

import { describe, test, expect } from 'vitest';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** Parses the allowlist: "!path" includes, other lines exclude */
function readRules() {
  return fs
    .readFileSync(path.join(root, '.dockerignore'), 'utf8')
    .split('\n')
    .map(line => line.trim())
    .filter(line => line && !line.startsWith('#'));
}

/** Last matching rule wins, as in Docker */
function isIncluded(relativePath, rules) {
  let included = true;
  for (const rule of rules) {
    const negate = rule.startsWith('!');
    const pattern = (negate ? rule.slice(1) : rule).replace(/\/$/, '');
    const matches =
      pattern === '*' ||
      relativePath === pattern ||
      relativePath.startsWith(pattern + '/');
    if (matches) included = negate;
  }
  return included;
}

/** Follows relative static imports from an entry file */
function collectLocalImports(entry, seen = new Set()) {
  if (seen.has(entry)) return seen;
  seen.add(entry);
  const source = fs.readFileSync(path.join(root, entry), 'utf8');
  for (const match of source.matchAll(/from\s+'(\.{1,2}\/[^']+)'/g)) {
    // POSIX paths, as in .dockerignore (path.join would use backslashes on Windows)
    const target = path.posix.join(path.posix.dirname(entry), match[1]);
    collectLocalImports(target, seen);
  }
  return seen;
}

describe('.dockerignore allowlist', () => {
  const rules = readRules();

  test('starts by excluding everything', () => {
    expect(rules[0]).toBe('*');
  });

  test('includes every module the web server imports', () => {
    const files = [...collectLocalImports('server/index.js')];
    expect(files.length).toBeGreaterThan(5);
    const missing = files.filter(file => !isIncluded(file, rules));
    expect(missing).toEqual([]);
  });

  test('includes the browser UI and package files', () => {
    for (const file of [
      'renderer/index.html',
      'renderer/webBridge.js',
      'renderer/vendor/react.production.min.js',
      'package.json',
      'package-lock.json',
    ]) {
      expect(isIncluded(file, rules)).toBe(true);
    }
  });

  test('excludes local data, secrets and Electron-only files', () => {
    for (const file of [
      'data/config.json',
      'config.json',
      '.env',
      '.git/config',
      '.claude/settings.local.json',
      'main.js',
      'preload.cjs',
      'node_modules/ws/index.js',
      'scripts/notarize.cjs',
    ]) {
      expect(isIncluded(file, rules)).toBe(false);
    }
  });
});
