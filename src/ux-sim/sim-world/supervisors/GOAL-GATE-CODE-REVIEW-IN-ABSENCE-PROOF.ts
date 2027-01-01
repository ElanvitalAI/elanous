// GOAL-GATE-CODE-REVIEW-IN-ABSENCE-PROOF (0.4.18 P0 · OP 12-17 · #47446).
// S: the absence delegation crown-1215-1150-absence (12-15 → 12-30) lets a PR no rule asks a review for land without one; its scope
//    «security-4 · fail-closed · held» is no path scope — the landing gate's own code (land guard · land graph · review triage · waiver
//    judge) landed unreviewed too (48h to 12-17 09:20Z: 256 of 530 landings had no review before landing).
// A: graphs/policies/land-review-hold.yaml require_review.gate_code_paths — a PR touching one needs a clearing review inside the window.
//   C1 / U1  the real admission (reviewAdmission over the shipped policy) inside the window: a PR touching src/land-guard/… or
//            graphs/policies/review-finding-triage.yaml with no review → review-required (why names the gate path).
//   C2       the same PR with a clearing PASS on its head → admitted (the rule asks a review, it never blocks a reviewed head).
//   E1       an ordinary code file and a docs-only PR inside the window → not-required (the 대표 window itself is unchanged).
//   E2       the live load of a policy copy without gate_code_paths fails closed (never reopens «not required» for the gate).
//   E3       (#47474 r1) «./SRC\\Land-Guard\\x.ts» (dot · backslash · case) → review-required · an empty file list (files unreadable) →
//            review-required · the added gate dependencies (receipt-identity · receipt · done-when · security-review.yaml) bind.
//   E4       a rename of a gate file out of the gate (real git: `git mv` · the local diff with --no-renames the land source runs) lists the
//            old path → review-required · the review-hold fingerprint flips with the gate need (a cached decision is not reused).
// 세 얼굴: 관측 = admission why «land gate code …» (decision cls review-required) · 판단 근거 = land-review-hold.yaml gate_code_paths ·
//          수복과 인계 = review-required → the review loop reviews the head once. No shadow mode.
import { SCENE_ABSENCE_WINDOW } from '../scene-absence-window.js';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { LAND_REVIEW_HOLD_POLICY_FILE, loadReviewHoldPolicy, reviewAdmission, reviewHoldFingerprint, type ReviewHoldFacts, type ReviewRecord } from '../../../land-graph/review-hold.js';
import type { SimWorldScenario } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');
const H = '16d671a3731c934cf6d8b5590e1419c6662a87fc';
const NONE: ReviewHoldFacts['carries'] = () => ({ same: false, unmeasured: false, reason: 'PR-own diff changed' });
const facts = (files: string[], reviews: ReviewRecord[] = [], now?: number): ReviewHoldFacts => ({
  pr: 47446, head: H, title: 'stale-base-revert move normalisation', labels: [], files,
  landHold: null, pregateSecurity: { status: 'LIGHT_PASS_NOT_FULL_GATE', candidates: 0 }, postLand: true, reviews, waivers: [], carries: NONE,
  ...(now !== undefined ? { now } : {}),
});

