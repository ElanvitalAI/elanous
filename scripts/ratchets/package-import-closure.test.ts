import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { packageImportClosure } from '../ci-package-import-closure.js';

const repo = resolve(import.meta.dir, '../..');
const { ratchet } = parse(readFileSync(join(repo, 'graphs/policies/pregate-light.yaml'), 'utf8'));

test('light pregate ships the complete runtime import closure', () => {
  const missing = packageImportClosure(repo);
  if (missing.length) throw new Error('Missing from package.json files:\n' + missing.join('\n'));
}, ratchet.per_test_timeout_sec * 1000);

test('exclusions override glob includes and test roots do not contribute edges', () => {
  const root = mkdtempSync(join(tmpdir(), 'package-closure-'));
  try {
    mkdirSync(join(root, 'src'));
    mkdirSync(join(root, 'lib'));
    writeFileSync(join(root, 'package.json'), JSON.stringify({ files: ['src/', 'lib/**', '!lib/private.*'] }));
    writeFileSync(join(root, 'src/main.ts'), "export * from '../lib/public.js';");
    writeFileSync(join(root, 'src/main.test.ts'), "import '../lib/private.js';");
    writeFileSync(join(root, 'lib/public.ts'), "import type { Hidden } from './private.js';");
    writeFileSync(join(root, 'lib/private.ts'), 'export type Hidden = string;');
    const paths = ['src/main.ts', 'src/main.test.ts', 'lib/public.ts', 'lib/private.ts'];
    expect(packageImportClosure(root, paths)).toEqual(['lib/private.ts <- lib/public.ts']);
    writeFileSync(join(root, 'lib/public.ts'), "// import './private.js'\nexport {};");
    expect(packageImportClosure(root, paths)).toEqual([]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('conditional require and require.resolve report unpackaged targets from src and bin', () => {
  const root = mkdtempSync(join(tmpdir(), 'package-commonjs-'));
  try {
    mkdirSync(join(root, 'src'));
    mkdirSync(join(root, 'bin'));
    const paths = ['src/main.ts', 'bin/run.mjs', 'feature.ts', 'entry.ts', 'cli.ts'];
    writeFileSync(join(root, 'src/main.ts'), `
      if (process.env.FEATURE) require('../feature.js');
      if (process.env.PLUGIN) require.resolve('../entry.js');
    `);
    writeFileSync(join(root, 'bin/run.mjs'), "if (process.env.CLI) require('../cli.js');");
    for (const path of ['feature.ts', 'entry.ts', 'cli.ts']) writeFileSync(join(root, path), 'export {};');
    const manifest = join(root, 'package.json');
    writeFileSync(manifest, JSON.stringify({ files: ['src/', 'bin/'] }));
    expect(packageImportClosure(root, paths)).toEqual([
      'cli.ts <- bin/run.mjs',
      'entry.ts <- src/main.ts',
      'feature.ts <- src/main.ts',
    ]);
    writeFileSync(manifest, JSON.stringify({ files: paths }));
    expect(packageImportClosure(root, paths)).toEqual([]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// PKG-IMPORT-CLOSURE-RELATIVE-FAILOPEN-FU (#46857 post-land review): a relative import / require that no tracked file answers is
// RED when it climbs out of the package root or lands on an untracked file on disk · a target that exists nowhere stays the compiler's.
test('relative targets outside the package root or untracked on disk are RED · a missing target stays the compiler\'s', () => {
  const root = mkdtempSync(join(tmpdir(), 'package-relative-'));
  try {
    mkdirSync(join(root, 'src'));
    writeFileSync(join(root, 'package.json'), JSON.stringify({ files: ['src/'] }));
    writeFileSync(join(root, 'src/main.ts'), [
      "if (process.env.A) require('../../outside.js');",
      "import './generated.js';",
      "if (process.env.B) require('./nowhere.js');",
    ].join('\n'));
    writeFileSync(join(root, 'src/generated.ts'), 'export {};');   // on disk, not tracked
    const paths = ['src/main.ts'];
    expect(packageImportClosure(root, paths)).toEqual([
      '../outside.js (outside the package root) <- src/main.ts',
      'src/generated.ts (untracked — never packed) <- src/main.ts',
    ]);
    // tracked and packed → nothing to report for it
    expect(packageImportClosure(root, [...paths, 'src/generated.ts'])).toEqual(['../outside.js (outside the package root) <- src/main.ts']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// #47628 r1: Node answers an extensionless relative require with <name>.json too — untracked or tracked-but-unpacked config.json is RED.
test('an extensionless require that Node resolves to .json: untracked or unpacked → RED · packed → clear', () => {
  const root = mkdtempSync(join(tmpdir(), 'package-json-'));
  try {
    mkdirSync(join(root, 'src')); mkdirSync(join(root, 'conf'));
    writeFileSync(join(root, 'src/main.ts'), "const a = require('./config'); const b = require('../conf/settings');\nexport { a, b };");
    writeFileSync(join(root, 'src/config.json'), '{}');
    writeFileSync(join(root, 'conf/settings.json'), '{}');
    writeFileSync(join(root, 'package.json'), JSON.stringify({ files: ['src/'] }));
    // config.json on disk but untracked · settings.json tracked but outside `files`
    expect(packageImportClosure(root, ['src/main.ts', 'conf/settings.json'])).toEqual([
      'conf/settings.json <- src/main.ts',
      'src/config.json (untracked — never packed) <- src/main.ts',
    ]);
    writeFileSync(join(root, 'package.json'), JSON.stringify({ files: ['src/', 'conf/'] }));
    expect(packageImportClosure(root, ['src/main.ts', 'src/config.json', 'conf/settings.json'])).toEqual([]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
