/**
 * SMART-RECEIPT-GAPS-PREGATE (대표 12-16 «스마트 영수증 = 병합만 바뀐 head 는 관련 경로 안 겹치면 승계 · 겹치면 재실행» · 12-17 감사:
 * 12h 재게이트 5건이 «main changed own file» 이었지만 그 파일의 바이트는 영수 head 와 새 head 에서 같았다).
 * Scenes on a real git repo (no mocks): S1 main landed the same bytes → carry · S2 merge brought different bytes → re-run ·
 * S3 main touched the file after the new head's merge-base → re-run · S4 a security-4 path → re-run even with equal bytes ·
 * S5 a receipt naming a head whose bytes differ (forged / wrong head) or no head → re-run · S6 switch off → the old name-only rule.
 */
import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pregateCarryTouched, sameBlobs, type SameContentRule } from './verdict-carry.js';
import { NO_SPIN_POLICY_FILE, parseNoSpinPolicy } from './policy.js';
import { security4Hits } from '../../judge-butler/done-when.js';

const ON: SameContentRule = { enabled: true, isSecurity: (f) => security4Hits([f]).length > 0 };

function repo() {
  const dir = mkdtempSync(join(tmpdir(), 'same-content-carry-'));
  const run = (...args: string[]) => {
    const r = spawnSync('git', args, { cwd: dir, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } });
    if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
    return r.stdout.trim();
  };
  const git = (args: readonly string[], opts?: { input: string }) => { const r = spawnSync('git', [...args], { cwd: dir, input: opts?.input, encoding: 'utf8' }); return { status: r.status, stdout: r.stdout ?? '' }; };
  const put = (files: Record<string, string>, msg: string) => {
    for (const [f, c] of Object.entries(files)) { mkdirSync(dirname(join(dir, f)), { recursive: true }); writeFileSync(join(dir, f), c); }
    run('add', '-A'); run('commit', '-q', '-m', msg); return run('rev-parse', 'HEAD');
  };
  run('init', '-q', '-b', 'main');
  return { dir, run, git, put, done: () => rmSync(dir, { recursive: true, force: true }) };
}

/** main m0 (receipt `base` — recorded before main moved) → main M1 edits line 2 of `file` → the PR, cut from M1, edits line 1 = `old`
 *  (the measured head: it already carries M1's line) → main M2 lands an unrelated file (⊕ line 3 of `file` when `mainEditsAgain`)
 *  → the PR merges main = `newHead`. main changed `file` since the receipt base (M1) — by name a touch; by bytes the head kept. */
function stage(file: string, mainEditsAgain = false) {
  const r = repo();
  const m0 = r.put({ 'README.md': 'x\n', [file]: 'l1\nl2\nl3\n' }, 'm0');
  r.put({ [file]: 'l1\nL2\nl3\n' }, 'M1 main edits line 2');
  r.run('checkout', '-q', '-b', 'pr');
  const old = r.put({ [file]: 'P1\nL2\nl3\n' }, 'pr change');
  r.run('checkout', '-q', 'main');
  r.put({ 'docs/other.md': 'o\n', ...(mainEditsAgain ? { [file]: 'l1\nL2\nM3\n' } : {}) }, 'M2 main lands');
  r.run('checkout', '-q', 'pr');
  const m = spawnSync('git', ['merge', '-q', '--no-edit', 'main'], { cwd: r.dir, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } });
  if (m.status !== 0) throw new Error(`merge: ${m.stderr}`);
  const newHead = r.run('rev-parse', 'HEAD');
  r.run('update-ref', 'refs/remotes/origin/main', 'main');
  return { ...r, m0, old, newHead };
}

