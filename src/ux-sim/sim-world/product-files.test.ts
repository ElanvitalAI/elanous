import { expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { pinProductFiles, productReader } from './product-files.js';
import { createSimWorldRecorder } from './recorder.js';

test('checkout reads record the exact hash and reject escapes, tests, sim and missing files', () => {
  const root = mkdtempSync(join(tmpdir(), 'product-reader-'));
  try {
    mkdirSync(join(root, 'src/ux-sim'), { recursive: true });
    mkdirSync(join(root, 'tests'), { recursive: true });
    writeFileSync(join(root, 'source.ts'), 'product');
    writeFileSync(join(root, 'src/ux-sim/a.ts'), 'sim');
    writeFileSync(join(root, 'tests/a.ts'), 'test');
    writeFileSync(join(root, 'source.test.ts'), 'test');
    symlinkSync('/etc/passwd', join(root, 'link'));
    const events: unknown[] = [];
    const seen = new Set<string>();
    const recorder = createSimWorldRecorder({ dir: root, world: 'supervisors', scenario: 'fixture', engine: 'legacy', seed: 1 });
    const read = productReader(root, { ...recorder, event: (kind, data) => { events.push({ kind, data }); } }, seen);
    expect(read('source.ts')).toBe('product');
    expect([...seen]).toEqual(['source.ts']);
    expect(events).toEqual([{ kind: 'product.read', data: { path: 'source.ts', sha256: createHash('sha256').update('product').digest('hex') } }]);
    for (const path of ['../etc/passwd', '/etc/passwd', 'link', 'src/ux-sim/a.ts', 'tests/a.ts', 'source.test.ts', 'missing']) expect(() => read(path)).toThrow();
    expect([...seen]).toEqual(['source.ts']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('green evidence initializes once and a forged or different list is never overwritten', () => {
  const root = mkdtempSync(join(tmpdir(), 'product-pin-'));
  try {
    const file = join(root, 'expect.json');
    const key = 'supervisors/FIXTURE';
    writeFileSync(file, JSON.stringify({ schema: 1, entries: { [key]: { expect: 'green', greenSince: '2026-01-01', reason: 'fixture' } } }));
    expect(pinProductFiles(file, 'supervisors', 'FIXTURE', 'legacy', ['source.ts'])).toBeNull();
    expect(JSON.parse(readFileSync(file, 'utf8')).entries[key].productFiles).toEqual(['source.ts']);
    expect(pinProductFiles(file, 'supervisors', 'FIXTURE', 'graph', [])).toBe('product files expected ["source.ts"], observed []');
    expect(JSON.parse(readFileSync(file, 'utf8')).entries[key].productFiles).toEqual(['source.ts']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
