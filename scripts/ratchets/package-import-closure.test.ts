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
