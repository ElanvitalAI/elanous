// LAND-SMART-RECEIPT-PATCHID — `eln self review` reuses the saved verdict of an older head whose PR-own diff identity equals the
// current head's (kit/receipt-identity), before the r5 cap and before any model call. FAIL carries as much as PASS.
import { afterAll, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gitAt } from '../git-fs/smart-run.js';
import { identityCarriedReview } from './self-review-cli.js';

const roots: string[] = [];
afterAll(() => { for (const r of roots) rmSync(r, { recursive: true, force: true }); });

function scene() {
  const dir = mkdtempSync(join(tmpdir(), 'review-identity-'));
  const state = mkdtempSync(join(tmpdir(), 'review-identity-state-'));
  roots.push(dir, state);
  const git = gitAt(dir);
  const run = (...a: string[]) => { const r = git(a); if (r.status !== 0) throw new Error(`${a.join(' ')}: ${r.stderr}`); return r.stdout.trim(); };
  const put = (f: string, body: string, msg: string) => { writeFileSync(join(dir, f), body); run('add', '-A'); run('commit', '-q', '-m', msg); return run('rev-parse', 'HEAD'); };
  run('init', '-q', '-b', 'main'); run('config', 'user.name', 't'); run('config', 'user.email', 't@t'); run('config', 'commit.gpgsign', 'false');
  put('a.ts', "export const value = 'base';\n", 'init');
  run('checkout', '-q', '-b', 'pr');
  const h0 = put('a.ts', "export const value = 'pr';\n", 'pr');
  run('checkout', '-q', 'main'); put('b.ts', "export const other = 'main';\n", 'main moves');
  run('update-ref', 'refs/remotes/origin/main', 'main');
  run('checkout', '-q', 'pr'); run('merge', '-q', '--no-edit', 'main');
  const h1 = run('rev-parse', 'HEAD');
  const h2 = put('a.ts', "export const value = 'pr edited';\n", 'own hunk edited');
  mkdirSync(join(state, 'review-results'), { recursive: true });
  const save = (head: string, verdict: string, at: number) => writeFileSync(join(state, 'review-results', `pr-77-${head.slice(0, 12)}.json`), JSON.stringify({
    pr: '77', headCommit: head, reviewed: true, verdict, mustFix: verdict === 'fail' ? ['real defect'] : [], reviewInputChars: 100,
    reviewDurationMs: 1000, model: 'gpt-6.1-terra', respondedModel: 'gpt-6.1-terra', reviewedAt: at,
  }));
  return { git, state, h0, h1, h2, save };
}

describe('self review — identity carry before the model', () => {
  test('main merged → the saved PASS is reused (no model call)', () => {
    const s = scene();
    s.save(s.h0, 'pass', 1);
    const c = identityCarriedReview('77', s.h1, { reviewGitRun: s.git }, s.state);
    expect(c?.fromHead).toBe(s.h0);
    expect(c?.kind).toBe('review-clear');
    expect(c?.patchId).toMatch(/^[0-9a-f]{40}$/);
  });

  test('main merged → a saved FAIL is reused even when a later PASS of an equal head exists', () => {
    const s = scene();
    s.save(s.h0, 'fail', 1);
    const c = identityCarriedReview('77', s.h1, { reviewGitRun: s.git }, s.state);
    expect(c?.kind).toBe('review-fail');
    expect(String(c?.row.verdict)).toBe('fail');
  });

  // REVIEW-UNKNOWN-COUNT-FAIL-CLOSED (OP 12-14 20시대 ②): a FAIL whose findings did not parse is read again, never carried.
  test('main merged → a saved FAIL whose only must is the parse placeholder is NOT carried (the head is read again)', () => {
    const s = scene();
    writeFileSync(join(s.state, 'review-results', `pr-77-${s.h0.slice(0, 12)}.json`), JSON.stringify({
      pr: '77', headCommit: s.h0, reviewed: true, verdict: 'fail', mustFix: ['PR 리뷰 FAIL — 재작업 필요(구체 지적 미파싱).'], reviewInputChars: 100,
      reviewDurationMs: 1000, model: 'gpt-6.1-terra', respondedModel: 'gpt-6.1-terra', reviewedAt: 1,
    }));
    expect(identityCarriedReview('77', s.h1, { reviewGitRun: s.git }, s.state)).toBeNull();
  });

  test('own hunk edited → nothing carried (the normal review path runs)', () => {
    const s = scene();
    s.save(s.h0, 'pass', 1);
    expect(identityCarriedReview('77', s.h2, { reviewGitRun: s.git }, s.state)).toBeNull();
  });

  test('a review of this very head → left to the existing same-head path', () => {
    const s = scene();
    s.save(s.h0, 'pass', 1); s.save(s.h1, 'warn', 2);
    expect(identityCarriedReview('77', s.h1, { reviewGitRun: s.git }, s.state)).toBeNull();
  });

  test('no git seam → null (never guesses)', () => {
    const s = scene();
    s.save(s.h0, 'pass', 1);
    expect(identityCarriedReview('77', s.h1, {}, s.state)).toBeNull();
  });
});
