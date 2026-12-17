// SMART-RECEIPT-GAPS-STACK (0.4.18 P0 · 대표 12-16 «병합만 바뀐 head 는 관련 경로 안 겹치면 승계» · 12-17 감사) — real git scenes:
// a stacked PR whose base squash-landed merges main (smart-merge stack rebuild = merge commit [old head, main]) → its own diff
// shrinks but every PR byte is the same → the receipt carries (via own-content). Anything that moved a PR byte, a new own commit,
// a rebase, an evil merge or the switch off → not the same change (fail closed).
import { afterAll, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { gitAt, type GitRun } from '../../git-fs/smart-run.js';
import { createReceiptIdentity, loadReceiptIdentityPolicy, ownContentEqual, parseReceiptIdentityPolicy } from './index.js';

const YAML = (on: boolean) => `
identity:
  key: patch-id
  whitespace_counts: true
  own_change_lines_equal: true
  main_ref: main
  shallow_deepen_days: 30
  carry: { review_clear: true, review_fail: true, waiver: true, pregate_green: true }
  own_content_equal: ${on}
`;
const ON = parseReceiptIdentityPolicy(YAML(true));
const OFF = parseReceiptIdentityPolicy(YAML(false));

const roots: string[] = [];
afterAll(() => { for (const r of roots) rmSync(r, { recursive: true, force: true }); });
const ENV = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };

function repo() {
  const dir = mkdtempSync(join(tmpdir(), 'own-content-')); roots.push(dir);
  const g = gitAt(dir);
  const run = (...a: string[]) => { const r = Bun.spawnSync(['git', ...a], { cwd: dir, env: ENV }); if (r.exitCode !== 0) throw new Error(`git ${a.join(' ')}: ${r.stderr}`); return r.stdout.toString().trim(); };
  const put = (files: Record<string, string>, msg: string) => {
    for (const [f, c] of Object.entries(files)) { mkdirSync(dirname(join(dir, f)), { recursive: true }); writeFileSync(join(dir, f), c); }
    run('add', '-A'); run('commit', '-q', '-m', msg); return run('rev-parse', 'HEAD');
  };
  run('init', '-q', '-b', 'main');
  put({ 'README.md': 'r\n' }, 'm0');
  return { dir, g, run, put };
}

/** main ← A (base PR: a.ts) ← B (stacked child: b.ts) = old head · A squash-lands on main with `landedA` bytes · the child is
 *  rebuilt the smart-merge way: a merge commit [old head, main] whose tree = main + B's own commits. */
function stack(landedA = 'A\n') {
  const r = repo();
  r.run('checkout', '-q', '-b', 'a');
  r.put({ 'src/a.ts': 'A\n' }, 'A');
  r.run('checkout', '-q', '-b', 'b');
  const old = r.put({ 'src/b.ts': 'B\n' }, 'B');
  r.run('checkout', '-q', 'main');
  r.put({ 'src/a.ts': landedA, 'docs/x.md': 'x\n' }, 'squash A (+ unrelated main file)');
  const main = r.run('rev-parse', 'HEAD');
  // rebuilt tree = main ⊕ B's own commit
  r.run('checkout', '-q', '-b', 'rebuilt', main);
  r.run('cherry-pick', old);
  const tree = r.run('rev-parse', 'HEAD^{tree}');
  const newHead = r.run('commit-tree', tree, '-p', old, '-p', main, '-m', 'smart-merge: rebuild onto main');
  return { ...r, old, newHead, main };
}

const idOf = (g: ReturnType<typeof gitAt>, on = true) => createReceiptIdentity({ git: g, policy: () => (on ? ON : OFF) });

