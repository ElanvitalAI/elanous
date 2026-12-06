// RECEIPT-IDENTITY-NO-MERGE-BASE (12-06) — sim scenes on real temp git: the land repo is a shallow clone whose main history is cut,
// so an old PR head (branched before the cut) has no merge-base with main. Before: unmeasured → receipt voided → re-pregate/review.
//   ① old head objects present, main cut → ONE deepen fetch → merge-base found → the receipt carries
//   ② deepen fetch fails → the receipt's recorded patch-id decides when its whitespace mode is the policy's: equal → carried
//   ②' a whitespace-blind record (--stable) under whitespace_counts: true → still fail closed (never carries)
//   ③ deepen fetch fails · recorded patch-id differs → changed (measured, not unmeasured)
//   ④ a head older than identity.shallow_deepen_days → no fetch (no refetch loop on every tick)
//   ⑤ an out-of-window head first does not spend the one deepen: a later in-window head still deepens
//   ⑦ the SHIPPED policy (whitespace_counts: true) ⊕ a pregate-shaped receipt (patchId --stable ⊕ patchIdVerbatim) → carried;
//      a whitespace-only own edit on the new head → not reused
//   ⑥ land graph GREEN reuse (reuseByIdentity) passes the receipt's recorded patchId → carry row · a different record → no reuse
import { afterAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gitAt, type GitRun } from '../../git-fs/smart-run.js';
import { createReceiptIdentity, deepenShallowMain, loadReceiptIdentityPolicy, parseReceiptIdentityPolicy, RECEIPT_IDENTITY_POLICY_FILE, type ReceiptCarried, type ReceiptIdentityPolicy } from './index.js';
import { reuseByIdentity } from '../../cli/land-graph-cli.js';
import type { Receipt } from '../../land-graph/land-graph.js';

const POLICY: ReceiptIdentityPolicy = parseReceiptIdentityPolicy(`
identity:
  key: patch-id
  whitespace_counts: true
  own_change_lines_equal: true
  main_ref: origin/main
  shallow_deepen_days: 30
  carry: { review_clear: true, review_fail: true, waiver: true, pregate_green: true }
`);
/** The whitespace-blind policy a pregate `--stable` record can stand for. */
const BLIND: ReceiptIdentityPolicy = { ...POLICY, whitespaceCounts: false };
const STABLE = (patchId: string) => ({ patchId, whitespaceCounts: false });

const roots: string[] = [];
afterAll(() => { for (const r of roots) rmSync(r, { recursive: true, force: true }); });
const tmp = () => { const d = mkdtempSync(join(tmpdir(), 'receipt-shallow-')); roots.push(d); return d; };
const ok = (g: GitRun, ...args: string[]) => { const r = g(args); if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`); return r.stdout.trim(); };
const lines = (n: number, tag: string) => Array.from({ length: n }, (_, i) => `${tag}${i}`).join('\n') + '\n';

/** origin: main c0 → PR branch (old head) → main moves 4 commits → PR merges main (new head).
 *  land: `git clone --depth 1` of main (history cut at the tip) ⊕ the two PR heads fetched. */
function world(o: { oldDate?: string } = {}) {
  const src = tmp();
  const s = gitAt(src);
  ok(s, 'init', '-q', '-b', 'main'); ok(s, 'config', 'user.name', 't'); ok(s, 'config', 'user.email', 't@t'); ok(s, 'config', 'commit.gpgsign', 'false');
  const put = (f: string, body: string, msg: string, env?: Record<string, string>) => {
    writeFileSync(join(src, f), body); ok(s, 'add', '-A');
    const r = s(['commit', '-q', '-m', msg], env ? { env } : undefined);
    if (r.status !== 0) throw new Error(r.stderr);
    return ok(s, 'rev-parse', 'HEAD');
  };
  put('a.ts', lines(40, 'a'), 'c0'); put('b.ts', lines(40, 'b'), 'c0b');
  ok(s, 'checkout', '-q', '-b', 'pr');
  const date = o.oldDate ? { GIT_COMMITTER_DATE: o.oldDate, GIT_AUTHOR_DATE: o.oldDate } : undefined;
  const oldHead = put('a.ts', lines(40, 'a').replace('a5\n', 'a5 PR\n'), 'pr: a5', date);
  // what pregate.py records: patchId = `git diff mb head | patch-id --stable` ⊕ patchIdVerbatim = the kit's diff form | --verbatim
  const recorded = (ok(s, 'diff', 'main', oldHead) + '\n');
  const pid = s(['patch-id', '--stable'], { input: recorded }).stdout.trim().split(/\s+/u)[0]!;
  const dv = s(['diff', '--no-ext-diff', '--no-color', '--binary', '--no-renames', 'main', oldHead]).stdout;
  const pidV = s(['patch-id', '--verbatim'], { input: dv.endsWith('\n') ? dv : `${dv}\n` }).stdout.trim().split(/\s+/u)[0]!;
  ok(s, 'checkout', '-q', 'main');
  for (let i = 0; i < 4; i++) put('b.ts', lines(40, 'b').replace(`b${i * 5}\n`, `b${i * 5} main\n`), `main ${i}`);
  ok(s, 'checkout', '-q', 'pr'); ok(s, 'merge', '-q', '--no-edit', 'main');
  const newHead = ok(s, 'rev-parse', 'HEAD');
  ok(s, 'checkout', '-q', 'main');
  const land = join(tmp(), 'land');
  ok(gitAt(tmpdir()), 'clone', '-q', '--depth', '1', '--branch', 'main', `file://${src}`, land);
  const l = gitAt(land);
  ok(l, 'fetch', '-q', 'origin', `${oldHead}`); ok(l, 'fetch', '-q', 'origin', `${newHead}`);
  // a sibling new head with a whitespace-only extra own edit (a5 PR → a5 PR + trailing space)
  ok(s, 'checkout', '-q', '-b', 'pr-ws', newHead);
  writeFileSync(join(src, 'a.ts'), readFileSync(join(src, 'a.ts'), 'utf8').replace('a5 PR\n', 'a5 PR \n')); ok(s, 'add', '-A'); ok(s, 'commit', '-q', '-m', 'ws');
  const wsHead = ok(s, 'rev-parse', 'HEAD'); ok(s, 'checkout', '-q', 'main');
  ok(l, 'fetch', '-q', 'origin', wsHead);
  return { src, land, l, oldHead, newHead, wsHead, recordedPatchId: pid, recordedVerbatim: pidV };
}

