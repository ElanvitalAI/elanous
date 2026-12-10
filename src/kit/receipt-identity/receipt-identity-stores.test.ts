// #44540 review must-fix (12-09 21:3x · terra): ① the main sha a cache key names must be the main the identity was measured on ·
// ② only an unreadable head is shared with the next tick process as a miss · ③ the second-process proof runs on the REAL file
// stores (sharedIdentityStore · fileMissStore) in a temp state root, not on Maps.
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createReceiptIdentity, fileMissStore, sharedIdentityStore, type ReceiptIdentityPolicy } from './index.js';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const root = (): string => { const d = mkdtempSync(join(tmpdir(), 'receipt-id-stores-')); dirs.push(d); return d; };
const sha = (tag: string, n: number): string => `${tag}${String(n).padStart(40 - tag.length, '0')}`;
const POLICY = { mainRef: 'origin/main', whitespaceCounts: false, diskCacheMax: 100,
  carry: { 'pregate-green': true, 'review-clear': true, 'review-fail': true, waiver: true } } as unknown as ReceiptIdentityPolicy;
const H = sha('c', 1);
const MAIN_OLD = sha('d', 1);
const MAIN_NEW = sha('d', 2);
const MB = (main: string): string => (main === MAIN_OLD ? sha('b', 1) : sha('b', 2));

/** A fake git whose main ref can move · main lookups can fail · the head can be gone. Records every call. */
function world(o: { main?: () => string | null; headGone?: boolean } = {}) {
  const calls: string[][] = [];
  const git = (args: string[]) => {
    calls.push(args);
    if (args[0] === 'rev-parse') {
      const ref = args[2]!.replace('^{commit}', '');
      if (ref === 'origin/main') { const m = (o.main ?? (() => MAIN_OLD))(); return m ? { status: 0, stdout: `${m}\n`, stderr: '' } : { status: 128, stdout: '', stderr: 'transient' }; }
      return o.headGone ? { status: 128, stdout: '', stderr: 'gone' } : { status: 0, stdout: `${ref}\n`, stderr: '' };
    }
    if (args[0] === 'merge-base') return { status: 0, stdout: `${MB(args[1]!)}\n`, stderr: '' };
    if (args[0] === 'diff') return { status: 0, stdout: 'diff --git a/x b/x\n+++ b/x\n+same line\n', stderr: '' };
    if (args[0] === 'patch-id') return { status: 0, stdout: `${sha('e', 1)} ${sha('0', 0)}\n`, stderr: '' };
    return { status: 1, stdout: '', stderr: 'no' };
  };
  return { calls, git, mergeBases: () => calls.filter(c => c[0] === 'merge-base') };
}
const stores = (stateRoot: string) => ({ store: sharedIdentityStore(stateRoot), missStore: fileMissStore(join(stateRoot, 'land-graph', 'receipt-identity-miss.json')) });

describe('#44540 review · receipt identity stores', () => {
  test('① main moves inside the TTL: the identity is stored under the main sha it was measured on (never the TTL-cached one)', () => {
    let main = MAIN_OLD;
    const w = world({ main: () => main });
    const keys = new Map<string, { mergeBase?: string }>();
    const store = { get: (k: string) => keys.get(k) as never, set: (k: string, v: unknown) => { keys.set(k, v as never); } };
    const id = createReceiptIdentity({ git: w.git as never, policy: () => POLICY, mainRefTtlMs: 60_000, now: () => 1_000, store });
    expect(id.of(sha('c', 2)).ok).toBe(true);          // main read = MAIN_OLD (cached for the TTL)
    main = MAIN_NEW;                                    // main moves; the TTL alone would still answer MAIN_OLD
    const r = id.of(H);
    expect(r.ok && r.mergeBase).toBe(MB(MAIN_NEW));     // measured on the live main
    const mainKeys = [...keys.entries()].filter(([k]) => k.startsWith(`main\0${H}`));
    expect(mainKeys.map(([k]) => k.split('\0')[2])).toEqual([MAIN_NEW]);   // key names the measured sha
    expect(mainKeys[0]![1].mergeBase).toBe(MB(MAIN_NEW));
    // the old sha is asked again (a process whose TTL still says MAIN_OLD) → no new-main identity is served under it
    expect(keys.has(`main\0${H}\0${MAIN_OLD}\0false`)).toBe(false);
  });

  test('③ real file stores: process A measures and writes · a fresh process B reads it back — 0 merge-base', () => {
    const stateRoot = root();
    const a = world();
    expect(createReceiptIdentity({ git: a.git as never, policy: () => POLICY, ...stores(stateRoot) }).of(H).ok).toBe(true);
    expect(readFileSync(join(stateRoot, 'land-graph', 'receipt-identity-cache.jsonl'), 'utf8')).toContain(H);
    const b = world();
    const r = createReceiptIdentity({ git: b.git as never, policy: () => POLICY, ...stores(stateRoot) }).of(H);
    expect(r.ok).toBe(true);
    expect(b.mergeBases().length).toBe(0);
  });

  test('② a transient main failure is not persisted — the next process re-measures at once · a gone head is', () => {
    const stateRoot = root();
    const a = world({ main: () => null });
    const failed = createReceiptIdentity({ git: a.git as never, policy: () => POLICY, ...stores(stateRoot) }).of(H);
    expect(failed.ok).toBe(false);
    const b = world();
    expect(createReceiptIdentity({ git: b.git as never, policy: () => POLICY, ...stores(stateRoot) }).of(H).ok).toBe(true);
    expect(b.mergeBases().length).toBe(1);

    const gone = sha('c', 9);
    const c = world({ headGone: true });
    expect(createReceiptIdentity({ git: c.git as never, policy: () => POLICY, ...stores(stateRoot), ensure: () => {} }).of(gone).ok).toBe(false);
    const d = world();
    let ensured = 0;
    const r = createReceiptIdentity({ git: d.git as never, policy: () => POLICY, ...stores(stateRoot), ensure: () => { ensured++; } }).of(gone);
    expect(r.ok).toBe(false);
    expect(ensured + d.mergeBases().length).toBe(0);
  });
});
