// REVIEW-SAME-HEAD-SCOPED-NO-OVERWRITE (0.4.17 P0 · security4 authz) — a scoped review never replaces its head's verdict.
// 12-16 01:22–01:23 KST two «merge resolution only» reviews of #46741 head 51e48979 (r1 FAIL · 3 core musts open) saved warn at the head's
// own file (review-results/pr-46741-51e48979e05a.json) and reused the r1 ledger id; the triage readied it 01:22:16, green intake boarded it
// 01:22:44 and it landed 01:25:45 with all 3 musts open.
// Each row drives the real save (self-review-cli persistReviewedResult) into this universe's review-results, the real review index ⊕
// admission the land graph, the train and the single lane share (review-hold.ts createLiveReviewHold on the live policy), and the real
// single-lane land tick (tickLand) on that admission.
//   C1: a declared scoped review (merge-resolution) and an undeclared same-head clear that would lower the head's open-must FAIL are both
//       saved beside (scoped-<kind>-<PR>-<head12>.json) — the head file is byte-for-byte unchanged and the head stays review-fail
//   C2: the refusal names the open core and the review that raised it · the single lane refuses review-must-fix (no land call)
//   E1: a scoped FAIL beside a clear head blocks it (strictest) · a scoped clear is never a clear record · a same-head delta assessment
//       that says every open must is FIXED is saved beside too (REVIEW-SAME-HEAD-FULL-NO-LOWER — a new head's delta clear is the way out)
//   U1: head H r1 fail with 3 musts, then a merge-resolution review on H returns warn → H held (admission · single lane) · r1 file unchanged
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { persistReviewedResult } from '../../../agent-substrate/self-review-cli.js';
import { tickLand, type LandDeps, type PrInfo } from '../../../land-graph/land-graph.js';
import { createLiveReviewHold, createReviewIndex, type ReviewAdmission } from '../../../land-graph/review-hold.js';
import { decideGreenIntake } from '../../../land-graph/train/green-intake.js';
import { greenIntakeReviewFail } from '../../../land-graph/train/live.js';
import type { IdentityMatch } from '../../../kit/receipt-identity/index.js';
import type { SimWorldScenario } from '../types.js';

const NOW = new Date('2026-12-15T16:25:00Z'); // 12-16 01:25 KST — the landing minute
const sha = (tag: string, n: number): string => `${tag}${n.toString(16)}`.padEnd(40, '0');
const CORES = [
  'src/relay/member-token-provider.ts requires O_NOFOLLOW on Windows: runAuthority.resolve() fails and an oversized key file is read whole',
  'src/tui/member-session-contract.ts reads a member session file outside the profile with no owner/ACL check (token theft)',
  'src/nexus/apps/app-build-run-authority.ts windowsAuthorityKey reads the key file with no size bound (daemon boot DoS)',
];