describe('SMART-RECEIPT-GAPS-STACK — own-content identity', () => {
  test('the shipped policy turns it on · absent = off · a non-boolean is an error', () => {
    expect(loadReceiptIdentityPolicy().ownContentEqual).toBe(true);
    expect(parseReceiptIdentityPolicy(YAML(true).replace('  own_content_equal: true\n', '')).ownContentEqual).toBeUndefined();
    expect(() => parseReceiptIdentityPolicy(YAML(true).replace('own_content_equal: true', 'own_content_equal: yes-ish'))).toThrow(/own_content_equal/u);
  });

  test('K1 base squash-landed with the same bytes → the stacked head carries every receipt kind (via own-content) · switch off → re-run', () => {
    const s = stack();
    const id = idOf(s.g);
    expect(id.of(s.old).ok && id.of(s.newHead).ok).toBe(true);
    // the patch-id DID change (own diff shrank from a.ts+b.ts to b.ts) — the gap
    const a = id.of(s.old); const b = id.of(s.newHead);
    expect(a.ok && b.ok && a.patchId !== b.patchId && a.files === 2 && b.files === 1).toBe(true);
    for (const kind of ['pregate-green', 'review-clear', 'review-fail', 'waiver'] as const) {
      expect(id.carries(kind, s.old, s.newHead)).toMatchObject({ same: true, via: 'own-content' });
    }
    expect(idOf(s.g, false).carries('pregate-green', s.old, s.newHead)).toMatchObject({ same: false, unmeasured: false });
  });

  test('K2 the base landed with different bytes than the child carried → not the same change', () => {
    const s = stack('A-fixed\n');
    expect(idOf(s.g).carries('pregate-green', s.old, s.newHead).same).toBe(false);
  });

  test('K3 a new own commit on top of the merge → not merge-only', () => {
    const s = stack();
    s.run('checkout', '-q', '-b', 'more', s.newHead);
    const more = s.put({ 'src/b.ts': 'B2\n' }, 'own edit');
    expect(idOf(s.g).carries('pregate-green', s.old, more).same).toBe(false);
    // even a commit that leaves bytes equal (touch + revert) is an own commit → not merge-only
    s.put({ 'src/b.ts': 'B\n' }, 'revert own edit');
    const back = s.run('rev-parse', 'HEAD');
    expect(ownContentEqual(s.g, { head: s.old, mergeBase: s.run('merge-base', 'main', s.old) }, { head: back, mergeBase: s.run('merge-base', 'main', back) })).toMatchObject({ unmeasured: false, reason: expect.stringMatching(/new own commit/u) });
  });

  test('K4 an evil merge (the merge commit edits a PR file) → not the same change', () => {
    const s = stack();
    s.run('checkout', '-q', '-b', 'evil', s.main);
    s.put({ 'src/b.ts': 'B-evil\n' }, 'tmp');
    const tree = s.run('rev-parse', 'HEAD^{tree}');
    const evil = s.run('commit-tree', tree, '-p', s.old, '-p', s.main, '-m', 'merge main');
    expect(idOf(s.g).carries('review-clear', s.old, evil).same).toBe(false);
  });

  test('K5 a rebase (old head not an ancestor) → not merge-only · K6 unreadable head → unmeasured, never same', () => {
    const s = stack();
    s.run('checkout', '-q', '-b', 'rebased', s.main);
    const rebased = s.put({ 'src/b.ts': 'B\n' }, 'B rebased');
    expect(idOf(s.g).carries('pregate-green', s.old, rebased).same).toBe(false);
    expect(idOf(s.g).carries('pregate-green', 'f'.repeat(40), s.newHead)).toMatchObject({ same: false, unmeasured: true });
  });
  // r1 terra must: a git failure is «don't know», never «different» and never «same» · a transient failure is not memoized.
  /** wrap the real git: `fail(args)` → a synthetic result (or throw) instead of running git. */
  const faulty = (g: GitRun, fail: (args: readonly string[]) => ReturnType<GitRun> | 'throw' | null): GitRun => (args, opts) => {
    const f = fail(args);
    if (f === 'throw') throw new Error('spawn EAGAIN');
    return f ?? g(args, opts);
  };
  const isAnc = (a: readonly string[]) => a[0] === 'merge-base' && a[1] === '--is-ancestor';

  test('K7 git read failure / exception inside own-content → unmeasured with a reason · never same (no carry)', () => {
    const s = stack();
    const lsTreeFails = faulty(s.g, (a) => (a[0] === 'ls-tree' ? { status: 128, stdout: '', stderr: 'fatal: bad object' } as ReturnType<GitRun> : null));
    const m1 = idOf(lsTreeFails).carries('pregate-green', s.old, s.newHead);
    expect(m1).toMatchObject({ same: false, unmeasured: true, reason: expect.stringMatching(/own-content unmeasured: trees unreadable/u) });
    const throws = faulty(s.g, (a) => (a[0] === 'rev-list' && a[1] === '--no-merges' ? 'throw' : null));
    const m2 = idOf(throws).carries('review-clear', s.old, s.newHead);
    expect(m2).toMatchObject({ same: false, unmeasured: true, reason: expect.stringMatching(/own content error/u) });
    // the direct verdict agrees
    const mb = (h: string) => s.run('merge-base', 'main', h);
    expect(ownContentEqual(throws, { head: s.old, mergeBase: mb(s.old) }, { head: s.newHead, mergeBase: mb(s.newHead) })).toMatchObject({ unmeasured: true });
  });

  test('K8 merge-base --is-ancestor rc 128 → unmeasured (not «not an ancestor») · rc 1 → measured different', () => {
    const s = stack();
    const mb = (h: string) => s.run('merge-base', 'main', h);
    const A = { head: s.old, mergeBase: mb(s.old) }; const B = { head: s.newHead, mergeBase: mb(s.newHead) };
    const rc = (n: number) => faulty(s.g, (a) => (isAnc(a) ? { status: n, stdout: '', stderr: n === 128 ? 'fatal: Not a valid commit name' : '' } as ReturnType<GitRun> : null));
    expect(ownContentEqual(rc(128), A, B)).toMatchObject({ unmeasured: true, reason: expect.stringMatching(/rc=128/u) });
    expect(idOf(rc(128)).carries('waiver', s.old, s.newHead)).toMatchObject({ same: false, unmeasured: true });
    expect(ownContentEqual(rc(1), A, B)).toMatchObject({ unmeasured: false, reason: expect.stringMatching(/not an ancestor/u) });
    expect(idOf(rc(1)).carries('waiver', s.old, s.newHead)).toMatchObject({ same: false, unmeasured: false });
  });

  test('K9 a transient failure then a retry that succeeds → carries (the failure was not cached) · a measured «different» is cached', () => {
    const s = stack();
    let broken = true; let ancCalls = 0;
    const flaky = faulty(s.g, (a) => {
      if (!isAnc(a)) return null;
      ancCalls++;
      return broken ? { status: 128, stdout: '', stderr: 'fatal: unable to read' } as ReturnType<GitRun> : null;
    });
    const id = idOf(flaky);
    expect(id.carries('pregate-green', s.old, s.newHead)).toMatchObject({ same: false, unmeasured: true });
    broken = false;
    expect(id.carries('pregate-green', s.old, s.newHead)).toMatchObject({ same: true, via: 'own-content' });
    expect(ancCalls).toBe(2);
    // a measured verdict IS memoized: a different-bytes stack asks git once
    const d = stack('A-fixed\n'); let calls = 0;
    const counted = faulty(d.g, (a) => { if (isAnc(a)) calls++; return null; });
    const id2 = idOf(counted);
    expect(id2.carries('pregate-green', d.old, d.newHead)).toMatchObject({ same: false, unmeasured: false });
    expect(id2.carries('review-clear', d.old, d.newHead)).toMatchObject({ same: false, unmeasured: false });
    expect(calls).toBe(1);
  });
});