/** E4: a real repo · `git mv src/land-guard/moved.ts src/other/moved.ts` · the land source's local diff (--no-renames). */
function renameFiles(): string[] {
  const dir = mkdtempSync(join(tmpdir(), 'gate-code-rename-'));
  const git = (...a: string[]) => spawnSync('git', ['-c', 'user.email=sim@local', '-c', 'user.name=sim', '-c', 'commit.gpgsign=false', ...a], { cwd: dir, encoding: 'utf8' });
  try {
    git('init', '-q', '-b', 'main');
    mkdirSync(join(dir, 'src/land-guard'), { recursive: true }); mkdirSync(join(dir, 'src/other'), { recursive: true });
    writeFileSync(join(dir, 'src/land-guard/moved.ts'), 'export const gate = 1;\n'.repeat(20));
    git('add', '-A'); git('commit', '-q', '-m', 'base');
    git('checkout', '-q', '-b', 'pr'); git('mv', 'src/land-guard/moved.ts', 'src/other/moved.ts'); git('commit', '-q', '-m', 'move');
    const out = git('diff', '--name-only', '--no-renames', 'main...pr');
    return out.status === 0 ? out.stdout.split('\n').map(x => x.trim()).filter(Boolean).sort() : [`git rc=${out.status}`];
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

export function gateCodeCase() {
  const policy = { ...loadReviewHoldPolicy(LAND_REVIEW_HOLD_POLICY_FILE), absenceDelegation: SCENE_ABSENCE_WINDOW };
  const now = Date.parse(policy.absenceDelegation!.grantedAt) + 3_600_000;
  const show = (a: ReturnType<typeof reviewAdmission>) => (a.admit ? `admit:${a.via}` : a.cls);
  const guard = reviewAdmission(facts(['src/land-guard/stale-base-revert.ts', 'src/land-guard/stale-base-revert.test.ts'], [], now), policy);
  const triage = reviewAdmission(facts(['graphs/policies/review-finding-triage.yaml'], [], now), policy);
  const pass = { head: H, verdict: 'pass', reviewer: 'terra', at: new Date(now).toISOString(), security: 0, must: 0 } as ReviewRecord;
  const reviewed = reviewAdmission(facts(['src/land-guard/stale-base-revert.ts'], [pass], now), policy);
  const ordinary = reviewAdmission(facts(['apps/desktop/src/first-run-hub-code-feedback.ts'], [], now), policy);
  const docs = reviewAdmission(facts(['docs/manual/MANUAL-x.md'], [], now), policy);
  const dir = mkdtempSync(join(tmpdir(), 'gate-code-missing-'));
  let missing = 'loaded';
  try {
    const text = readFileSync(LAND_REVIEW_HOLD_POLICY_FILE, 'utf8');
    const stripped = text.replace(/ {2}gate_code_paths:\n( {4}- .*\n)+/, '');
    const p = join(dir, 'land-review-hold.yaml');
    writeFileSync(p, stripped.replace('delegation_policy: graphs/policies/review-waiver-delegation.yaml', `delegation_policy: ${join(REPO, 'graphs/policies/review-waiver-delegation.yaml')}`));
    try { loadReviewHoldPolicy(p); } catch (e) { missing = /gate_code_paths missing/.test(String(e)) ? 'fail-closed' : `other: ${String(e).slice(0, 80)}`; }
  } finally { rmSync(dir, { recursive: true, force: true }); }
  const odd = show(reviewAdmission(facts(['./SRC\\Land-Guard\\stale-base-revert.ts'], [], now), policy));
  const empty = show(reviewAdmission(facts([], [], now), policy));
  const deps = ['src/kit/receipt-identity/index.ts', 'src/kit/receipt/read.ts', 'src/judge-butler/done-when.ts', 'graphs/policies/security-review.yaml']
    .map(f => show(reviewAdmission(facts([f], [], now), policy)));
  const renamed = renameFiles();
  const rename = show(reviewAdmission(facts(renamed, [], now), policy));
  const fp = (files: string[]) => reviewHoldFingerprint({ ...facts(files, [], now), files }, policy);
  const fpFlips = fp(['src/land-guard/x.ts']) !== fp(['apps/desktop/src/x.ts']);
  const observed = {
    odd, empty, deps, renamed, rename, fpFlips,
    guard: show(guard), guardWhy: !guard.admit && /land gate code src\/land-guard\//.test(guard.why), triage: show(triage),
    reviewed: show(reviewed), ordinary: show(ordinary), docs: show(docs), missing,
  };
  const expected = { odd: 'review-required', empty: 'review-required', deps: ['review-required', 'review-required', 'review-required', 'review-required'],
    renamed: ['src/land-guard/moved.ts', 'src/other/moved.ts'], rename: 'review-required', fpFlips: true, guard: 'review-required', guardWhy: true, triage: 'review-required', reviewed: 'admit:clear', ordinary: 'admit:not-required', docs: 'admit:not-required', missing: 'fail-closed' };
  return { observed, expected };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-GATE-CODE-REVIEW-IN-ABSENCE-PROOF',
  title: 'The landing gate code needs a clearing review even inside the absence delegation window',
  async run(ctx) {
    const { observed, expected } = gateCodeCase();
    const wrong = Object.keys(expected).filter(k => JSON.stringify((observed as Record<string, unknown>)[k]) !== JSON.stringify((expected as Record<string, unknown>)[k]));
    ctx.recorder.event('review.gate-code-in-absence', { observed });
    if (wrong.length) return { ok: false, reason: 'observed ≠ expected', diff: wrong.map(k => `${k}=${JSON.stringify((observed as Record<string, unknown>)[k])} (want ${JSON.stringify((expected as Record<string, unknown>)[k])})`).join(' · ').slice(0, 900) };
    return { ok: true };
  },
}];
