import { afterEach, expect, test } from 'bun:test';
import { linkSync, mkdirSync, mkdtempSync, readdirSync, rmSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { diskLines, loadDiskKindsPolicy, measureDiskKinds, type DiskKindsPolicy } from './disk.js';

const homes: string[] = [];
afterEach(() => { for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true }); });
const MB = 1024 * 1024;
const newHome = (files: Record<string, number>): string => {
  const home = mkdtempSync(join(tmpdir(), 'disk-kinds-'));
  homes.push(home);
  for (const [path, size] of Object.entries(files)) { mkdirSync(join(home, path, '..'), { recursive: true }); writeFileSync(join(home, path), Buffer.alloc(size, 1)); }
  return home;
};
const policy = (kinds: Record<string, string[]>): DiskKindsPolicy => ({ kindSeconds: 10, overallSeconds: 20, evidenceLimit: 5, hiddenNames: ['*token*'], kinds });
const statfs = () => ({ totalBytes: 100 * 1024 ** 3, usedBytes: 40 * 1024 ** 3, freeBytes: 60 * 1024 ** 3 });

test('a closed folder is named with its reason and its kind has no size; the other kind keeps its own', () => {
  const home = newHome({ 'work/open/a': 12 * MB, 'work/closed/b': 12 * MB, 'records/r': 12 * MB });
  const readDir = (path: string) => { if (path.endsWith('/closed')) throw Object.assign(new Error('no'), { code: 'EACCES' }); return readdirSync(path, { withFileTypes: true }); };
  const seen = measureDiskKinds(policy({ work: ['${home}/work'], records: ['${home}/records'] }), { home, statfs, readDir });
  expect(seen.kinds[0]).toMatchObject({ kind: 'work', gb: null, atLeastGb: 0.01, why: '1 folder(s) could not be read', unread: [`${home}/work/closed (EACCES)`] });
  expect(seen.kinds[1]).toMatchObject({ kind: 'records', gb: 0.01 });
  expect(seen.unnamed).toBeNull();
  expect(diskLines(seen)).toContain(`could not be read: ${home}/work/closed (EACCES)`);
});

test('a folder that is not there is 0, and a kept-back name is counted but never told', () => {
  const home = newHome({ 'work/my-token/a': 12 * MB, 'work/plain/b': 12 * MB });
  const seen = measureDiskKinds(policy({ work: ['${home}/work'], none: ['${home}/not-there'] }), { home, statfs });
  expect(seen.kinds).toMatchObject([{ gb: 0.02, largest: [{ name: 'plain', gb: 0.01 }] }, { gb: 0, largest: [] }]);
  expect(seen.unnamed).toBe(39.98);
  const closed = measureDiskKinds(policy({ work: ['${home}/work'] }), { home, statfs, readDir: (path) => { if (path.endsWith('token')) throw Object.assign(new Error('no'), { code: 'EACCES' }); return readdirSync(path, { withFileTypes: true }); } });
  expect(closed.kinds[0]!.unread).toEqual(['a folder whose name is kept back (EACCES)']);
});

test('a file with two names counts once, and an image counts what it holds and not its length', () => {
  const home = newHome({ 'a/one': 12 * MB, 'b/image': 0 });
  linkSync(join(home, 'a/one'), join(home, 'b/same'));
  truncateSync(join(home, 'b/image'), 5 * 1024 ** 3);
  expect(measureDiskKinds(policy({ a: ['${home}/a'], b: ['${home}/b'] }), { home, statfs }).kinds.map(k => k.gb)).toEqual([0.01, 0]);
});

test('a reading that ran out of time has no size', () => {
  const home = newHome({ 'work/x/a': MB, 'work/y/b': MB });
  let at = 0;
  const seen = measureDiskKinds(policy({ work: ['${home}/work'] }), { home, statfs, nowMs: () => (at += 4000) });
  expect(seen.kinds[0]).toMatchObject({ gb: null, why: 'the time for this kind was used up' });
});

test('docker answers with sizes, with nonsense, or is not there', () => {
  const home = newHome({});
  const read = (answer: { status: number | null; stdout: string; missing: boolean }) => measureDiskKinds(policy({ container_images: ['docker'] }), { home, statfs, run: () => answer }).kinds[0]!;
  expect(read({ status: 0, stdout: '{"Type":"Images","Size":"10.7GB"}\n{"Type":"Build Cache","Size":"0B"}\n', missing: false })).toMatchObject({ gb: 9.97, largest: [{ name: 'Images', gb: 9.97 }, { name: 'Build Cache', gb: 0 }] });
  expect(read({ status: 0, stdout: '{"Type":"Images","Size":"1GB"}\nbroken\n', missing: false })).toMatchObject({ gb: null, why: 'docker did not say how much it uses' });
  expect(read({ status: null, stdout: '', missing: true }).why).toContain('docker is not on this server');
});

test('some kinds alone are read, and a kind nobody knows is refused', () => {
  const home = newHome({ 'a/one': 12 * MB, 'b/two': 12 * MB });
  const kinds = { a: ['${home}/a'], b: ['${home}/b'] };
  expect(measureDiskKinds(policy(kinds), { home, statfs, only: ['b'] })).toMatchObject({ unnamed: null, kinds: [{ kind: 'b', gb: 0.01 }] });
  expect(() => measureDiskKinds(policy(kinds), { home, statfs, only: ['c'] })).toThrow('No kind «c». Kinds: a, b');
});

test('the shipped policy reads', () => { expect(Object.keys(loadDiskKindsPolicy().kinds)).toContain('ended_tests'); });
