// LAND-HOLDS-LAST-GOOD — three scenes: an unreadable holds.json never frees held PRs, and never stops the whole line.
import { expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { holdsLastGoodPath, holdsPath, holdsUnreadable, readHolds, setHold, tickLand, vetoFor, type LandDeps, type PrInfo } from './land-graph.js';

const pr = (number: number, files: string[]): PrInfo => ({ number, head: 'a'.repeat(40), base: 'main', draft: false, state: 'OPEN', title: `pr ${number}`, author: 'x', files });
const scene = (run: (root: string) => void) => {
  const root = mkdtempSync(join(tmpdir(), 'land-holds-'));
  try { mkdirSync(join(holdsPath(root), '..'), { recursive: true }); run(root); } finally { rmSync(root, { recursive: true, force: true }); }
};

test('scene 1: a holds.json that breaks after a good read is read from the last good copy, so the held PR stays held', () => scene(root => {
  setHold(root, 101, 'wait for security review', 'DIRECTOR');
  expect(readHolds(root)['101']?.by).toBe('DIRECTOR');            // a good read keeps the copy
  expect(existsSync(holdsLastGoodPath(root))).toBe(true);
  writeFileSync(holdsPath(root), '{ broken');                        // the file breaks
  const holds = readHolds(root);
  expect(holds['101']?.reason).toBe('wait for security review');
  expect(holdsUnreadable(holds)).toBeNull();
  expect(vetoFor({ org: {}, judHold: () => null }, holds, pr(101, ['src/x.ts']))).toContain('hold by DIRECTOR');
}));

test('scene 2: with holds.json and the copy both unreadable, only security · money · delete · customer PRs wait; the rest go', () => scene(root => {
  writeFileSync(holdsPath(root), '{ broken');
  writeFileSync(holdsLastGoodPath(root), 'also broken');
  const holds = readHolds(root);
  expect(holdsUnreadable(holds)).not.toBeNull();
  const d = { org: {}, judHold: () => null };
  expect(vetoFor(d, holds, pr(201, ['src/kit/stage-slots/index.ts']))).toBeNull();
  expect(vetoFor(d, holds, pr(202, ['src/secret/vault-store.ts']))).toContain('land holds unreadable');
  expect(vetoFor(d, holds, pr(203, ['src/res-graphs/spot-workers.ts']))).toContain('money:');
  const signals = readFileSync(join(root, readdirSignals(root)), 'utf8');
  expect(signals).toContain('land-holds-unreadable');                // one WATCH line
}));

test('scene 3: once holds.json reads again the rule ends by itself and the copy follows the new file', () => scene(root => {
  writeFileSync(holdsPath(root), '{ broken');
  writeFileSync(holdsLastGoodPath(root), 'also broken');
  expect(holdsUnreadable(readHolds(root))).not.toBeNull();
  writeFileSync(holdsPath(root), JSON.stringify({ '301': { reason: 'money check', by: 'DIRECTOR', at: '2026-12-23T00:00:00Z' } }));
  const holds = readHolds(root);
  expect(holdsUnreadable(holds)).toBeNull();
  expect(vetoFor({ org: {}, judHold: () => null }, holds, pr(302, ['src/secret/vault-store.ts']))).toBeNull();
  expect(JSON.parse(readFileSync(holdsLastGoodPath(root), 'utf8'))['301'].reason).toBe('money check');
}));

test('scene 4: holds.json gone and the copy broken is «unreadable», not «no holds»: sensitive PRs wait, others go', () => scene(root => {
  writeFileSync(holdsLastGoodPath(root), 'broken copy');
  const holds = readHolds(root);
  expect(holdsUnreadable(holds)).not.toBeNull();
  const d = { org: {}, judHold: () => null };
  expect(vetoFor(d, holds, pr(401, ['src/kit/stage-slots/index.ts']))).toBeNull();
  expect(vetoFor(d, holds, pr(402, ['src/secret/vault-store.ts']))).toContain('land holds unreadable');
}));

test('scene 5: setHold keeps a broken holds.json aside even when the copy stands in, and refuses to write when it cannot move it', () => scene(root => {
  setHold(root, 501, 'first', 'DIRECTOR');
  readHolds(root);                                                      // the copy now holds #501
  writeFileSync(holdsPath(root), '{ broken');
  const now = new Date('2026-12-23T04:40:00Z');
  setHold(root, 502, 'second', 'OP', now);
  expect(readFileSync(`${holdsPath(root)}.unreadable-${now.getTime()}`, 'utf8')).toBe('{ broken');
  expect(Object.keys(readHolds(root)).sort()).toEqual(['501', '502']);
  writeFileSync(holdsPath(root), '{ broken again');
  const later = new Date('2026-12-23T04:41:00Z');
  mkdirSync(join(`${holdsPath(root)}.unreadable-${later.getTime()}`, 'occupied'), { recursive: true });   // the move cannot happen
  expect(() => setHold(root, 503, 'third', 'OP', later)).toThrow();
  expect(readFileSync(holdsPath(root), 'utf8')).toBe('{ broken again');   // nothing written over it
}));

test('scene 6: tickLand re-decides across normal → both broken → recovered (a cached decision never outlives the change)', async () => {
  const root = mkdtempSync(join(tmpdir(), 'land-holds-tick-'));
  try {
    mkdirSync(join(holdsPath(root), '..'), { recursive: true });
    const sec = { ...pr(601, ['src/secret/vault-store.ts']), head: 'b'.repeat(40) };
    const receipt = { dir: `/r/601-${'b'.repeat(12)}-host-a`, head: sec.head, host: 'host-a', focused: ['src/secret/vault-store.test.ts'], rawDir: '/raw' };
    const deps: LandDeps = {
      now: () => new Date('2026-12-23T04:40:00Z'), stateRoot: root, mode: 'live', slots: 0,
      listPrs: async () => [sec], prNow: async () => sec, receipt: () => receipt, olderReceiptHead: () => null,
      focused: () => ({ pass: 9, fail: 0 }), security: () => [], land: async () => ({ rc: 0, text: '' }), post: () => {}, record: () => {},
      incremental: { mainSha: () => 'm'.repeat(40), mainChangedFiles: () => new Set<string>(), receiptFingerprint: () => 'fp-601' },
    } as LandDeps;
    writeFileSync(holdsPath(root), '{}');
    const normal = await tickLand(deps);
    expect(normal.decisions[0]?.action).toBe('wait');
    const again = await tickLand(deps);
    expect(again.incremental?.reused).toBe(1);
    writeFileSync(holdsPath(root), '{ broken'); writeFileSync(holdsLastGoodPath(root), 'broken');
    const broken = await tickLand(deps);
    expect(broken.decisions[0]?.action).toBe('hold');
    expect(broken.decisions[0]?.why).toContain('land holds unreadable');
    expect(broken.incremental?.evaluated).toBe(1);
    writeFileSync(holdsPath(root), '{}');
    const recovered = await tickLand(deps);
    expect(recovered.decisions[0]?.action).toBe('wait');
    expect(recovered.incremental?.evaluated).toBe(1);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

/** The supervisor signal ledger the WATCH line went to (path relative to the state root). */
function readdirSignals(root: string): string {
  const { readdirSync, statSync } = require('node:fs') as typeof import('node:fs');
  const walk = (dir: string): string[] => readdirSync(dir).flatMap(n => { const p = join(dir, n); return statSync(p).isDirectory() ? walk(p) : [p]; });
  const hit = walk(root).find(p => /signal/i.test(p) && p.endsWith('.jsonl'));
  if (!hit) throw new Error('no signal ledger written');
  return hit.slice(root.length + 1);
}
