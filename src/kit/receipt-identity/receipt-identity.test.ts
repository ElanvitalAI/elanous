// LAND-SMART-RECEIPT-PATCHID (0.4.6 P0) — edge scenes on real temp git repos: which head moves keep a receipt (same PR-own diff
// identity) and which invalidate it. The policy is a literal here; one scene proves the shipped YAML parses.
import { afterAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { gitAt, type GitRun } from '../../git-fs/smart-run.js';
import { reviewAdmission, parseReviewHoldPolicy, type ReviewHoldFacts } from '../../land-graph/review-hold.js';
import {
  compareIdentity, createReceiptIdentity, dispositionKeyOf, identityGroups, loadReceiptIdentityPolicy, ownIdentity, parseReceiptIdentityPolicy, RECEIPT_IDENTITY_POLICY_FILE,
  type ReceiptIdentityPolicy,
} from './index.js';

const IDENTITY_YAML = (ws = true) => `
identity:
  key: patch-id
  whitespace_counts: ${ws}
  own_change_lines_equal: true
  main_ref: main
  shallow_deepen_days: 30
  carry: { review_clear: true, review_fail: true, waiver: true, pregate_green: true }
`;
const POLICY = parseReceiptIdentityPolicy(IDENTITY_YAML());
const ONE_CANDIDATE = 1;
const HOLD = parseReviewHoldPolicy(`
require_review:
  pregate_status: [REVIEW_REQUIRED]
  min_candidates: ${ONE_CANDIDATE}
  security4_path_contact: false
clear_verdicts: [pass, warn]
fail_verdicts: [fail]
fail_blocks_head: true
waiver: { ledger: land-graph/review-waivers.jsonl, actors: [CROWN, OP] }
held: { labels: ['hold:review'], title_markers: [] }
`);

const roots: string[] = [];
afterAll(() => { for (const r of roots) rmSync(r, { recursive: true, force: true }); });

class Repo {
  readonly dir = mkdtempSync(join(tmpdir(), 'receipt-identity-'));
  readonly git: GitRun = gitAt(this.dir);
  constructor(files: Record<string, string>) {
    roots.push(this.dir);
    this.run('init', '-q', '-b', 'main');
    this.run('config', 'user.name', 't'); this.run('config', 'user.email', 't@t'); this.run('config', 'commit.gpgsign', 'false');
    this.commit(files, 'init');
  }
  run(...args: string[]): string {
    const r = this.git(args);
    if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr || r.stdout}`);
    return r.stdout.trim();
  }
  write(files: Record<string, string>): void {
    for (const [f, body] of Object.entries(files)) { mkdirSync(dirname(join(this.dir, f)), { recursive: true }); writeFileSync(join(this.dir, f), body); }
  }
  commit(files: Record<string, string>, msg: string): string {
    this.write(files);
    this.run('add', '-A');
    this.run('commit', '-q', '-m', msg);
    return this.run('rev-parse', 'HEAD');
  }
  checkout(ref: string, create = false): void { this.run('checkout', '-q', ...(create ? ['-b'] : []), ref); }
  /** Merge main into the current branch; `resolve` writes the files of a conflicted merge before it is committed. */
  mergeMain(resolve?: Record<string, string>): string {
    const r = this.git(['merge', '-q', '--no-edit', 'main']);
    if (r.status !== 0) {
      if (!resolve) throw new Error(`merge conflict: ${r.stdout}`);
      this.write(resolve); this.run('add', '-A'); this.run('commit', '-q', '--no-edit');
    }
    return this.run('rev-parse', 'HEAD');
  }
  same(a: string, b: string, policy: ReceiptIdentityPolicy = POLICY) { return compareIdentity(ownIdentity(this.git, a, policy), ownIdentity(this.git, b, policy), policy); }
}

const lines = (n: number, tag = 'l') => Array.from({ length: n }, (_, i) => `${tag}${i}`).join('\n') + '\n';

/** main with a.ts / b.ts / c.ts · PR branch `pr` editing a.ts line 5. */
function world() {
  const r = new Repo({ 'src/a.ts': lines(40, 'a'), 'src/b.ts': lines(40, 'b'), 'src/c.ts': lines(40, 'c') });
  r.checkout('pr', true);
  const h0 = r.commit({ 'src/a.ts': lines(40, 'a').replace('a5\n', 'a5 PR\n') }, 'pr: edit a5');
  return { r, h0 };
}

describe('receipt identity — edge scenes (real git)', () => {
  test('shipped YAML parses (identity section)', () => {
    const p = loadReceiptIdentityPolicy(RECEIPT_IDENTITY_POLICY_FILE);
    expect(p.key).toBe('patch-id');
    expect(p.whitespaceCounts).toBe(true);
    expect(p.carry['review-fail']).toBe(true);
  });

  test('main merge with no conflict → same identity', () => {
    const { r, h0 } = world();
    r.checkout('main'); r.commit({ 'src/b.ts': lines(40, 'b').replace('b1\n', 'b1 main\n') }, 'main: b1');
    r.checkout('pr'); const h1 = r.mergeMain();
    expect(r.same(h0, h1).same).toBe(true);
  });

  test('main edits a line inside the PR hunk context → same (own change lines; stable patch-id alone would differ)', () => {
    const { r, h0 } = world();
    r.checkout('main'); r.commit({ 'src/a.ts': lines(40, 'a').replace('a7\n', 'a7 main\n') }, 'main: a7 (inside the PR hunk context)');
    r.checkout('pr'); const h1 = r.mergeMain();
    const m = r.same(h0, h1);
    expect(m.same).toBe(true);
    expect(m.same && m.via).toBe('own-change-lines');
    const strict = { ...POLICY, ownChangeLinesEqual: false };
    expect(r.same(h0, h1, strict).same).toBe(false);
  });

  test('main merge with a conflict resolved in the PR\'s own file → changed (invalid)', () => {
    const { r, h0 } = world();
    r.checkout('main'); r.commit({ 'src/a.ts': lines(40, 'a').replace('a5\n', 'a5 MAIN\n') }, 'main: a5');
    r.checkout('pr'); const h1 = r.mergeMain({ 'src/a.ts': lines(40, 'a').replace('a5\n', 'a5 PR+MAIN\n') });
    const m = r.same(h0, h1);
    expect(m.same).toBe(false);
    expect(!m.same && m.unmeasured).toBe(false);
  });

  test('rebase onto a newer main (no own change) → same', () => {
    const { r, h0 } = world();
    r.checkout('main'); r.commit({ 'src/c.ts': lines(40, 'c').replace('c9\n', 'c9 main\n') }, 'main: c9');
    r.checkout('pr'); r.run('rebase', '-q', 'main'); const h1 = r.run('rev-parse', 'HEAD');
    expect(r.same(h0, h1).same).toBe(true);
  });

  test('squash of the PR\'s own commits (same tree) → same', () => {
    const { r, h0 } = world();
    const h1 = r.commit({ 'src/b.ts': lines(40, 'b').replace('b3\n', 'b3 PR\n') }, 'pr: b3');
    r.run('reset', '-q', '--soft', 'main'); r.run('commit', '-q', '-m', 'squashed');
    const h2 = r.run('rev-parse', 'HEAD');
    expect(r.same(h1, h2).same).toBe(true);
    expect(r.same(h0, h2).same).toBe(false);
  });

  test('a whitespace-only / comment-only own commit → changed by default · whitespace_counts=false ignores whitespace', () => {
    const { r, h0 } = world();
    const ws = r.commit({ 'src/a.ts': lines(40, 'a').replace('a5\n', 'a5 PR   \n') }, 'pr: trailing spaces');
    expect(r.same(h0, ws).same).toBe(false);
    expect(r.same(h0, ws, parseReceiptIdentityPolicy(IDENTITY_YAML(false))).same).toBe(true);
    const cm = r.commit({ 'src/a.ts': lines(40, 'a').replace('a5\n', 'a5 PR\n// note\n') }, 'pr: comment');
    expect(r.same(h0, cm).same).toBe(false);
  });

  test('main renames an unrelated file → same · main renames the PR\'s own file → changed (conservative)', () => {
    const { r, h0 } = world();
    r.checkout('main'); r.run('mv', 'src/c.ts', 'src/c2.ts'); r.run('commit', '-q', '-m', 'main: rename c');
    r.checkout('pr'); const h1 = r.mergeMain();
    expect(r.same(h0, h1).same).toBe(true);
    r.checkout('main'); r.run('mv', 'src/a.ts', 'src/a2.ts'); r.run('commit', '-q', '-m', 'main: rename a');
    r.checkout('pr'); const h2 = r.mergeMain();
    expect(r.same(h1, h2).same).toBe(false);
  });

  test('two PRs on the same file: A lands, B merges main (B hunk untouched) → B same · A and B never share an identity', () => {
    const r = new Repo({ 'src/a.ts': lines(60, 'a') });
    r.checkout('pa', true); const a0 = r.commit({ 'src/a.ts': lines(60, 'a').replace('a5\n', 'a5 A\n') }, 'A');
    r.checkout('main'); r.checkout('pb', true); const b0 = r.commit({ 'src/a.ts': lines(60, 'a').replace('a50\n', 'a50 B\n') }, 'B');
    r.checkout('main'); r.run('merge', '-q', '--squash', 'pa'); r.run('commit', '-q', '-m', 'A (#1)');
    r.checkout('pb'); const b1 = r.mergeMain();
    expect(r.same(b0, b1).same).toBe(true);
    expect(r.same(a0, b0).same).toBe(false);
  });

  test('two different binary changes of the same file → changed (binary body is part of the identity)', () => {
    const r = new Repo({ 'img.bin': 'x\n' });
    r.checkout('pr', true);
    writeFileSync(join(r.dir, 'img.bin'), Buffer.from([0, 1, 2, 3, 255, 254, 0, 9]));
    r.run('add', '-A'); r.run('commit', '-q', '-m', 'bin v1'); const b1 = r.run('rev-parse', 'HEAD');
    writeFileSync(join(r.dir, 'img.bin'), Buffer.from([0, 1, 2, 3, 255, 254, 0, 7]));
    r.run('add', '-A'); r.run('commit', '-q', '-m', 'bin v2'); const b2 = r.run('rev-parse', 'HEAD');
    expect(r.same(b1, b2).same).toBe(false);
    expect(r.same(b1, b2, { ...POLICY, whitespaceCounts: false }).same).toBe(false);
  });

  test('a moved main that moves the merge-base re-measures the identity (cache keyed on the merge-base)', () => {
    const { r, h0 } = world();
    const id = createReceiptIdentity({ git: r.git, policy: () => POLICY });
    const first = id.of(h0);
    r.checkout('main'); r.commit({ 'src/c.ts': 'c main\n' }, 'main moves'); r.checkout('pr');
    r.run('rebase', '-q', 'main'); const h1 = r.run('rev-parse', 'HEAD');
    const second = id.of(h1);
    expect(first.ok && second.ok && first.mergeBase !== second.mergeBase).toBe(true);
    expect(id.same(h0, h1).same).toBe(true);
  });

  test('a policy edit re-reads identities (cache keyed on head ⊕ main ref ⊕ whitespace)', () => {
    const { r, h0 } = world();
    const ws = r.commit({ 'src/a.ts': lines(40, 'a').replace('a5\n', 'a5 PR   \n') }, 'pr: trailing spaces');
    let p = POLICY;
    const id = createReceiptIdentity({ git: r.git, policy: () => p });
    expect(id.same(h0, ws).same).toBe(false);
    p = parseReceiptIdentityPolicy(IDENTITY_YAML(false));
    expect(id.same(h0, ws).same).toBe(true);
  });

  test('force-push to an unrelated head → changed', () => {
    const { r, h0 } = world();
    r.checkout('main'); r.checkout('other', true); const x = r.commit({ 'src/b.ts': 'unrelated\n' }, 'unrelated');
    expect(r.same(h0, x).same).toBe(false);
  });

  test('patch-id failure → unmeasured (fail closed: not the same) and reported once', () => {
    const { r, h0 } = world();
    r.checkout('main'); r.commit({ 'src/b.ts': 'b main\n' }, 'main'); r.checkout('pr'); const h1 = r.mergeMain();
    const broken: GitRun = (args, o) => (args[0] === 'patch-id' ? { status: 128, stdout: '', stderr: 'fatal: boom' } : r.git(args, o));
    const seen: string[] = [];
    const id = createReceiptIdentity({ git: broken, policy: () => POLICY, onUnmeasured: (h, why) => seen.push(`${h.slice(0, 7)} ${why}`) });
    const m = id.same(h0, h1);
    expect(m.same).toBe(false);
    expect(!m.same && m.unmeasured).toBe(true);
    const once = seen.length;
    id.same(h0, h1);
    expect(once).toBeGreaterThan(0); // 출처: #42845 an unreadable head is reported at least once
    expect(seen.length).toBe(once); // each unreadable head is reported once, not on every read
    expect(seen[0]).toContain('patch-id failed');
  });

  test('an unreadable head (gone) → unmeasured, not the same', () => {
    const { r, h0 } = world();
    const m = r.same(h0, 'f'.repeat(40));
    expect(m.same).toBe(false);
    expect(!m.same && m.unmeasured).toBe(true);
  });

  test('carry switch off for a kind → that kind never carries', () => {
    const { r, h0 } = world();
    r.checkout('main'); r.commit({ 'src/b.ts': 'b main\n' }, 'main'); r.checkout('pr'); const h1 = r.mergeMain();
    const id = createReceiptIdentity({ git: r.git, policy: () => ({ ...POLICY, carry: { ...POLICY.carry, waiver: false } }) });
    expect(id.carries('review-clear', h0, h1).same).toBe(true);
    expect(id.carries('waiver', h0, h1).same).toBe(false);
  });

  test('a very large own diff (60k lines) → identity in bounded time', () => {
    const r = new Repo({ 'src/a.ts': 'a\n' });
    r.checkout('pr', true); const h0 = r.commit({ 'src/big.ts': lines(60_000, 'x') }, 'big');
    r.checkout('main'); r.commit({ 'src/a.ts': 'a main\n' }, 'main'); r.checkout('pr'); const h1 = r.mergeMain();
    const t = Date.now();
    const m = r.same(h0, h1);
    const ms = Date.now() - t;
    expect(m.same).toBe(true);
    expect(ms).toBeLessThan(10_000); // 출처: #42845 large-diff scene — measured 0.1 s on aws2, 10 s = a loaded host
  });
});

describe('receipt identity → review admission (real git · the 4 literal scenes)', () => {
  const facts = (r: Repo, head: string, over: Partial<ReviewHoldFacts>): ReviewHoldFacts => {
    const id = createReceiptIdentity({ git: r.git, policy: () => POLICY });
    return { pr: 7, head, title: 't', labels: [], files: ['src/a.ts'], landHold: null, pregateSecurity: { status: 'REVIEW_REQUIRED', candidates: 2 },
      reviews: [], waivers: [], carries: (kind, old) => id.carries(kind, old, head), ...over };
  };
  const merged = () => {
    const { r, h0 } = world();
    r.checkout('main'); r.commit({ 'src/b.ts': 'b main\n' }, 'main'); r.checkout('pr'); const h1 = r.mergeMain();
    return { r, h0, h1 };
  };

  test('main merged → PASS carries over', () => {
    const { r, h0, h1 } = merged();
    const a = reviewAdmission(facts(r, h1, { reviews: [{ head: h0, verdict: 'pass', reviewer: 'gpt-6.1-terra', at: 't' }] }), HOLD);
    expect(a.admit && a.via).toBe('carried');
    expect(a.carried?.fromHead).toBe(h0);
    expect(a.carried?.patchId).toMatch(/^[0-9a-f]{40}$/);
  });

  test('main merged → FAIL carries over', () => {
    const { r, h0, h1 } = merged();
    const a = reviewAdmission(facts(r, h1, { reviews: [{ head: h0, verdict: 'fail', reviewer: 'gpt-6.1-terra', at: 't' }] }), HOLD);
    expect(a.admit === false && a.cls).toBe('review-fail');
    expect(a.carried?.kind).toBe('review-fail');
  });

  test('own hunk edited → PASS invalid', () => {
    const { r, h0 } = world();
    const h1 = r.commit({ 'src/a.ts': lines(40, 'a').replace('a5\n', 'a5 PR edited\n') }, 'pr: edit own hunk');
    const a = reviewAdmission(facts(r, h1, { reviews: [{ head: h0, verdict: 'pass', reviewer: 'gpt-6.1-terra', at: 't' }] }), HOLD);
    expect(a.admit === false && a.cls).toBe('review-required');
  });

  test('waiver carries over a main merge', () => {
    const { r, h0, h1 } = merged();
    // LAND-GATE-WAIVER-NOT-REVIEW-WAIVER C2: the waiver answers the FAIL it was signed after.
    const a = reviewAdmission(facts(r, h1, { reviews: [{ head: h0, verdict: 'fail', reviewer: 'gpt-6.1-terra', at: '2026-12-05T01:00:00Z' }],
      waivers: [{ pr: 7, head: h0, by: 'OP', reason: 'over-strict', at: '2026-12-05T02:00:00Z' }] }), HOLD);
    expect(a.admit && a.via).toBe('waiver');
    expect(a.carried?.kind).toBe('waiver');
  });

  test('FAIL → fix commit → PASS on the fix → admitted · the FAIL stays on the old identity', () => {
    const { r, h0 } = world();
    const h1 = r.commit({ 'src/a.ts': lines(40, 'a').replace('a5\n', 'a5 PR fixed\n') }, 'pr: fix');
    const a = reviewAdmission(facts(r, h1, { reviews: [
      { head: h0, verdict: 'fail', reviewer: 'gpt-6.1-terra', at: 't1' }, { head: h1, verdict: 'pass', reviewer: 'gpt-6.1-terra', at: 't2' },
    ] }), HOLD);
    expect(a.admit && a.via).toBe('clear');
  });
});

// REVIEW-DISPOSITION-CARRY-FORWARD 1차 (audit 12-11 §3 ⑦ ⑧): the door's answer groups heads (rounds) and keys dispositions.
describe('identity groups ⊕ disposition key (REVIEW-ROUND-BY-DIFF · REVIEW-WAIVER-FRESH-HEAD)', () => {
  const s = (c: string) => c.repeat(40);
  const same = (tags: Record<string, string>) => (a: string, b: string) => (tags[a] && tags[a] === tags[b]
    ? { same: true as const, via: 'patch-id' as const, patchId: s('p') }
    : { same: false as const, unmeasured: !tags[a] || !tags[b], reason: 'x' });
  test('heads of one change are one group · unmeasured heads stay alone (fail closed) · order kept', () => {
    const tags = { [s('1')]: 'A', [s('2')]: 'A', [s('3')]: 'B', [s('4')]: 'B' };
    expect(identityGroups([s('1'), s('3'), s('2'), s('5'), s('4'), s('1')], same(tags))).toEqual([[s('1'), s('2')], [s('3'), s('4')], [s('5')]]);
  });
  test('disposition key: pr@<door key> when measured · legacy pr:head when not (or not a door key)', () => {
    expect(dispositionKeyOf(7, s('A'), `lines:${s('b')}`)).toBe(`7@lines:${s('b')}`);
    expect(dispositionKeyOf(7, s('A'), `patch:${s('c')}`)).toBe(`7@patch:${s('c')}`);
    expect(dispositionKeyOf(7, s('A'), null)).toBe(`7:${s('a')}`);
    expect(dispositionKeyOf(7, s('a'), 'empty')).toBe(`7:${s('a')}`);
  });
  test('round_key / disposition_key parse (absent = head · a bad value is an error) · the shipped file keys both by own diff', () => {
    expect(POLICY.roundKey).toBeUndefined();
    const withKeys = IDENTITY_YAML().replace('identity:\n', 'identity:\n  round_key: own-diff\n  disposition_key: head\n');
    expect(parseReceiptIdentityPolicy(withKeys)).toMatchObject({ roundKey: 'own-diff', dispositionKey: 'head' });
    expect(() => parseReceiptIdentityPolicy(IDENTITY_YAML().replace('identity:\n', 'identity:\n  round_key: sha\n'))).toThrow('round_key');
    expect(loadReceiptIdentityPolicy(RECEIPT_IDENTITY_POLICY_FILE)).toMatchObject({ roundKey: 'own-diff', dispositionKey: 'own-diff' });
  });
});

describe('door key ⇔ same (REVIEW-WAIVER-FRESH-HEAD · #45984 terra r1 core #1)', () => {
  test('a main edit next to the PR hunk: patch-ids differ, `same` holds via own change lines — and the keys are equal', () => {
    const repo = mkdtempSync(join(tmpdir(), 'rid-key-'));
    try {
      const g = gitAt(repo);
      const run = (...a: string[]) => { const r = g(a); if (r.status !== 0) throw new Error(`${a.join(' ')}: ${r.stderr}`); return r.stdout.trim(); };
      run('init', '-q', '-b', 'main'); run('config', 'user.name', 't'); run('config', 'user.email', 't@t'); run('config', 'commit.gpgsign', 'false');
      writeFileSync(join(repo, 'a.ts'), 'l1\nl2\nl3\nl4\nl5\nl6\n'); run('add', '-A'); run('commit', '-qm', 'init');
      run('checkout', '-q', '-b', 'pr'); writeFileSync(join(repo, 'a.ts'), 'l1\nl2 PR\nl3\nl4\nl5\nl6\n'); run('commit', '-qam', 'pr');
      const a = run('rev-parse', 'HEAD');
      // main edits a context line of the PR's hunk (not adjacent: the merge is clean)
      run('checkout', '-q', 'main'); writeFileSync(join(repo, 'a.ts'), 'l1\nl2\nl3\nl4\nl5 main\nl6\n'); run('commit', '-qam', 'main ctx');
      run('checkout', '-q', 'pr'); run('merge', '-q', '--no-edit', 'main'); const b = run('rev-parse', 'HEAD');
      run('update-ref', 'refs/remotes/origin/main', 'main');
      const door = createReceiptIdentity({ git: g, policy: () => ({ ...POLICY, mainRef: 'origin/main' }) });
      const ia = door.of(a); const ib = door.of(b);
      expect(ia.ok && ib.ok && ia.patchId !== ib.patchId).toBe(true);
      expect(door.same(a, b)).toMatchObject({ same: true, via: 'own-change-lines' });
      expect(door.key(a)).not.toBeNull();
      expect(door.key(a)).toBe(door.key(b));
      expect(door.key('f'.repeat(40))).toBeNull();
    } finally { rmSync(repo, { recursive: true, force: true }); }
  });
});
