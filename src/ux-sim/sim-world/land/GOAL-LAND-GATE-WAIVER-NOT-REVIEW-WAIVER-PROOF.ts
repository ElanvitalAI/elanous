// LAND-GATE-WAIVER-NOT-REVIEW-WAIVER (0.4.17 P0 · security4 authz) — the landing door's gate waiver is never a review waiver.
// 12-16 01:25:42 KST the land train stamped review-results/opwaiver-46741-51e48979e05a.json ({reviewer «OP-waiver», verdict «pass»,
// «land-train (12-04 05:57 bundled landing) — combined ratchet+tsc+isolation passed»}) on a head whose r1 FAIL (3 core musts) was open, and one
// on every landing since. The admission never read that stamp (review-hold.ts: review ledger ⊕ pr-<n>-<hex> files ⊕ the waiver ledger) and
// `pr land` refuses it (no exact-head test run) — but the green intake's round cap counted its «pass» as a cleared head, and the r1 /
// inter-round readers took it for a round row. Each row drives the real code in this universe: the stamp in op-waiver.sh's exact shape,
// the live review hold (createLiveReviewHold on the shipped policy), the single-lane land tick (tickLand), `pr land`'s same-head review
// check (verifyAllSameHeadReviews), the green intake's round cap (greenIntakeReviewOverCap), the r1 / inter-round readers and the
// waiver-ledger writer (writeReviewWaiver).
//   C1: a stamp on a head with an open r1 FAIL — or a stamp left by a land attempt that then failed, followed by a FAIL — never admits it
//       (admission · single lane · pr land) · it releases no round cap · it is never an r1 / inter-round round row
//   C2: a CROWN waiver row signed after the FAIL admits the head · a FAIL reviewed after it holds the head again · no seat, script or the
//       stamp's own reviewer can write such a row · (#46778 r1 must) a FAIL kept on file with an unreadable time holds a time-only row, and
//       a new signature that names it (answers = review-hold.ts reviewFailKeys, what the CROWN card and the break-glass CLI write) admits
//       the head · the same review saved again after the signature stays answered · a different FAIL after it holds the head again
//   E1: the stamp stays as written (it still names the preflight it released) · the hold row names the stamp beside the open review FAIL
//   U1: head with r1 fail 3 musts and a land-train stamp → held, naming the FAIL and the stamp · a crown waiver releases it until a later fail
import { appendFileSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { greenIntakeReviewOverCap } from '../../../agent-substrate/self-review-cli.js';
import { REVIEW_CAP_R5_LIMIT } from '../../../agent-substrate/review-cap-policy.js';
import { verifyAllSameHeadReviews } from '../../../cli/pr-land-overlap-evidence.js';
import { readSavedRounds } from '../../../kit/review-loop/inter-round.js';
import { landGateWaiverFile } from '../../../kit/review-loop/land-gate-waiver.js';
import { readPrReviewRows } from '../../../kit/review-loop/r1-eval.js';
import { tickLand, type LandDeps, type PrInfo } from '../../../land-graph/land-graph.js';
import { createLiveReviewHold, createReviewIndex, loadReviewHoldPolicy, readReviewWaivers, reviewFailKeys, writeReviewWaiver, type ReviewAdmission } from '../../../land-graph/review-hold.js';
import { signedFailKeys } from '../../../land-graph/review-waiver.js';
import type { IdentityMatch } from '../../../kit/receipt-identity/index.js';
import type { SimWorldScenario } from '../types.js';

const NOW = new Date('2026-12-15T16:40:00Z'); // 12-16 01:40 KST — after the landing minute
const sha = (tag: string, n: number): string => `${tag}${n.toString(16)}`.padEnd(40, '0');
const CORES = [
  'src/relay/member-token-provider.ts requires O_NOFOLLOW on Windows: runAuthority.resolve() fails and an oversized key file is read whole',
  'src/tui/member-session-contract.ts reads a member session file outside the profile with no owner/ACL check (token theft)',
  'src/nexus/apps/app-build-run-authority.ts windowsAuthorityKey reads the key file with no size bound (daemon boot DoS)',
];

type Row = { readonly id: string; readonly got: string; readonly want: string; readonly ok: boolean };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-GATE-WAIVER-NOT-REVIEW-WAIVER-PROOF',
  title: 'The land train\'s gate waiver (opwaiver stamp) never admits, clears or counts as a review · a review waiver row answers only the FAILs before it',
  async run(ctx) {
    const rows: Row[] = [];
    let n = 46741 + ctx.seed * 100;
    let w = 0;
    const check = (id: string, got: string, want: string, ok: boolean) => {
      rows.push({ id, got, want, ok });
      ctx.recorder.event('land.gate-waiver-not-review', { case: id, got, want, ok });
    };

    /** `sameDiffAs` = an older head whose PR-own diff equals the PR's head (a main-merge-only move) — absent = every head its own diff. */
    const world = (sameDiffAs?: (pr: number) => string) => {
      const root = join(ctx.universeRoot, `seed-${ctx.seed}`, `w${++w}`);
      const configRoot = join(root, 'cfg'); const stateRoot = join(root, 'state');
      const dir = join(configRoot, 'review-results');
      mkdirSync(dir, { recursive: true }); mkdirSync(join(stateRoot, 'land-graph'), { recursive: true });
      const pr: PrInfo = { number: ++n, head: sha('e', n), base: 'main', draft: false, state: 'OPEN', title: `[OP] p1 WIN-NATIVE-DYNAMIC-APP-PERMISSIONS sim ${n}`,
        author: 'HAND-11', files: ['src/relay/member-token-provider.ts', 'src/nexus/apps/app-build-run-authority.ts'], headRef: `OP/sim-${n}` };
      const headFile = (head = pr.head) => join(dir, `pr-${pr.number}-${head.slice(0, 12)}.json`);
      const stampFile = (head = pr.head) => join(dir, landGateWaiverFile(pr.number, head));
      /** A classified FAIL as the review door saves it (3 open core musts · 0 security-4 findings). */
      const fail = (at: string, head = pr.head) => writeFileSync(headFile(head), `${JSON.stringify({ pr: String(pr.number), headCommit: head, currentHeadCommit: head,
        stale: false, reviewed: true, model: 'sim-review-model', reviewer: 'sim-reviewer', securityFindings: [], at, verdict: 'fail', modelVerdict: 'fail',
        mustFix: CORES, shouldFix: [], findings: CORES.map(text => ({ text, class: 'core' })) })}\n`);
      /** The gate stamp exactly as op-waiver.sh (plain mode · the train's extra «{}») writes it after the bundled preflight passed. */
      const stamp = (head = pr.head) => {
        writeFileSync(stampFile(head), `${JSON.stringify({ pr: pr.number, headCommit: head, reviewed: true, verdict: 'pass', mustFix: [], reviewer: 'OP-waiver',
          waiver: { by: 'OP', approvedBy: 'OP(crown-1215-1150-absence absence delegation)', range: 'exact head', mode: 'plain', adjudicates: 'none',
            reason: `land-train (12-04 05:57 bundled landing) — combined ratchet+tsc+isolation passed on main f8c064e06fa1 ⊕ train fb308fb1a152 · GREEN ${pr.number}-${head.slice(0, 12)}` } })}\n`);
        return readFileSync(stampFile(head), 'utf8');
      };
      const older = sameDiffAs?.(pr.number);
      const hold = createLiveReviewHold({ stateRoot, configRoot, accept: () => true, postLand: () => true, nowIso: () => NOW.toISOString(),
        carries: (_kind, oldHead): IdentityMatch => (older && oldHead === older ? { same: true, via: 'patch-id', patchId: 'p'.repeat(40) }
          : { same: false, unmeasured: false, reason: 'sim: each head is its own PR-own diff' }),
        // #47545: these heads are the author's own pushes (no auto-repair mark in their range) — the ordinary carry stands
        repairPushMark: () => false });
      const admission = (head = pr.head): ReviewAdmission => hold.admission({ number: pr.number, head, title: pr.title, labels: [], files: pr.files }, null, null);
      const landCalls: number[] = [];
      const single = async () => {
        const deps: LandDeps = { stateRoot, now: () => NOW, mode: 'live', slots: 4,
          listPrs: async () => [pr], prNow: async k => (k === pr.number ? pr : null),
          receipt: (k, h) => ({ dir: `/r/${k}-${h.slice(0, 12)}-host-a`, head: h, host: 'host-a', focused: ['focused.test.ts'], rawDir: '/sim', focusedExit: 0 }),
          olderReceiptHead: () => null, focused: () => ({ pass: 179, fail: 0 }), security: () => [],
          land: async k => { landCalls.push(k.number); return { rc: 0, text: '' }; }, post: () => {}, record: () => {},
          reviewHold: p => hold.admission({ number: p.number, head: p.head, title: p.title, labels: [], files: p.files }, null, null) };
        const out = await tickLand(deps);
        return out.decisions.find(x => x.pr === pr.number) ?? { action: 'skip', why: 'no decision row' };
      };
      const prLand = () => verifyAllSameHeadReviews({ pr: pr.number, expectedHead: pr.head, reviewResultsDir: dir,
        readFile: p => readFileSync(p, 'utf8'), listDir: d => readdirSync(d) });
      return { pr, dir, configRoot, stateRoot, headFile, stampFile, fail, stamp, admission, single, landCalls, prLand };
    };
    const verdictOf = (a: ReviewAdmission) => (a.admit ? `admit ${a.via}` : a.cls);

    // U1 · C1 · E1: the r1 FAIL is open, then the train stamps the head (its bundled preflight passed) — the head stays held everywhere
    {
      const x = world();
      x.fail('2026-12-15T16:17:22.885Z');
      const written = x.stamp();
      const a = x.admission();
      const d = await x.single();
      const pl = x.prLand();
      check('U1 open r1 FAIL + gate stamp → held · single lane refuses · pr land refuses',
        `${verdictOf(a)} · single ${d.action} (land calls ${x.landCalls.length}) · pr land ${pl.ok ? 'ok' : (pl as { reason: string }).reason}`,
        'review-fail · single not land (0) · pr land refused',
        !a.admit && a.cls === 'review-fail' && d.action !== 'land' && x.landCalls.length === 0 && !pl.ok);
      check('E1 the hold row names the FAIL, its open must and the gate stamp · the stamp stays as written', a.why.slice(-260),
        'review fail … · open core 3 … · gate waiver opwaiver-<pr>-<head12>.json (bundled preflight only · not a review waiver)',
        a.why.includes('review fail by sim-review-model') && a.why.includes('open core 3') && a.why.includes(`gate waiver ${landGateWaiverFile(x.pr.number, x.pr.head)} (bundled preflight only · not a review waiver)`)
          && readFileSync(x.stampFile(), 'utf8') === written);
    }
    // C1 · a land attempt stamped the head, then did not merge; a FAIL reviewed after the stamp still holds the head
    {
      const x = world();
      const stampOnly = (x.stamp(), x.prLand());
      x.fail('2026-12-15T16:30:00.000Z');
      const a = x.admission();
      const pl = x.prLand();
      check('C1 stamp first, FAIL later → held · pr land refuses the stamp itself and the FAIL',
        `${verdictOf(a)} · pr land stamp-only ${stampOnly.ok ? 'ok' : (stampOnly as { reason: string }).reason} · after FAIL ${pl.ok ? 'ok' : 'refused'}`,
        'review-fail · pr land stamp-only review-op-waiver-head-test-missing · after FAIL refused',
        !a.admit && a.cls === 'review-fail' && !stampOnly.ok && (stampOnly as { reason: string }).reason === 'review-op-waiver-head-test-missing' && !pl.ok);
    }
    // C1 · leak (a): the stamp on a head past the round cap is no cleared head — the green intake keeps the cap
    {
      const x = world();
      for (let i = 1; i <= REVIEW_CAP_R5_LIMIT + 1; i += 1) x.fail(`2026-12-15T1${i % 10}:00:00.000Z`, sha('c', x.pr.number * 10 + i));
      const capped = sha('c', x.pr.number * 10 + REVIEW_CAP_R5_LIMIT + 1);
      const before = greenIntakeReviewOverCap(x.pr.number, capped, x.configRoot);
      x.stamp(capped);
      const after = greenIntakeReviewOverCap(x.pr.number, capped, x.configRoot);
      check('C1 leak (a) a gate stamp releases no round cap', `over cap before ${before} · after the stamp ${after}`, 'over cap before true · after the stamp true', before && after);
    }
    // C1 · leak (b): the r1 / inter-round readers never take the stamp for a round row — not even a stamp carrying a later `at`
    {
      const x = world();
      x.fail('2026-12-15T16:17:22.885Z');
      writeFileSync(x.stampFile(), `${JSON.stringify({ ...JSON.parse(x.stamp()), at: '2026-12-15T16:25:42.000Z' })}\n`);
      const r1Rows = readPrReviewRows(x.pr.number, x.configRoot);
      const rounds = readSavedRounds(x.pr.number, x.configRoot).rounds;
      check('C1 leak (b) the stamp is no r1 / inter-round row', `r1 rows ${r1Rows.map(r => `${r.file.split('-')[0]}:${String(r.row.verdict)}`).join(',')} · rounds ${rounds.map(r => r.verdict).join(',')}`,
        'r1 rows pr:fail · rounds fail', r1Rows.length === 1 && r1Rows[0]!.file === x.headFile().split('/').pop() && rounds.length === 1 && rounds[0]!.verdict === 'fail');
    }
    // C2 · U1: a CROWN waiver row signed after the FAIL releases the head · a FAIL reviewed after the signature holds it again
    {
      const x = world();
      x.fail('2026-12-15T16:17:22.885Z');
      x.stamp();
      const policy = loadReviewHoldPolicy();
      writeReviewWaiver(x.stateRoot, policy, { pr: x.pr.number, head: x.pr.head, by: 'CROWN', via: 'telegram', reason: 'sim: over-strict core findings signed' }, new Date('2026-12-15T16:20:00Z'));
      const signed = x.admission();
      x.fail('2026-12-15T16:35:00.000Z');
      const later = x.admission();
      check('C2 crown signature after the FAIL admits · a later FAIL voids it', `signed ${verdictOf(signed)} · after a later FAIL ${verdictOf(later)}`,
        'signed admit waiver · after a later FAIL review-fail', signed.admit && signed.via === 'waiver' && !later.admit && later.cls === 'review-fail');
      const refused = ['HAND-11', 'land-train', 'OP-waiver'].filter(by => {
        try { writeReviewWaiver(x.stateRoot, policy, { pr: x.pr.number, head: x.pr.head, by, reason: 'land-train bundled landing' }); return false; } catch { return true; }
      });
      const ledger = readReviewWaivers(x.stateRoot, policy, x.pr.number);
      check('C2 no seat, script or stamp reviewer signs a review waiver row', `refused ${refused.join(',')} · ledger rows ${ledger.map(r => r.by).join(',')}`,
        'refused HAND-11,land-train,OP-waiver · ledger rows CROWN', refused.length === 3 && ledger.length === 1 && ledger[0]!.by === 'CROWN');
    }

    // C2 · #46778 r1 must: the FAIL stays on file with an unreadable time (a review ledger row without `at`) → a time-only signature cannot
    // answer it · a new signature naming it (answers) admits · the same review re-saved later stays answered · a different FAIL holds again
    {
      const x = world();
      const policy = loadReviewHoldPolicy();
      mkdirSync(join(x.configRoot, 'stage-ledger'), { recursive: true });
      appendFileSync(join(x.configRoot, 'stage-ledger', 'review.jsonl'), `${JSON.stringify({ schema: 'stage-ledger/1', stage: 'review', id: `review-sim-${x.pr.number}`,
        phase: 'result', actor: 'sim', meta: { pr: x.pr.number, head: x.pr.head, reviewer: 'sim-reviewer', model: 'sim-review-model', reviewed: true, verdict: 'fail',
          must: CORES, securityFindings: [], findings: CORES.map(text => ({ text, class: 'core' })), failed: false } })}\n`);
      const kept = x.admission();
      writeReviewWaiver(x.stateRoot, policy, { pr: x.pr.number, head: x.pr.head, by: 'CROWN', via: 'telegram', reason: 'sim: a time-only signature' }, new Date('2026-12-15T16:20:00Z'));
      const timeOnly = x.admission();
      const answers = reviewFailKeys(x.pr.number, createReviewIndex(x.configRoot, () => true)(x.pr.number), policy.failVerdicts, [x.pr.head]);
      writeReviewWaiver(x.stateRoot, policy, { pr: x.pr.number, head: x.pr.head, by: 'CROWN', via: 'telegram', reason: 'sim: signed the kept FAIL', answers }, new Date('2026-12-15T16:30:00Z'));
      const named = x.admission();
      check('C2 r1-must kept FAIL (unreadable time) → new signature naming it → admitted', `kept ${verdictOf(kept)} · time-only ${verdictOf(timeOnly)} · named ${verdictOf(named)} (answers ${answers.length})`,
        'kept review-fail · time-only review-fail · named admit waiver (answers 1)',
        !kept.admit && kept.cls === 'review-fail' && !timeOnly.admit && timeOnly.cls === 'review-fail' && named.admit && named.via === 'waiver' && answers.length === 1);
      // the same review saved again after the signature (its legacy projection · a later `at`) — still the FAIL the row named
      x.fail('2026-12-15T16:35:00.000Z');
      const resaved = x.admission();
      writeFileSync(x.headFile(), `${JSON.stringify({ pr: String(x.pr.number), headCommit: x.pr.head, currentHeadCommit: x.pr.head, stale: false, reviewed: true,
        model: 'sim-review-model', securityFindings: [], at: '2026-12-15T16:36:00.000Z', verdict: 'fail', mustFix: ['src/relay/x.ts a new core finding'], shouldFix: [],
        findings: [{ text: 'src/relay/x.ts a new core finding', class: 'core' }] })}\n`);
      appendFileSync(join(x.configRoot, 'stage-ledger', 'review.jsonl'), `${JSON.stringify({ schema: 'stage-ledger/1', stage: 'review', id: `review-sim-${x.pr.number}-2`,
        phase: 'result', at: '2026-12-15T16:36:00.000Z', actor: 'sim', meta: { pr: x.pr.number, head: x.pr.head, reviewer: 'sim-reviewer', model: 'sim-review-model', reviewed: true,
          verdict: 'fail', must: ['src/relay/x.ts a new core finding'], securityFindings: [], findings: [{ text: 'src/relay/x.ts a new core finding', class: 'core' }], failed: false } })}\n`);
      const other = x.admission();
      check('C2 the same FAIL re-saved stays answered · a different FAIL after the signature holds again', `re-saved ${verdictOf(resaved)} · different ${verdictOf(other)}`,
        're-saved admit waiver · different review-fail', resaved.admit && resaved.via === 'waiver' && !other.admit && other.cls === 'review-fail');
    }

    // C2 · #46778 r2: the answered keys are bound to (PR, head) — a signature on H0 naming its FAIL carries to the main-merged head H1, and
    // the same finding raised again on H1 after the signature (a recurrence · not the review it signed) holds the head again
    {
      const x = world(k => sha('a', k));
      const h0 = sha('a', x.pr.number);
      const policy = loadReviewHoldPolicy();
      x.fail('2026-12-15T16:17:22.885Z', h0);
      const answers = reviewFailKeys(x.pr.number, createReviewIndex(x.configRoot, () => true)(x.pr.number), policy.failVerdicts, [h0]);
      writeReviewWaiver(x.stateRoot, policy, { pr: x.pr.number, head: h0, by: 'CROWN', via: 'tty', reason: 'sim: signed the FAIL on H0', answers }, new Date('2026-12-15T16:20:00Z'));
      const carried = x.admission();
      x.fail('2026-12-15T16:38:00.000Z');
      const recurred = x.admission();
      check('C2 r2 a recurrence on the main-merged head after the signature asks again', `carried ${verdictOf(carried)} · recurred on H1 ${verdictOf(recurred)}`,
        'carried admit waiver · recurred on H1 review-fail', carried.admit && carried.via === 'waiver' && !recurred.admit && recurred.cls === 'review-fail');
    }

    // C2 · #46778 r3: the break-glass signature names the FAILs it adjudicates through the admission — an unreadable-time FAIL measured on
    // H0 and carried to the main-merged head H1 is named (signedFailKeys · what `land graph waive-review` signs with), so the signature on
    // H1 admits it · a signature that named only H1's FAILs could not
    {
      const x = world(k => sha('b', k));
      const h0 = sha('b', x.pr.number);
      const policy = loadReviewHoldPolicy();
      mkdirSync(join(x.configRoot, 'stage-ledger'), { recursive: true });
      appendFileSync(join(x.configRoot, 'stage-ledger', 'review.jsonl'), `${JSON.stringify({ schema: 'stage-ledger/1', stage: 'review', id: `review-sim-${x.pr.number}-h0`,
        phase: 'result', actor: 'sim', meta: { pr: x.pr.number, head: h0, reviewer: 'sim-reviewer', model: 'sim-review-model', reviewed: true, verdict: 'fail',
          must: CORES, securityFindings: [], findings: CORES.map(text => ({ text, class: 'core' })), failed: false } })}\n`);
      const index = createReviewIndex(x.configRoot, () => true);
      // the live port pair of liveReviewWaiverPorts (land-graph-cli.ts): the admission ⊕ failKeys over the same review index
      const ports = { admission: () => x.admission(), failKeys: (n: number, heads: readonly string[]) => reviewFailKeys(n, index(n), policy.failVerdicts, heads) };
      const before = x.admission();
      const thisHeadOnly = ports.failKeys(x.pr.number, [x.pr.head]);
      const answers = signedFailKeys(ports, x.pr);
      writeReviewWaiver(x.stateRoot, policy, { pr: x.pr.number, head: x.pr.head, by: 'CROWN', via: 'tty', reason: 'sim: break-glass over the carried FAIL', answers }, new Date('2026-12-15T16:30:00Z'));
      const after = x.admission();
      check('C2 r3 break-glass names the carried unreadable-time FAIL → admitted', `before ${verdictOf(before)} (carried ${before.carried?.fromHead === h0}) · this-head keys ${thisHeadOnly.length} · signed keys ${answers.length} · after ${verdictOf(after)}`,
        'before review-fail (carried true) · this-head keys 0 · signed keys 1 · after admit waiver',
        !before.admit && before.cls === 'review-fail' && before.carried?.fromHead === h0 && thisHeadOnly.length === 0 && answers.length === 1 && after.admit && after.via === 'waiver');
    }

    const bad = rows.filter(r => !r.ok);
    return bad.length
      ? { ok: false, reason: 'a landing gate waiver was read as a review, or a review waiver outlived a later FAIL', diff: bad.map(r => `${r.id}: got ${r.got} · want ${r.want}`).join('\n') }
      : { ok: true };
  },
}];