describe('receipt identity on a shallow land repo (no merge-base with main)', () => {
  test('setup reproduces the 12-06 fault: old head has no merge-base with the cut main', () => {
    const w = world();
    expect(ok(w.l, 'rev-parse', '--is-shallow-repository')).toBe('true');
    expect(w.l(['merge-base', 'origin/main', w.oldHead]).status).not.toBe(0);
  });

  test('① deepen once → merge-base found → the receipt carries (no re-pregate)', () => {
    const w = world();
    const unmeasured: string[] = [];
    const id = createReceiptIdentity({ git: w.l, policy: () => POLICY, onUnmeasured: (h, r) => unmeasured.push(`${h}:${r}`) });
    const m = id.carries('pregate-green', w.oldHead, w.newHead);
    expect(m.same).toBe(true);
    expect(unmeasured).toEqual([]);
    expect(w.l(['merge-base', 'origin/main', w.oldHead]).status).toBe(0);
  });

  test('② deepen fetch fails → recorded patch-id equal (same whitespace mode) → carried via recorded-patch-id', () => {
    const w = world();
    ok(w.l, 'remote', 'set-url', 'origin', `file://${join(w.src, 'gone')}`);
    const id = createReceiptIdentity({ git: w.l, policy: () => BLIND });
    expect(id.carries('pregate-green', w.oldHead, w.newHead).same).toBe(false); // nothing recorded → still fail closed
    const m = id.carries('pregate-green', w.oldHead, w.newHead, STABLE(w.recordedPatchId));
    expect(m.same).toBe(true);
    expect(m.same && m.via).toBe('recorded-patch-id');
  });

  test("②' whitespace_counts: true · only a --stable record → fail closed (a whitespace change could hide behind it)", () => {
    const w = world();
    ok(w.l, 'remote', 'set-url', 'origin', `file://${join(w.src, 'gone')}`);
    const id = createReceiptIdentity({ git: w.l, policy: () => POLICY });
    const m = id.carries('pregate-green', w.oldHead, w.newHead, STABLE(w.recordedPatchId));
    expect(m.same).toBe(false);
    expect(!m.same && m.unmeasured).toBe(true);
  });

  test('③ deepen fetch fails → recorded patch-id differs → changed (measured, the receipt is void)', () => {
    const w = world();
    ok(w.l, 'remote', 'set-url', 'origin', `file://${join(w.src, 'gone')}`);
    const id = createReceiptIdentity({ git: w.l, policy: () => BLIND });
    const m = id.carries('pregate-green', w.oldHead, w.newHead, STABLE('f'.repeat(40)));
    expect(m.same).toBe(false);
    expect(!m.same && m.unmeasured).toBe(false);
  });

  test('④ head older than shallow_deepen_days → no fetch (no refetch every tick)', () => {
    const w = world({ oldDate: '2026-01-01T00:00:00Z' });
    const calls: string[][] = [];
    const spy: GitRun = (args, o) => { calls.push([...args]); return w.l(args, o); };
    const r = deepenShallowMain(spy, w.oldHead, POLICY, Date.parse('2026-12-06T00:00:00Z'));
    expect(r.deepened).toBe(false);
    expect(r.reason).toContain('older than');
    expect(calls.some(a => a[0] === 'fetch')).toBe(false);
  });

  test('⑤ an out-of-window head first does not spend the one deepen — a later in-window head still deepens', () => {
    const w = world();
    // a second, very old PR head in the same land repo (branched from the cut-off main history)
    const s = gitAt(w.src);
    ok(s, 'checkout', '-q', '-b', 'old', `${w.oldHead}~1`);
    writeFileSync(join(w.src, 'c.ts'), 'old\n'); ok(s, 'add', '-A');
    const r = s(['commit', '-q', '-m', 'old pr'], { env: { GIT_COMMITTER_DATE: '2026-01-01T00:00:00Z', GIT_AUTHOR_DATE: '2026-01-01T00:00:00Z' } });
    expect(r.status).toBe(0);
    const ancient = ok(s, 'rev-parse', 'HEAD'); ok(s, 'checkout', '-q', 'main');
    ok(w.l, 'fetch', '-q', 'origin', ancient);
    const fetches: string[][] = [];
    const spy: GitRun = (args, o) => { if (args[0] === 'fetch') fetches.push([...args]); return w.l(args, o); };
    const id = createReceiptIdentity({ git: spy, policy: () => ({ ...POLICY, shallowDeepenDays: Math.max(1, Math.ceil((Date.now() - Date.parse('2026-01-01T00:00:00Z')) / 86_400_000) - 2) }) });
    expect(id.of(ancient).ok).toBe(false);          // outside the window → no fetch
    expect(fetches.length).toBe(0);
    expect(id.carries('pregate-green', w.oldHead, w.newHead).same).toBe(true); // in window → the one deepen still happens
    expect(fetches.length).toBe(1);
  });

  test('⑥ land GREEN reuse passes the recorded patchId: equal → reused + carry row · different → not reused', () => {
    const w = world();
    ok(w.l, 'remote', 'set-url', 'origin', `file://${join(w.src, 'gone')}`);
    const id = createReceiptIdentity({ git: w.l, policy: () => BLIND });
    const receipt = (patchId: string): Receipt => ({ dir: '/r', head: w.oldHead, host: 'h', focused: [], rawDir: '', patchId });
    const rows: ReceiptCarried[] = [];
    const carries = (old: string, rec?: { patchId: string; whitespaceCounts: boolean }) => id.carries('pregate-green', old, w.newHead, rec);
    const hit = reuseByIdentity([receipt(w.recordedPatchId)], w.newHead, carries, c => rows.push(c), 42);
    expect(hit?.reusedFrom).toBe(w.oldHead);
    expect(hit?.reusedVia).toBe('patch-id');
    expect(rows.map(r => r.via)).toEqual(['recorded-patch-id']);
    expect(reuseByIdentity([receipt('e'.repeat(40))], w.newHead, carries, c => rows.push(c), 42)).toBeNull();
    // a same-head receipt with a different record is never reused on its sibling's matching record
    const wrong = { ...receipt('e'.repeat(40)), dir: '/wrong' };
    const pick = reuseByIdentity([receipt(w.recordedPatchId), wrong], w.newHead, carries, () => {}, 42);
    expect(pick?.dir).toBe('/r');
  });

  test('⑦ shipped policy · deepen fails · pregate-shaped receipt → carried on patchIdVerbatim · whitespace-only edit → not reused', () => {
    const w = world();
    ok(w.l, 'remote', 'set-url', 'origin', `file://${join(w.src, 'gone')}`);
    const shipped = { ...loadReceiptIdentityPolicy(RECEIPT_IDENTITY_POLICY_FILE) };
    expect(shipped.whitespaceCounts).toBe(true);
    expect(shipped.mainRef).toBe('origin/main');
    const id = createReceiptIdentity({ git: w.l, policy: () => shipped });
    const receipt: Receipt = { dir: '/r', head: w.oldHead, host: 'h', focused: [], rawDir: '', patchId: w.recordedPatchId, patchIdVerbatim: w.recordedVerbatim };
    const carriesTo = (to: string) => (old: string, rec?: { patchId: string; whitespaceCounts: boolean }) => id.carries('pregate-green', old, to, rec);
    const hit = reuseByIdentity([receipt], w.newHead, carriesTo(w.newHead));
    expect(hit?.reusedFrom).toBe(w.oldHead);
    expect(reuseByIdentity([receipt], w.wsHead, carriesTo(w.wsHead))).toBeNull();
    // the --stable record alone would have hidden the whitespace edit: it is never used under whitespace_counts: true
    expect(reuseByIdentity([{ ...receipt, patchIdVerbatim: undefined } as Receipt], w.wsHead, carriesTo(w.wsHead))).toBeNull();
  });

  test('not shallow → no fetch', () => {
    const w = world();
    const s = gitAt(w.src);
    const calls: string[][] = [];
    const spy: GitRun = (args, o) => { calls.push([...args]); return s(args, o); };
    expect(deepenShallowMain(spy, w.oldHead, POLICY).reason).toBe('not shallow');
    expect(calls.some(a => a[0] === 'fetch')).toBe(false);
  });
});
