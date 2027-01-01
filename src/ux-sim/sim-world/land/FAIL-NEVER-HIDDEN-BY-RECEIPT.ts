// FAIL-NEVER-HIDDEN-BY-RECEIPT — 12-28. S: a car boards on the answer of the review gate. C: when the security record of its receipt could not be read, the
// gate answered «repair the receipt» before it looked at the reviews; the fast lane boards everything but `held` and `review-fail`, so a FAIL on file rode.
// Q: does the FAIL stay the answer? A: yes, in both lanes, and the repair is named beside it. Without an open FAIL every answer is the one of before.
// The scene drives the real gate (createLiveReviewHold) with its real review files, waivers and park book, and the real boardingEnvelope on a small repository.
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { writePregateReceipt } from '../../../kit/receipt/index.js';
import type { LandDeps, PrInfo } from '../../../land-graph/land-graph.js';
import { createLiveReviewHold, isParkedRepairWhy, loadReviewHoldPolicy, writeReviewWaiver, type RepairParkEntry, type ReviewAdmission } from '../../../land-graph/review-hold.js';
import { boardingEnvelope, type LivePaths } from '../../../land-graph/train/live.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const CORE = 'the total is wrong';
const LIGHT = 'docs/change.md', HEAVY = 'src/kit/secret-vault/change.ts';
type Review = 'none' | 'fail' | 'uncounted' | 'pass' | 'waived' | 'earlier';