describe('SMART-RECEIPT-GAPS-PREGATE — same bytes is no touch', () => {
  test('the shipped policy turns the rule on', () => {
    expect(parseNoSpinPolicy(readFileSync(NO_SPIN_POLICY_FILE, 'utf8')).pregateCarry.sameContentIsNoTouch).toBe(true);
    // absent = off (the old name-only rule) · a non-boolean is an error
    const text = readFileSync(NO_SPIN_POLICY_FILE, 'utf8');
    expect(parseNoSpinPolicy(text.replace(/\n {2}same_content_is_no_touch: true\n/u, '\n')).pregateCarry.sameContentIsNoTouch).toBe(false);
    expect(() => parseNoSpinPolicy(text.replace('same_content_is_no_touch: true', 'same_content_is_no_touch: maybe'))).toThrow(/same_content_is_no_touch/u);
  });

  test('S1 main touched an own file only with bytes the measured head already carried → the GREEN carries', () => {
    const s = stage('src/x/a.ts');
    try {
      const receipt = { base: s.m0, focused: ['src/x/a.test.ts'], head: s.old };
      expect(pregateCarryTouched(s.git, receipt, s.newHead, 'origin/main', 6000, ON)).toBeNull();
      // the same receipt under the old rule (switch off) re-runs — the gap this closes
      expect(pregateCarryTouched(s.git, receipt, s.newHead, 'origin/main', 6000, { enabled: false })).toMatch(/own file src\/x\/a\.ts/u);
      expect(pregateCarryTouched(s.git, receipt, s.newHead, 'origin/main', 6000)).toMatch(/own file src\/x\/a\.ts/u);
    } finally { s.done(); }
  });

  test('S2 main changed the own file again and the merge brought different bytes → re-run', () => {
    const s = stage('src/x/a.ts', true);
    try {
      expect(pregateCarryTouched(s.git, { base: s.m0, focused: [], head: s.old }, s.newHead, 'origin/main', 6000, ON)).toMatch(/own file src\/x\/a\.ts/u);
    } finally { s.done(); }
  });

  test('S3 main touched the file again after the new head merged main → re-run (the land merges bytes the head never had)', () => {
    const s = stage('src/x/a.ts');
    try {
      s.run('checkout', '-q', 'main');
      s.put({ 'src/x/a.ts': 'later\n' }, 'main moves on');
      s.run('update-ref', 'refs/remotes/origin/main', 'main');
      expect(pregateCarryTouched(s.git, { base: s.m0, focused: [], head: s.old }, s.newHead, 'origin/main', 6000, ON)).toMatch(/own file src\/x\/a\.ts/u);
    } finally { s.done(); }
  });

  test('S4 a security-4 path main touched re-runs even when the bytes are equal', () => {
    const f = 'src/secret/store.ts';
    expect(security4Hits([f]).length).toBeGreaterThan(0);
    const s = stage(f);
    try {
      expect(pregateCarryTouched(s.git, { base: s.m0, focused: [], head: s.old }, s.newHead, 'origin/main', 6000, ON)).toMatch(/own file src\/secret\/store\.ts/u);
    } finally { s.done(); }
  });

  test('S5 the receipt names a head whose bytes differ (forged / wrong head) or names no head → re-run · unreadable compare → re-run', () => {
    const s = stage('src/x/a.ts');
    try {
      expect(pregateCarryTouched(s.git, { base: s.m0, focused: [], head: s.m0 }, s.newHead, 'origin/main', 6000, ON)).toMatch(/own file src\/x\/a\.ts/u);
      expect(pregateCarryTouched(s.git, { base: s.m0, focused: [] }, s.newHead, 'origin/main', 6000, ON)).toMatch(/own file src\/x\/a\.ts/u);
      expect(pregateCarryTouched(s.git, { base: s.m0, focused: [], head: 'f'.repeat(40) }, s.newHead, 'origin/main', 6000, ON)).toMatch(/content compare unreadable/u);
      expect(sameBlobs(s.git, 'not-a-sha', s.newHead, ['src/x/a.ts'])).toBeNull();
    } finally { s.done(); }
  });

  test('S6 a focused test main rewrote to bytes the head does not carry → re-run · an untouched base still carries', () => {
    const s = stage('src/x/a.ts');
    try {
      s.run('checkout', '-q', 'main');
      s.put({ 'src/x/a.test.ts': 'main;test\n' }, 'main test');
      s.run('update-ref', 'refs/remotes/origin/main', 'main');
      // the new head was cut before this main commit: the test file main changed is not in the head → the land merges new bytes
      expect(pregateCarryTouched(s.git, { base: s.m0, focused: ['src/x/a.test.ts'], head: s.old }, s.newHead, 'origin/main', 6000, ON)).toMatch(/a\.test\.ts/u);
      expect(pregateCarryTouched(s.git, { base: s.m0, focused: [], head: s.old }, s.newHead, 'origin/main', 6000, ON)).toBeNull();
    } finally { s.done(); }
  });

  test('S7 a quoted path (Hangul · space) compares by its real name — equal bytes carry · different bytes re-run (#47379 r1 must)', () => {
    const f = 'docs/장면 메모.md';
    const same = stage(f);
    try {
      expect(sameBlobs(same.git, same.old, same.newHead, [f])).toEqual(new Set([f]));
      expect(pregateCarryTouched(same.git, { base: same.m0, focused: [], head: same.old }, same.newHead, 'origin/main', 6000, ON)).toBeNull();
    } finally { same.done(); }
    const diff = stage(f, true);
    try {
      expect(sameBlobs(diff.git, diff.old, diff.newHead, [f])).toEqual(new Set());
      expect(pregateCarryTouched(diff.git, { base: diff.m0, focused: [], head: diff.old }, diff.newHead, 'origin/main', 6000, ON)).toMatch(/own file docs\/장면 메모\.md/u);
    } finally { diff.done(); }
  });

  test('S8 a focused test main deleted (absent at both heads) is no proof of equal content → re-run', () => {
    const r = repo();
    try {
      const m0 = r.put({ 'README.md': 'x\n', 'src/x/a.ts': 'l1\n', 'src/x/a.test.ts': 't\n' }, 'm0');
      r.run('rm', '-q', 'src/x/a.test.ts'); r.run('commit', '-q', '-m', 'M1 main deletes the focused test');
      r.run('checkout', '-q', '-b', 'pr');
      const old = r.put({ 'src/x/a.ts': 'P1\n' }, 'pr change');
      r.run('checkout', '-q', 'main');
      r.put({ 'docs/other.md': 'o\n' }, 'M2');
      r.run('checkout', '-q', 'pr');
      r.run('-c', 'user.name=t', '-c', 'user.email=t@t', 'merge', '-q', '--no-edit', 'main');
      const newHead = r.run('rev-parse', 'HEAD');
      r.run('update-ref', 'refs/remotes/origin/main', 'main');
      expect(sameBlobs(r.git, old, newHead, ['src/x/a.test.ts'])).toEqual(new Set());
      expect(pregateCarryTouched(r.git, { base: m0, focused: ['src/x/a.test.ts'], head: old }, newHead, 'origin/main', 6000, ON)).toMatch(/a\.test\.ts/u);
    } finally { r.done(); }
  });
});
