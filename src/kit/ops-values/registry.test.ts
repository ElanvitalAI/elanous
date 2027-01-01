import { expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { combineOpsRegistry, readOpsRegistry } from './registry.js';
import { checkOpsValueReach } from './reach-check.js';
import { parseOpsRegistry } from './index.js';
import { loadOpsRegistry, resetOpsValuesMemo } from './reader.js';
import { noticeExpiries, noticeNarrowingExpiries } from './expiry-notice.js';
import { workLimits } from '../../worker/work-limits.js';

test('remote bodies cannot read an unclassified baseline value', () => {
  const registry = parseOpsRegistry({ version: 1, writers: ['OP'], keys: { 'legacy.yaml#limit': { type: 'int' } } });
  expect(() => checkOpsValueReach(registry, ['legacy.yaml#limit'], [], ['legacy.yaml#limit'])).toThrow(/legacy\.yaml#limit/);
});

const base = 'version: 1\nwriters: [OP]\nkeys:\n  a.yaml#old: { type: int }\n';
const piece = (name: string, text: string) => ({ name, text });
test('pieces preserve baseline, subfolders, and reject duplicates, wrong ownership and malformed documents', () => {
  const original = combineOpsRegistry(base, 'ops-values.yaml', []);
  const next = combineOpsRegistry(base, 'ops-values.yaml', [piece('sub/b.yaml', 'keys:\n  sub/b.yaml#new: { type: int, min: 0 }\n')]);
  expect(next.keys.slice(0, original.keys.length)).toEqual([...original.keys]);
  expect(next.keys.at(-1)?.pattern).toBe('sub/b.yaml#new');
  expect(() => combineOpsRegistry(base, 'ops-values.yaml', [piece('a.yaml', 'keys:\n  a.yaml#old: { type: int }\n')])).toThrow(/a.yaml#old.*ops-values.yaml.*a.yaml/);
  expect(() => combineOpsRegistry(base, 'ops-values.yaml', [piece('b.yaml', 'keys:\n  a.yaml#new: { type: int }\n')])).toThrow(/b.yaml.*a.yaml#new/);
  for (const text of ['', 'keys: [broken', 'keys: []']) expect(() => combineOpsRegistry(base, 'ops-values.yaml', [piece('b.yaml', text)])).toThrow(/b.yaml/);
});
test('disk reader sees changes and reports unreadable pieces', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ops-pieces-'));
  try {
    const file = join(dir, 'ops-values.yaml'), pieces = join(dir, 'ops-values');
    writeFileSync(file, base); expect(readOpsRegistry(file).keys).toHaveLength(1);
    mkdirSync(pieces); const item = join(pieces, 'b.yaml');
    writeFileSync(item, 'keys:\n  b.yaml#new: { type: bool }\n');
    expect(readOpsRegistry(file).keys).toHaveLength(2);
    rmSync(item); symlinkSync(join(dir, 'missing'), item);
    expect(() => readOpsRegistry(file)).toThrow(/b.yaml/);
    rmSync(pieces, { recursive: true, force: true });
    symlinkSync(join(dir, 'missing-dir'), pieces);
    expect(() => readOpsRegistry(file)).toThrow(/ops-values/);
    expect(readFileSync(file, 'utf8')).toBe(base);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('loadOpsRegistry memoizes by registry + piece signature and invalidates on add, edit, and delete', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ops-memo-'));
  resetOpsValuesMemo();
  try {
    const file = join(dir, 'ops-values.yaml'), pieces = join(dir, 'ops-values');
    writeFileSync(file, base); mkdirSync(pieces);
    const b = join(pieces, 'b.yaml');
    writeFileSync(b, 'keys:\n  b.yaml#x: { type: int, min: 0, max: 10 }\n');
    const first = loadOpsRegistry(file);
    expect(first.error).toBeNull();
    expect(loadOpsRegistry(file).reg).toBe(first.reg);
    const c = join(pieces, 'c.yaml');
    writeFileSync(c, 'keys:\n  c.yaml#y: { type: int, min: 0, max: 5 }\n');
    const second = loadOpsRegistry(file);
    expect(second.reg).not.toBe(first.reg);
    expect(second.reg?.keys.some(k => k.pattern === 'c.yaml#y')).toBe(true);
    expect(loadOpsRegistry(file).reg).toBe(second.reg);
    writeFileSync(c, 'keys:\n  c.yaml#y: { type: int, min: 0, max: 99 }\n');
    const third = loadOpsRegistry(file);
    expect(third.reg).not.toBe(second.reg);
    expect(third.reg?.keys.find(k => k.pattern === 'c.yaml#y')?.max).toBe(99);
    rmSync(c);
    const fourth = loadOpsRegistry(file);
    expect(fourth.reg).not.toBe(third.reg);
    expect(fourth.reg?.keys.some(k => k.pattern === 'c.yaml#y')).toBe(false);
  } finally { resetOpsValuesMemo(); rmSync(dir, { recursive: true, force: true }); }
});

test('workLimits and noticeNarrowingExpiries surface broken registry errors instead of falling back', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ops-err-'));
  const prevRoot = process.env.ELANOUS_RUNTIME_ROOT;
  resetOpsValuesMemo();
  try {
    const policies = join(dir, 'graphs', 'policies'), pieces = join(policies, 'ops-values');
    mkdirSync(pieces, { recursive: true });
    writeFileSync(join(policies, 'ops-values.yaml'), 'version: 1\nwriters: [OP]\nexpiry_notice_hours: 4\nkeys:\n  work-limits.yaml#body_wall_min: { type: int, min: 30, max: 480 }\n');
    writeFileSync(join(policies, 'work-limits.yaml'), 'body_wall_min: 60\n');
    writeFileSync(join(pieces, 'broken.yaml'), 'keys: [broken');
    process.env.ELANOUS_RUNTIME_ROOT = dir;
    expect(() => workLimits({}, join(dir, 'state'))).toThrow(/ops-values registry/);
    expect(() => noticeNarrowingExpiries(join(dir, 'state'), new Date(), () => true)).toThrow(/ops-values registry/);
    expect(() => noticeExpiries(join(dir, 'state'), new Date(), () => true)).toThrow(/ops-values registry/);
  } finally {
    if (prevRoot === undefined) delete process.env.ELANOUS_RUNTIME_ROOT; else process.env.ELANOUS_RUNTIME_ROOT = prevRoot;
    resetOpsValuesMemo();
    rmSync(dir, { recursive: true, force: true });
  }
});