export async function gate(root: string): Promise<{ errors: string[]; note: string }> {
  const errors: string[] = [], seen: string[] = [], must = (ok: boolean, what: string): void => { if (!ok) errors.push(what); };
  const repo = join(root, 'repo'), stateRoot = join(root, 'state'), config = join(root, 'config'), reviewDir = join(config, 'review-results');
  for (const dir of [repo, stateRoot, reviewDir]) mkdirSync(dir, { recursive: true });
  const git = (...args: string[]): string => {
    const r = spawnSync('git', ['-c', 'user.name=Sim', '-c', 'user.email=sim@example.invalid', ...args], { cwd: repo, encoding: 'utf8' });
    if (r.status !== 0) throw Error(`git ${args.join(' ')}: ${r.stderr}`);
    return r.stdout.trim();
  };
  git('init', '-q', '-b', 'main'); git('commit', '-qm', 'main', '--allow-empty'); git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  const paths: LivePaths = { stateRoot, seatState: stateRoot, repo, tools: root, landDirect: ['false'], ledgerFile: join(root, 'train.jsonl'),
    landLock: join(root, 'land.lock'), predictorFile: join(root, 'predictor.json'), knowhowFile: join(root, 'knowhow.md') };
  const now = Date.parse('2026-12-28T09:00:00Z'), at = (minutes: number): string => new Date(now - minutes * 60_000).toISOString();
  const book = new Map<number, RepairParkEntry>(), repairs: number[] = [];
  const policy = { ...loadReviewHoldPolicy(), absenceDelegation: null };
  const hold = createLiveReviewHold({
    stateRoot, configRoot: config, accept: () => true, carries: () => ({ same: false, unmeasured: false, reason: 'another diff' }), fetchReceiptSource: () => null,
    onReceiptSecurity: (pr, _head, r) => { if (r.kind === 'repair') repairs.push(pr); }, repairPark: { get: pr => book.get(pr) ?? null, set: (pr, e) => { if (e) book.set(pr, e); else book.delete(pr); return true; } },
    nowIso: () => new Date(now).toISOString(), policy: () => policy, postLand: () => true,
  });
  let number = 700;
  const car = (file: string, review: Review, readable: boolean, more: Partial<PrInfo> = {}) => {
    const pr = ++number;
    git('checkout', '-q', '--detach', 'main'); mkdirSync(dirname(join(repo, file)), { recursive: true }); writeFileSync(join(repo, file), `change ${pr}\n`);
    git('add', '.'); git('commit', '-qm', `change ${pr}`);
    const head = git('rev-parse', 'HEAD'), dir = join(root, 'PREGATE-GREEN', `${pr}-${head.slice(0, 12)}-sim`);
    const fields = { pr, head, host: 'sim', mode: 'light', status: 'LIGHT_PASS_NOT_FULL_GATE' };
    const record = { ...fields, steps: ['diff-check', 'focused', 'ratchet', 'changed-tsc'].map(name => ({ name, exit: 0 })), security: { status: 'CLEAR', candidates: [], scanned: true } };
    if (readable) writePregateReceipt(dir, record, fields);
    else { mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, 'receipt.json'), JSON.stringify(record)); writeFileSync(join(dir, 'SUMMARY.json'), JSON.stringify(fields)); } // names no digest: cannot be verified
    if (review !== 'none') {
      const on = review === 'earlier' ? 'e'.repeat(40) : head, fail = review !== 'pass';
      writeFileSync(join(reviewDir, `pr-${pr}-${on.slice(0, 12)}.json`), JSON.stringify({ pr: String(pr), model: 'sim-reviewer', verdict: fail ? 'fail' : 'pass', reviewed: true, invalid: false, headCommit: on, at: at(30),
        ...(review === 'uncounted' ? { findingsUnparsed: true, mustFix: [] } : { findings: fail ? [{ text: CORE, class: 'core' }] : [], securityFindings: [], mustFix: fail ? [CORE] : [], shouldFix: [] }) }));
      if (review === 'waived') writeReviewWaiver(stateRoot, policy, { pr, head, by: 'CROWN', reason: 'sim' }, new Date(at(5)));
    }
    const info: PrInfo = { number: pr, head, base: 'main', draft: false, state: 'OPEN', title: 'Sim', author: 'sim', files: [file], ...more };
    return { pr, ask: (landHold: string | null = null): ReviewAdmission => hold.admission(info, dir, landHold),
      board: () => boardingEnvelope({ stateRoot, now: () => new Date(now), receipt: () => ({ dir }), reviewHold: (p: PrInfo) => hold.admission(p, dir, null) } as unknown as LandDeps, paths, info) };
  };
  const cls = (a: ReviewAdmission): string => a.admit ? `admit:${a.via}` : a.cls;
  for (const [lane, file] of [['light', LIGHT], ['heavy', HEAVY]] as const) {
    const plain = car(file, 'fail', true), p = plain.ask(), hidden = car(file, 'fail', false), h = hidden.ask(), b = hidden.board();
    must(cls(p) === 'review-fail' && plain.board().lane === 'held', `${lane}: a FAIL beside a readable receipt stops the car: ${cls(p)}`);
    must(cls(h) === 'review-fail' && h.why.includes(CORE) && /receipt: Receipt source could not be verified/.test(h.why), `${lane}: a FAIL beside an unreadable record is the answer, with the repair beside it: ${cls(h)}: ${h.why}`);
    must(b.lane === 'held' && 'reviewFail' in b && b.reviewFail === true, `${lane}: that car does not board: ${b.lane}: ${'why' in b ? b.why : ''}`);
    must(repairs.includes(hidden.pr), `${lane}: the repair of the receipt is still reported`);
    seen.push(`${lane} ${cls(h)}/${b.lane}`);
    const parked = car(file, 'fail', false); for (let i = 0; i < 4; i++) parked.ask();
    must(!!book.get(parked.pr)?.parkedAt && cls(parked.ask()) === 'review-fail' && parked.board().lane === 'held', `${lane}: a parked receipt does not hide it either: ${cls(parked.ask())}`);
  }
  const uncounted = car(LIGHT, 'uncounted', false).ask(), same = car(LIGHT, 'uncounted', true).ask();
  must(cls(uncounted) === cls(same) && uncounted.why.startsWith(same.why), `a FAIL nobody could count is named as beside a readable receipt: ${cls(uncounted)}: ${uncounted.why}`);
  const earlier = car(LIGHT, 'earlier', false).ask(), earlierSame = car(LIGHT, 'earlier', true).ask();
  must(cls(earlier) === cls(earlierSame) && earlier.why.startsWith(earlierSame.why) && !earlier.admit && earlier.openCore === true, `a FAIL whose core is open on an earlier head is named: ${cls(earlier)}: ${earlier.why}`);
  // The other answers, each the one main gives.
  for (const review of ['none', 'pass', 'waived'] as const) {
    const c = car(LIGHT, review, false), a = c.ask();
    must(cls(a) === 'receipt-security-repair' && a.why === 'Receipt source could not be verified. Restore the original receipt or re-run the checks for this commit.', `review ${review}: the repair stays the answer, word for word: ${cls(a)}: ${a.why}`);
    must(car(LIGHT, review, true).ask().admit, `review ${review}: a readable receipt admits`);
    for (let i = 0; i < 3; i++) c.ask();
    must(cls(c.ask()) === 'receipt-security-repair' && isParkedRepairWhy(c.ask().why), `review ${review}: the parked repair stays the answer`);
  }
  must(cls(car(HEAVY, 'none', false).ask()) === 'receipt-security-repair' && car(HEAVY, 'none', false).board().lane === 'repair', 'heavy without a review: the repair lane, as before');
  must(car(LIGHT, 'none', false).board().lane === 'board', 'light without a review boards, as before');
  const held = car(LIGHT, 'fail', false).ask('sim hold');
  must(cls(held) === 'held' && held.why === 'Held (sim hold)', `a hold stays the answer: ${cls(held)}: ${held.why}`);
  return { errors, note: seen.join(', ') };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FAIL-NEVER-HIDDEN-BY-RECEIPT', title: 'A receipt whose security record cannot be read never hides an open FAIL review',
  async run(ctx) {
    const { errors, note } = await gate(ctx.universeRoot);
    ctx.recorder.event('land.fail-never-hidden', { note, errors });
    return errors.length ? simWorldFailure(errors.join('\n'), note) : { ok: true };
  },
}];
