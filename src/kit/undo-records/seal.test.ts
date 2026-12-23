import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sealRecord, sealedOnly } from './seal.js';
import type { Measurement } from './assessment.js';

const roots: string[] = [];
const root = () => { const dir = mkdtempSync(join(tmpdir(), 'undo-seal-')); roots.push(dir); return dir; };
afterEach(() => { for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true }); });
const record: Measurement = { cell: 'A', row: 'C1', part: 'part', rowHash: 'r', scene: 'w/s', sceneFiles: { b: '2', a: '1' }, productFiles: { p: '3' }, commit: 'c', patch: 'p', firstRedLine: 'red', greenSeeds: [1, 2, 3, 4, 5], without: 'red', server: 's', time: 't' };

test('only authentic records survive; key is private and stable', () => {
  const dir = root();
  expect(sealedOnly(dir, [record])).toEqual({ records: [], unsealed: 1 });
  const sealed = sealRecord(dir, record);
  const forged: typeof sealed = { ...sealed, seal: '0'.repeat(64) };
  const key = readFileSync(join(dir, 'undo-records', 'seal.key'));
  expect(key.length).toBe(32);
  expect(statSync(join(dir, 'undo-records', 'seal.key')).mode & 0o777).toBe(0o600);
  expect(sealRecord(dir, record).seal).toBe(sealed.seal);
  expect(readFileSync(join(dir, 'undo-records', 'seal.key'))).toEqual(key);
  expect(sealedOnly(dir, [sealed, record, forged, { ...sealed, part: 'changed' }])).toEqual({ records: [sealed], unsealed: 3 });
  expect(sealedOnly(root(), [sealed])).toEqual({ records: [], unsealed: 1 });
});

test('canonical nested object key ordering does not affect authentication', () => {
  const dir = root();
  const sealed = sealRecord(dir, record);
  const reordered = { ...sealed, sceneFiles: { a: '1', b: '2' } };
  expect(sealedOnly(dir, [reordered])).toEqual({ records: [reordered], unsealed: 0 });
});
