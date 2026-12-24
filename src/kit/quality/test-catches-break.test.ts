import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { testCatchesBreak } from './test-catches-break';

test('identifies only tests surviving all changed-line breaks without touching the original', () => {
  const root = mkdtempSync(join(tmpdir(), 'break-fixture-'));
  try {
    // Use two independent exports, allowing both mutations to remain executable.
    writeFileSync(join(root, 'source.cjs'), 'module.exports = { a: true, b: false };\n');
    writeFileSync(join(root, 'catch.cjs'), "require('node:assert/strict').equal(require('./source.cjs').a, true);\n");
    writeFileSync(join(root, 'empty.cjs'), "require('./source.cjs');\n");
    const before = readFileSync(join(root, 'source.cjs'), 'utf8');
    expect(testCatchesBreak(root, [{ path: 'source.cjs', line: 1 }, { path: 'source.cjs', line: 1 }], [
      { name: 'catch', argv: [process.execPath, 'catch.cjs'] },
      { name: 'empty', argv: [process.execPath, 'empty.cjs'] },
    ])).toEqual({ status: 'ok', effectiveBreaks: 1, emptyTests: ['empty'] });
    expect(readFileSync(join(root, 'source.cjs'), 'utf8')).toBe(before);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('each test is checked against every distinct effective mutation', () => {
  const root = mkdtempSync(join(tmpdir(), 'break-fixture-'));
  try {
    const source = 'exports.a = true;\nexports.b = false;\nexports.c = 42;\n';
    writeFileSync(join(root, 'source.cjs'), source);
    writeFileSync(join(root, 'a.cjs'), "require('node:assert/strict').equal(require('./source.cjs').a, true);\n");
    writeFileSync(join(root, 'b.cjs'), "require('node:assert/strict').equal(require('./source.cjs').b, false);\n");
    writeFileSync(join(root, 'neither.cjs'), "if (require('./source.cjs').c !== 42) process.exit(1);\n");
    expect(testCatchesBreak(root, [
      { path: 'source.cjs', line: 1 }, { path: './source.cjs', line: 1 },
      { path: 'source.cjs', line: 2 }, { path: 'source.cjs', line: 3 },
      { path: 'source.cjs', line: 99 }, { path: '.', line: 1 },
    ], ['a', 'b', 'neither'].map(name => ({ name, argv: [process.execPath, `${name}.cjs`] })))).toEqual({
      status: 'ok', effectiveBreaks: 2, emptyTests: ['neither'],
    });
    expect(readFileSync(join(root, 'source.cjs'), 'utf8')).toBe(source);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('no applicable mutation and a broken baseline never label tests empty', () => {
  const root = mkdtempSync(join(tmpdir(), 'break-fixture-'));
  try {
    writeFileSync(join(root, 'source.cjs'), 'module.exports = 42;\n');
    const entries = [{ path: 'source.cjs', line: 1 }];
    expect(testCatchesBreak(root, entries, [{ name: 'ok', argv: [process.execPath, '-e', ''] }]).status).toBe('inconclusive');
    expect(testCatchesBreak(root, entries, [{ name: 'bad', argv: [process.execPath, '-e', 'process.exit(1)'] }]).emptyTests).toEqual([]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('comments, strings, type literals and unchanged lines do not count as breaks', () => {
  const root = mkdtempSync(join(tmpdir(), 'break-fixture-'));
  try {
    writeFileSync(join(root, 'source.ts'), "// true\nexport const text = 'false';\ntype T = true;\nexport const n = 42;\n");
    const result = testCatchesBreak(root, [1, 2, 3, 4].map(line => ({path: 'source.ts', line})), [{name:'empty', argv:[process.execPath, '-e', '']}]);
    expect(result).toEqual({status:'inconclusive', effectiveBreaks:0, emptyTests:[], reason:'No effective mutations'});
  } finally { rmSync(root, {recursive:true, force:true}); }
});

test('syntax errors and load failures are not credited as caught mutations', () => {
  const root = mkdtempSync(join(tmpdir(), 'break-fixture-'));
  try {
    writeFileSync(join(root, 'source.cjs'), 'module.exports = true;\n');
    writeFileSync(join(root, 'check.cjs'), "if (!require('./source.cjs')) { console.error('SyntaxError: invalid syntax'); process.exit(1); }\n");
    const result = testCatchesBreak(root, [{path:'source.cjs', line:1}], [{name:'check', argv:[process.execPath, 'check.cjs']}]);
    expect(result.status).toBe('inconclusive');
    expect(result.emptyTests).toEqual([]);
  } finally { rmSync(root, {recursive:true, force:true}); }
});

test('an equivalent or unreachable mutation alone is inconclusive', () => {
  const root = mkdtempSync(join(tmpdir(), 'break-fixture-'));
  try {
    writeFileSync(join(root, 'source.cjs'), 'if (false) { exports.value = true; }\n');
    writeFileSync(join(root, 'check.cjs'), "require('./source.cjs');\n");
    const result = testCatchesBreak(root, [{ path: 'source.cjs', line: 1 }], [
      { name: 'check', argv: [process.execPath, 'check.cjs'] },
    ]);
    expect(result.status).toBe('inconclusive');
    expect(result.effectiveBreaks).toBe(0);
    expect(result.emptyTests).toEqual([]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('dependencies are copied from a symlinked store and mutations never touch that store', () => {
  const base = mkdtempSync(join(tmpdir(), 'break-dependencies-'));
  const root = join(base, 'project'), store = join(base, 'store');
  mkdirSync(root); mkdirSync(store); mkdirSync(join(store, 'fixture'));
  try {
    writeFileSync(join(store, 'fixture/index.js'), 'module.exports = 5;\n');
    symlinkSync(store, join(root, 'node_modules'), 'dir');
    writeFileSync(join(root, 'source.cjs'), 'module.exports = true;\n');
    writeFileSync(join(root, 'check.cjs'),
      "const fs = require('node:fs'); const p = require.resolve('fixture'); const n = require('fixture'); fs.writeFileSync(p, 'modified'); require('node:assert/strict').equal(n === 5 && require('./source.cjs'), true);\n");
    const result = testCatchesBreak(root, [{ path: 'source.cjs', line: 1 }], [
      { name: 'dependency-test', argv: [process.execPath, 'check.cjs'] },
    ]);
    expect(result).toEqual({ status: 'ok', effectiveBreaks: 1, emptyTests: [] });
    expect(readFileSync(join(store, 'fixture/index.js'), 'utf8')).toBe('module.exports = 5;\n');
  } finally { rmSync(base, { recursive: true, force: true }); }
});

test('runtime crashes and escaped dependency links are inconclusive', () => {
  const root = mkdtempSync(join(tmpdir(), 'break-crash-'));
  try {
    writeFileSync(join(root, 'source.cjs'), 'module.exports = true;\n');
    writeFileSync(join(root, 'check.cjs'), "if (!require('./source.cjs')) throw new TypeError('bad');\n");
    const test = [{ name: 'check', argv: [process.execPath, 'check.cjs'] }];
    expect(testCatchesBreak(root, [{ path: 'source.cjs', line: 1 }], test).status).toBe('inconclusive');
    mkdirSync(join(root, 'node_modules'));
    symlinkSync('/tmp', join(root, 'node_modules', 'escape'), 'dir');
    expect(testCatchesBreak(root, [{ path: 'source.cjs', line: 1 }], test).status).toBe('inconclusive');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('local environment files are omitted and each execution gets a fresh home', () => {
  const root = mkdtempSync(join(tmpdir(), 'break-home-'));
  try {
    writeFileSync(join(root, '.env'), 'private');
    writeFileSync(join(root, 'source.cjs'), 'module.exports = true;\n');
    writeFileSync(join(root, 'check.cjs'), "const fs = require('node:fs'); const p = require('node:path').join(process.env.HOME, 'marker'); if (fs.existsSync('.env') || fs.existsSync(p)) process.exit(3); fs.writeFileSync(p, 'marker'); require('node:assert/strict').equal(require('./source.cjs'), true);\n");
    const result = testCatchesBreak(root, [{ path: 'source.cjs', line: 1 }], [
      { name: 'check', argv: [process.execPath, 'check.cjs'] },
    ]);
    expect(result).toEqual({ status: 'ok', effectiveBreaks: 1, emptyTests: [] });
    expect(readFileSync(join(root, '.env'), 'utf8')).toBe('private');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