type Row = { readonly id: string; readonly got: string; readonly want: string; readonly ok: boolean };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-REVIEW-SAME-HEAD-SCOPED-NO-OVERWRITE-PROOF',
  title: 'A scoped (or undeclared lowering) same-head review is saved beside the head verdict and never releases an open-must FAIL',
  async run(ctx) {
    const rows: Row[] = [];
    let n = 46740 + ctx.seed * 100;
    let w = 0;
    const check = (id: string, got: string, want: string, ok: boolean) => {
      rows.push({ id, got, want, ok });
      ctx.recorder.event('review.same-head-scoped', { case: id, got, want, ok });
    };

    const world = () => {
      const root = join(ctx.universeRoot, `seed-${ctx.seed}`, `w${++w}`);
      const configRoot = join(root, 'cfg'); const stateRoot = join(root, 'state');
      const dir = join(configRoot, 'review-results');
      mkdirSync(dir, { recursive: true }); mkdirSync(join(stateRoot, 'land-graph'), { recursive: true });
      const pr: PrInfo = { number: ++n, head: sha('e', n), base: 'main', draft: false, state: 'OPEN', title: `[OP] p1 WIN-NATIVE-DYNAMIC-APP-PERMISSIONS sim ${n}`,
        author: 'HAND-11', files: ['src/relay/member-token-provider.ts', 'src/nexus/apps/app-build-run-authority.ts'], headRef: `OP/sim-${n}` };
      const headFile = (head = pr.head) => join(dir, `pr-${pr.number}-${head.slice(0, 12)}.json`);
      const base = (head: string, at: string): Record<string, unknown> => ({ pr: String(pr.number), headCommit: head, currentHeadCommit: head, stale: false,
        reviewed: true, model: 'sim-review-model', reviewer: 'sim-reviewer', securityFindings: [], at, reviewInputChars: 65_311, reviewDurationMs: 149_477 });
      /** The r1 FAIL as the door saved it (classified · 3 open core musts). */
      const r1 = (head = pr.head) => {
        writeFileSync(headFile(head), `${JSON.stringify({ ...base(head, '2026-12-15T16:17:22.885Z'), verdict: 'fail', modelVerdict: 'fail', mustFix: CORES, shouldFix: [],
          findings: CORES.map(text => ({ text, class: 'core' })) })}\n`);
        return readFileSync(headFile(head), 'utf8');
      };
      /** One save through the real door's persistence (no stage ledger here · no lesson signal). */
      const save = async (head: string, result: Record<string, unknown>) => persistReviewedResult({ enriched: result, pinnedHead: head, pr: String(pr.number),
        canonicalResultPath: headFile(head), normalized: { result, count: 0 }, lessonSignal: false });
      const hold = createLiveReviewHold({ stateRoot, configRoot, accept: () => true, carries: (): IdentityMatch => ({ same: false, unmeasured: false, reason: 'sim: each head is its own PR-own diff' }), postLand: () => true, nowIso: () => NOW.toISOString() });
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
      const index = createReviewIndex(configRoot, () => true);
      /** The green intake on a same-head GREEN receipt: the live intake's review read (greenIntakeReviewFail on this universe's gate) ⊕ its decision. */
      const intake = (head = pr.head) => {
        const reviewFail = greenIntakeReviewFail({ stateRoot, repo: root }, pr.number, head, pr, () => hold);
        const receipt = { pr: pr.number, head, receipt: `${pr.number}-${head.slice(0, 12)}-host-a`, at: NOW.getTime() };
        return { reviewFail, decision: decideGreenIntake(receipt, { head, state: 'OPEN', draft: false, roundCap: false, reviewFail }, undefined, {}, 3) };
      };
      return { pr, dir, headFile, base, r1, save, admission, single, landCalls, index, intake };
    };

    // U1 ⊕ C1 · the #46741 shape: r1 FAIL core 3, then a declared merge-resolution review returns warn → beside · head file unchanged · held
    {
      const x = world();
      const before = x.r1();
      const saved = await x.save(x.pr.head, { ...x.base(x.pr.head, '2026-12-15T16:22:46.596Z'), verdict: 'warn', modelVerdict: 'fail', mustFix: [],
        shouldFix: ['[edge] merge kept both sides of win-caps-unlock'], findings: [{ text: '[edge] merge kept both sides of win-caps-unlock', class: 'edge' }], reviewScope: 'merge-resolution' });
      const a = x.admission();
      const d = await x.single();
      const gi = x.intake();
      const ok = saved.path.endsWith(`scoped-merge-resolution-${x.pr.number}-${x.pr.head.slice(0, 12)}.json`) && readFileSync(x.headFile(), 'utf8') === before
        && !a.admit && a.cls === 'review-fail' && d.action === 'refuse' && x.landCalls.length === 0 && gi.decision === 'review-fail';
      check('U1 r1 fail ⊕ merge-resolution warn → beside · held (green intake · single lane)', `${saved.path.split('/').pop()} · file ${readFileSync(x.headFile(), 'utf8') === before ? 'unchanged' : 'CHANGED'} · ${a.admit ? 'admit' : a.cls} · intake ${gi.decision} · single ${d.action} · land calls ${x.landCalls.length}`,
        'scoped-merge-resolution-… · unchanged · review-fail · intake review-fail · single refuse · 0', ok);
      // C2 · the green intake's skip names the open must and its review (the ledger row carries this why)
      check('C2 green intake skip names the open must', gi.reviewFail ?? 'null', 'open core 3 … member-token-provider …',
        !!gi.reviewFail && gi.reviewFail.includes('open core 3') && gi.reviewFail.includes('member-token-provider'));
      // C2 · the refusal names the open core and the review that raised it
      check('C2 refusal names the open must and its review', a.why, 'open core 3: «src/relay/member-token-provider…» (sim-review-model 2026-12-15T16:17)',
        !a.admit && a.why.includes('open core 3') && a.why.includes('member-token-provider') && a.why.includes('sim-review-model') && a.why.includes('2026-12-15T16:17'));
      ctx.recorder.event('review.same-head-scoped.u1', { saved: saved.path.split('/').pop(), why: a.why, single: d.why });
    }
    // C1 · undeclared: a fresh same-head clear (no scope · no delta assessment of this head) would lower the FAIL → saved beside as same-head-rereview
    {
      const x = world();
      const before = x.r1();
      const saved = await x.save(x.pr.head, { ...x.base(x.pr.head, '2026-12-15T16:23:13.528Z'), verdict: 'warn', modelVerdict: 'fail', mustFix: [], shouldFix: [], findings: [] });
      const a = x.admission();
      check('C1 undeclared lowering clear → beside (same-head-rereview)', `${saved.path.split('/').pop()} · ${saved.scope} · file ${readFileSync(x.headFile(), 'utf8') === before ? 'unchanged' : 'CHANGED'} · ${a.admit ? 'admit' : a.cls}`,
        'scoped-same-head-rereview-… · unchanged · review-fail',
        saved.scope === 'same-head-rereview' && saved.path.includes('scoped-same-head-rereview-') && readFileSync(x.headFile(), 'utf8') === before && !a.admit && a.cls === 'review-fail');
    }
    // C1 · #46773 r1 must ②: a «fail» with no open core (edge-only · musts dropped) clears in the admission like a warn — judged by its open
    //      core set, it is a lowering result: beside, the head file unchanged, the head still review-fail
    {
      const x = world();
      const before = x.r1();
      const saved = await x.save(x.pr.head, { ...x.base(x.pr.head, '2026-12-15T16:23:30.000Z'), verdict: 'fail', modelVerdict: 'fail', mustFix: [],
        shouldFix: ['[edge] merge kept both sides'], findings: [{ text: '[edge] merge kept both sides', class: 'edge' }] });
      const a = x.admission();
      check('C1 edge-only «fail» (no open core) → beside · still review-fail', `${saved.path.split('/').pop()} · file ${readFileSync(x.headFile(), 'utf8') === before ? 'unchanged' : 'CHANGED'} · ${a.admit ? 'admit' : a.cls}`,
        'scoped-same-head-rereview-… · unchanged · review-fail', saved.scope === 'same-head-rereview' && readFileSync(x.headFile(), 'utf8') === before && !a.admit && a.cls === 'review-fail');
      const still = await x.save(x.pr.head, { ...x.base(x.pr.head, '2026-12-15T16:23:40.000Z'), verdict: 'fail', modelVerdict: 'fail', mustFix: [CORES[1]!], shouldFix: [],
        findings: [{ text: CORES[1]!, class: 'core' }] });
      check('E1 a same-head FAIL that still blocks (open core) may replace the file', `${still.path.split('/').pop()} · ${still.scope ?? 'head file'}`, 'pr-…json · head file',
        still.path === x.headFile() && !still.scope);
    }
    // E1 · REVIEW-SAME-HEAD-FULL-NO-LOWER (12-16 #46780 · #46793 r1): a later full review of the same head whose delta assessment says every
    //      open must is FIXED no longer releases it — the code the FAIL judged has not changed and a FIXED line is model output; the result is
    //      saved beside and the head stays review-fail until a new head's delta review clears
    {
      const x = world();
      const before = x.r1();
      const saved = await x.save(x.pr.head, { ...x.base(x.pr.head, '2026-12-15T16:24:00.000Z'), verdict: 'pass', modelVerdict: 'pass', mustFix: [], shouldFix: [],
        findings: CORES.map(text => ({ text, class: 'core', fixed: true })), deltaOutcome: 'reviewed', basedOn: x.pr.head,
        deltaFindings: CORES.map(finding => ({ finding, status: 'fixed', evidence: `${finding.split(' ')[0]}:12 fixed in this head` })) });
      const a = x.admission();
      const d = await x.single();
      const gi = x.intake();
      check('E1 same-head full review «closing» every must → beside · head file unchanged · still held', `${saved.scope ?? 'head file'} · file ${readFileSync(x.headFile(), 'utf8') === before ? 'unchanged' : 'CHANGED'} · ${a.admit ? `admit ${a.via}` : a.cls} · intake ${gi.decision} · single ${d.action}`,
        'same-head-rereview · unchanged · review-fail · intake review-fail · single refuse',
        saved.scope === 'same-head-rereview' && readFileSync(x.headFile(), 'utf8') === before && !a.admit && a.cls === 'review-fail' && gi.decision === 'review-fail' && d.action === 'refuse');
    }
    // E1 · strictest verdict: a scoped FAIL beside a clear head blocks it · a scoped clear is never a clear record of the head
    {
      const x = world();
      writeFileSync(x.headFile(), `${JSON.stringify({ ...x.base(x.pr.head, '2026-12-15T16:10:00.000Z'), verdict: 'pass', mustFix: [], shouldFix: [], findings: [] })}\n`);
      const clearFirst = x.admission();
      await x.save(x.pr.head, { ...x.base(x.pr.head, '2026-12-15T16:12:00.000Z'), verdict: 'warn', mustFix: [], shouldFix: ['excerpt ok'], findings: [{ text: 'excerpt ok', class: 'edge' }], reviewScope: 'excerpt' });
      const recs = x.index(x.pr.number);
      const scopedClear = recs.filter(r => r.scope !== undefined);
      await x.save(x.pr.head, { ...x.base(x.pr.head, '2026-12-15T16:14:00.000Z'), verdict: 'fail', mustFix: [CORES[0]!], shouldFix: [],
        findings: [{ text: CORES[0]!, class: 'core' }], reviewScope: 'merge-resolution' });
      const a = x.admission();
      check('E1 scoped clear is no record · scoped FAIL beside a clear head blocks', `clear-first ${clearFirst.admit ? 'admit' : clearFirst.cls} · scoped clear records ${scopedClear.length} · then ${a.admit ? 'admit' : a.cls}`,
        'clear-first admit · scoped clear records 0 · then review-fail', clearFirst.admit && scopedClear.length === 0 && !a.admit && a.cls === 'review-fail' && a.why.includes('merge-resolution'));
    }

    const bad = rows.filter(r => !r.ok);
    return bad.length
      ? { ok: false, reason: 'a scoped or lowering same-head review replaced or released a head verdict', diff: bad.map(r => `${r.id}: got ${r.got} · want ${r.want}`).join('\n') }
      : { ok: true };
  },
}];
