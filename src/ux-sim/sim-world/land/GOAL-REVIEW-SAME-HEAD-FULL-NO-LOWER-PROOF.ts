// REVIEW-SAME-HEAD-FULL-NO-LOWER (0.4.17 P0) — a same-head re-review (any mode) never lowers a stored FAIL of its head, and the land
// reads the strictest verdict across the head file and every route file of the head.
// 12-16 03:45 KST a delta review of #46780 head d29c9bb9 stored FAIL (M3 open: no caller sends the card «delete» action) in the head
// file and in the router's route-terra-third-46780-d29c9bb930fd.json. At 03:47 a `--full` re-ask of the same head took that FAIL as its
// delta base (#46773 ②), the reviewer wrote a bare `DELTA-FINDING 1: FIXED` (no code changed), and the save trusted «a same-head delta
// assessment»: pr-46780-d29c9bb930fd.json became warn · must 0, the route file kept the FAIL, and the admission (head file ⊕ ledger) no
// longer saw it. #46793 r1: a «FIXED | <path:line>» evidence line is model output too — so no same-head lowering is trusted.
// Each row drives the real delta parser (self-review-cli assessDeltaReview on the reviewer's own lines), the real save
// (persistReviewedResult) into this universe's review-results, the real router copy guard (route-cli routeCopyKeepsFail), the real
// review index ⊕ admission the land graph, the train and the single lane share (review-hold.ts createLiveReviewHold on the live
// policy), the real single-lane land tick (tickLand) and the live green intake's review read.
//   C1: the incident mutation — head file FAIL ⊕ route FAIL (M3 open), then a same-head full assessment with a bare «FIXED» line, or
//       with a made-up «FIXED | path:line `code`» → saved beside (scoped-same-head-rereview-…) naming the stored FAILs and M3 · both files
//       byte-for-byte unchanged · the router's copy is kept · a route-file-only FAIL is found too · the door's fresh mode lowers nothing
//   C2: a route FAIL behind a later head-file warn (the 03:47 state on disk) holds the head · the refusal names the route · a route
//       clear is never a clear record
//   E1: no stored FAIL → the head file is written as before · a same-head result that still blocks replaces the file · the way out is a
//       new head: its delta clear admits it (the old head's route FAIL does not follow it)
//   U1: head H with a route-file FAIL (M3 open), then a full review on H returns warn with a made-up evidence line: the head file keeps
//       the FAIL, the warn is stored beside, the admission holds H (green intake · single lane)
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { assessDeltaReview, persistReviewedResult, type SavedReviewForDelta } from '../../../agent-substrate/self-review-cli.js';
import type { ReviewResult } from '../../../agent-substrate/pr-reviewer.js';
import { tickLand, type LandDeps, type PrInfo } from '../../../land-graph/land-graph.js';
import { createLiveReviewHold, createReviewIndex, type ReviewAdmission } from '../../../land-graph/review-hold.js';
import { decideGreenIntake } from '../../../land-graph/train/green-intake.js';
import { greenIntakeReviewFail } from '../../../land-graph/train/live.js';
import { routeCopyKeepsFail } from '../../../llm-route/route-cli.js';
import type { IdentityMatch } from '../../../kit/receipt-identity/index.js';
import type { SimWorldScenario } from '../types.js';

const NOW = new Date('2026-12-15T18:50:00Z'); // 12-16 03:50 KST — just after the 03:47 replacement
const sha = (tag: string, n: number): string => `${tag}${n.toString(16)}`.padEnd(40, '0');
const M3 = 'src/atelier/canvas-view.ts: card delete never reaches pruneWeave — no caller sends the «delete» action, so a deleted card key stays or revives';
const M4 = 'src/atelier/canvas-window.ts: persistCardHandle swallows a write failure and still shows the card as recoverable';

type Row = { readonly id: string; readonly got: string; readonly want: string; readonly ok: boolean };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-REVIEW-SAME-HEAD-FULL-NO-LOWER-PROOF',
  title: 'A same-head re-review (any mode) never lowers a stored FAIL of its head (head file or route file) — the way out is a new head',
  async run(ctx) {
    const rows: Row[] = [];
    let n = 46780 + ctx.seed * 100;
    let w = 0;
    const check = (id: string, got: string, want: string, ok: boolean) => {
      rows.push({ id, got, want, ok });
      ctx.recorder.event('review.same-head-full', { case: id, got, want, ok });
    };

    const world = () => {
      const root = join(ctx.universeRoot, `seed-${ctx.seed}`, `w${++w}`);
      const configRoot = join(root, 'cfg'); const stateRoot = join(root, 'state');
      const dir = join(configRoot, 'review-results');
      mkdirSync(dir, { recursive: true }); mkdirSync(join(stateRoot, 'land-graph'), { recursive: true });
      const pr: PrInfo = { number: ++n, head: sha('d', n), base: 'main', draft: false, state: 'OPEN', title: `[OP] p0 ATELIER-CARD-PERSIST sim ${n}`,
        author: 'HAND-7', files: ['src/atelier/canvas-view.ts', 'src/atelier/canvas-window.ts'], headRef: `OP/sim-${n}` };
      const h12 = pr.head.slice(0, 12);
      const H2 = sha('f', n); // the author's repair commit (a new PR-own diff)
      const headFile = join(dir, `pr-${pr.number}-${h12}.json`);
      const routeFile = join(dir, `route-terra-third-${pr.number}-${h12}.json`);
      const base = (at: string): Record<string, unknown> => ({ pr: String(pr.number), headCommit: pr.head, currentHeadCommit: pr.head, stale: false,
        reviewed: true, model: 'sim-review-model', reviewer: 'terra', securityFindings: [], at, reviewInputChars: 48_211, reviewDurationMs: 121_904 });
      /** The 03:45 delta FAIL as it was stored (classified · open core musts). */
      const failRow = (musts: readonly string[], at = '2026-12-15T18:44:54.188Z') => ({ ...base(at), verdict: 'fail', modelVerdict: 'fail',
        mustFix: [...musts], shouldFix: [], findings: musts.map(text => ({ text, class: 'core' })), deltaOutcome: 'reviewed', basedOn: sha('7', n) });
      const writeHeadFail = (musts: readonly string[]) => { writeFileSync(headFile, `${JSON.stringify(failRow(musts))}\n`); return readFileSync(headFile, 'utf8'); };
      /** The router's copy (route-cli persistVerifiedReview writes the self review's stdout row tagged with its route). */
      const writeRouteFail = (musts: readonly string[]) => {
        writeFileSync(routeFile, `${JSON.stringify({ ...failRow(musts), reviewerRoute: 'terra-third' })}\n`);
        return readFileSync(routeFile, 'utf8');
      };
      /** The 03:47 re-ask: the reviewer's own requirement lines through the real delta parser on the stored FAIL as its base. */
      const sameHeadAssessment = (musts: readonly string[], lines: readonly string[], at: string): Record<string, unknown> => {
        const prior: SavedReviewForDelta = { file: `route-terra-third-${pr.number}-${h12}.json`, headCommit: pr.head, mustFix: [...musts],
          reviewInputChars: 48_211, reviewDurationMs: 121_904, result: failRow(musts) };
        const review: ReviewResult = { verdict: 'warn', reviewed: true, mustFix: [], shouldFix: [], requirements: [...lines] };
        const assessed = assessDeltaReview(review, prior, true, true);
        if (!assessed.valid) return { ...base(at), reviewed: false, verdict: 'fail', failureReason: assessed.reason };
        return { ...base(at), verdict: assessed.mustFix.length ? 'fail' : 'warn', modelVerdict: 'warn', mustFix: assessed.mustFix, shouldFix: [],
          findings: [...musts.map(text => ({ text, class: 'core', fixed: !assessed.mustFix.some(m => m.includes(text)) }))],
          deltaOutcome: 'reviewed', basedOn: pr.head, basedOnReview: prior.file, deltaFindings: assessed.deltaFindings,
          deltaAssessment: 'full-diff', deltaAssessmentWhy: 'same-head-open-must' };
      };
      /** One save through the real door's persistence (no stage ledger here · no lesson signal). */
      const save = async (result: Record<string, unknown>) => persistReviewedResult({ enriched: result, pinnedHead: pr.head, pr: String(pr.number),
        canonicalResultPath: headFile, normalized: { result, count: 0 }, lessonSignal: false });
      const hold = createLiveReviewHold({ stateRoot, configRoot, accept: () => true, carries: (): IdentityMatch => ({ same: false, unmeasured: false, reason: 'sim: each head is its own PR-own diff' }), postLand: () => true, nowIso: () => NOW.toISOString() });
      const admission = (): ReviewAdmission => hold.admission({ number: pr.number, head: pr.head, title: pr.title, labels: [], files: pr.files }, null, null);
      const landCalls: number[] = [];
      const single = async () => {
        const deps: LandDeps = { stateRoot, now: () => NOW, mode: 'live', slots: 4,
          listPrs: async () => [pr], prNow: async k => (k === pr.number ? pr : null),
          receipt: (k, h) => ({ dir: `/r/${k}-${h.slice(0, 12)}-host-a`, head: h, host: 'host-a', focused: ['focused.test.ts'], rawDir: '/sim', focusedExit: 0 }),
          olderReceiptHead: () => null, focused: () => ({ pass: 212, fail: 0 }), security: () => [],
          land: async k => { landCalls.push(k.number); return { rc: 0, text: '' }; }, post: () => {}, record: () => {},
          reviewHold: p => hold.admission({ number: p.number, head: p.head, title: p.title, labels: [], files: p.files }, null, null) };
        const out = await tickLand(deps);
        return out.decisions.find(x => x.pr === pr.number) ?? { action: 'skip', why: 'no decision row' };
      };
      const intake = () => {
        const reviewFail = greenIntakeReviewFail({ stateRoot, repo: root }, pr.number, pr.head, pr, () => hold);
        const receipt = { pr: pr.number, head: pr.head, receipt: `${pr.number}-${h12}-host-a`, at: NOW.getTime() };
        return { reviewFail, decision: decideGreenIntake(receipt, { head: pr.head, state: 'OPEN', draft: false, roundCap: false, reviewFail }, undefined, {}, 3) };
      };
      const index = createReviewIndex(configRoot, () => true);
      const read = (path: string) => (existsSync(path) ? readFileSync(path, 'utf8') : '(none)');
      const json = (path: string) => JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
      return { pr, dir, h12, H2, headFile, routeFile, base, writeHeadFail, writeRouteFail, sameHeadAssessment, save, admission, single, intake, landCalls, index, read, json, hold };
    };

    {
      const x = world();
      const unknown = { ...x.base('2026-12-15T18:44:00Z'), verdict: 'fail', findingsUnparsed: true, mustFix: [], securityFindings: [] };
      writeFileSync(x.headFile, `${JSON.stringify(unknown)}\n`);
      writeFileSync(x.routeFile, `${JSON.stringify(unknown)}\n`);
      const beforeHead = x.read(x.headFile); const beforeRoute = x.read(x.routeFile);
      const warn = { ...x.base('2026-12-15T18:47:00Z'), verdict: 'warn', mustFix: [], findings: [], securityFindings: [] };
      const saved = await x.save(warn);
      const kept = routeCopyKeepsFail(x.routeFile, String(x.pr.number), x.pr.head, warn);
      const ok = saved.scope === 'same-head-rereview' && x.read(x.headFile) === beforeHead && x.read(x.routeFile) === beforeRoute && !!kept;
      check('C1 unknown-count FAIL survives full warning in head and route', `${saved.scope} · ${!!kept} · ${x.read(x.headFile) === beforeHead} · ${x.read(x.routeFile) === beforeRoute}`, 'same-head-rereview · true · true · true', ok);
      const brokenHead = { slice: () => { throw new Error('judgement unavailable'); } } as unknown as string;
      const fallback = routeCopyKeepsFail(x.routeFile, String(x.pr.number), brokenHead, { reviewed: true, verdict: 'fail', findings: [] });
      check('C1 unavailable judgment preserves route FAIL against empty-core FAIL', String(!!fallback && x.read(x.routeFile) === beforeRoute), 'true', !!fallback && x.read(x.routeFile) === beforeRoute);
    }
    // U1 ⊕ C1 · the #46780 mutation: head file FAIL ⊕ route FAIL (M3 open) → a same-head full assessment that says FIXED — bare (03:47) or
    //      with a made-up evidence line (#46793 r1) → beside · both files unchanged · router copy kept · held
    for (const [tag, line] of [['bare «FIXED»', 'DELTA-FINDING 1: FIXED'],
      ['made-up «FIXED | path:line `code`»', 'DELTA-FINDING 1: FIXED | src/atelier/canvas-view.ts:214 `sendCardAction(\'delete\', card.id)` 가 pruneWeave 를 부른다']] as const) {
      const x = world();
      const headBefore = x.writeHeadFail([M3]);
      const routeBefore = x.writeRouteFail([M3]);
      const result = x.sameHeadAssessment([M3], [line], '2026-12-15T18:47:00.159Z');
      const saved = await x.save(result);
      const beside = saved.scope ? x.json(saved.path) : {};
      const unclosed = Array.isArray(beside.sameHeadUnclosed) ? beside.sameHeadUnclosed as Array<{ file: string; open: string[] }> : [];
      const kept = routeCopyKeepsFail(x.routeFile, String(x.pr.number), x.pr.head, { ...result, reviewer: 'terra', reviewerRoute: 'terra-third' });
      const a = x.admission();
      const d = await x.single();
      const gi = x.intake();
      const ok = result.verdict === 'warn' && saved.scope === 'same-head-rereview' && saved.path.endsWith(`scoped-same-head-rereview-${x.pr.number}-${x.h12}.json`)
        && x.read(x.headFile) === headBefore && x.read(x.routeFile) === routeBefore
        && unclosed.length === 2 && unclosed.every(u => u.open.length === 1 && u.open[0] === M3) && !!kept
        && !a.admit && a.cls === 'review-fail' && d.action === 'refuse' && x.landCalls.length === 0 && gi.decision === 'review-fail';
      check(`U1 head ⊕ route FAIL, ${tag} full re-ask → beside · both files unchanged · router copy kept · held`,
        `${result.verdict} · ${saved.path.split('/').pop()} · head ${x.read(x.headFile) === headBefore ? 'unchanged' : 'CHANGED'} · route ${x.read(x.routeFile) === routeBefore ? 'unchanged' : 'CHANGED'} · unclosed ${unclosed.map(u => u.file.split('-')[0]).join('+')} · router ${kept ? 'kept' : 'WRITE'} · ${a.admit ? 'admit' : a.cls} · intake ${gi.decision} · single ${d.action} · land calls ${x.landCalls.length}`,
        'warn · scoped-same-head-rereview-… · unchanged · unchanged · unclosed pr+route · router kept · review-fail · intake review-fail · single refuse · 0', ok);
      ctx.recorder.event('review.same-head-full.u1', { tag, saved: saved.path.split('/').pop(), why: a.why, single: d.why, kept });
    }
    // C1 · a route-file-only FAIL (the head file holds an earlier warn) is a stored FAIL too: the save goes beside
    {
      const x = world();
      writeFileSync(x.headFile, `${JSON.stringify({ ...x.base('2026-12-15T18:30:22.566Z'), verdict: 'warn', mustFix: [], shouldFix: [], findings: [] })}\n`);
      const headBefore = x.read(x.headFile);
      x.writeRouteFail([M3]);
      const saved = await x.save(x.sameHeadAssessment([M3], ['DELTA-FINDING 1: FIXED | src/atelier/canvas-view.ts:214'], '2026-12-15T18:47:00.159Z'));
      const a = x.admission();
      check('C1 route-only FAIL found → beside · head file unchanged · held',
        `${saved.scope ?? 'head file'} · head ${x.read(x.headFile) === headBefore ? 'unchanged' : 'CHANGED'} · ${a.admit ? 'admit' : a.cls}`,
        'same-head-rereview · unchanged · review-fail', saved.scope === 'same-head-rereview' && x.read(x.headFile) === headBefore && !a.admit && a.cls === 'review-fail');
    }
    // C1 · any mode: the door's fresh review of an undetermined base (`sameHeadFresh`) lowers nothing either
    {
      const x = world();
      const headBefore = x.writeHeadFail([M3]);
      const saved = await x.save({ ...x.base('2026-12-15T18:47:30.000Z'), verdict: 'pass', modelVerdict: 'pass', mustFix: [], shouldFix: [], findings: [],
        sameHeadFresh: 'base-shown-beyond-own-diff' });
      const a = x.admission();
      check('C1 sameHeadFresh pass on a FAIL head → beside · held', `${saved.scope ?? 'head file'} · head ${x.read(x.headFile) === headBefore ? 'unchanged' : 'CHANGED'} · ${a.admit ? 'admit' : a.cls}`,
        'same-head-rereview · unchanged · review-fail', saved.scope === 'same-head-rereview' && x.read(x.headFile) === headBefore && !a.admit && a.cls === 'review-fail');
    }
    // C2 · the 03:47 state on disk: a route FAIL (03:45) behind a later head-file warn (03:47) holds the head, naming the route
    {
      const x = world();
      x.writeRouteFail([M3]);
      writeFileSync(x.headFile, `${JSON.stringify({ ...x.base('2026-12-15T18:47:00.159Z'), verdict: 'warn', modelVerdict: 'warn', mustFix: [], shouldFix: [],
        findings: [{ text: M3, class: 'core', fixed: true }], deltaOutcome: 'reviewed', basedOn: x.pr.head })}\n`);
      const a = x.admission();
      const d = await x.single();
      const gi = x.intake();
      check('C2 route FAIL behind a later head-file warn → review-fail naming the route · single refuse · intake review-fail',
        `${a.admit ? 'admit' : a.cls} · ${a.why.slice(0, 120)} · single ${d.action} · intake ${gi.decision}`,
        'review-fail · … open core 1 … route-terra-third … · single refuse · intake review-fail',
        !a.admit && a.cls === 'review-fail' && a.why.includes('route-terra-third') && a.why.includes('open core 1') && d.action === 'refuse' && gi.decision === 'review-fail');
    }
    // C2 · a route clear is never a clear record of its head (only a route FAIL counts)
    {
      const x = world();
      writeFileSync(x.routeFile, `${JSON.stringify({ ...x.base('2026-12-15T18:40:00.000Z'), verdict: 'pass', mustFix: [], shouldFix: [], findings: [], reviewerRoute: 'terra-third' })}\n`);
      const recs = x.index(x.pr.number);
      const a = x.admission();
      check('C2 route clear alone → no record · no clear', `records ${recs.length} · ${a.admit ? `admit ${a.via}` : a.cls}`, 'records 0 · not a clear admit',
        recs.length === 0 && !(a.admit && (a.via === 'clear' || a.via === 'carried')));
    }
    // E1 · no stored FAIL: a full review writes the head file as before (no beside)
    {
      const x = world();
      writeFileSync(x.routeFile, `${JSON.stringify({ ...x.base('2026-12-15T18:40:00.000Z'), verdict: 'warn', mustFix: [], shouldFix: [], findings: [], reviewerRoute: 'terra-third' })}\n`);
      const saved = await x.save({ ...x.base('2026-12-15T18:47:00.159Z'), verdict: 'warn', modelVerdict: 'warn', mustFix: [], shouldFix: ['[edge] Windows ACL scene'],
        findings: [{ text: '[edge] Windows ACL scene', class: 'edge' }] });
      const a = x.admission();
      check('E1 no stored FAIL → head file written as before · admit', `${saved.path.split('/').pop()} · ${saved.scope ?? 'head file'} · ${a.admit ? 'admit' : a.cls}`,
        'pr-…json · head file · admit', saved.path === x.headFile && !saved.scope && a.admit);
    }
    // E1 · a same-head result that still blocks (an open core) may replace the head file (as before)
    {
      const x = world();
      x.writeHeadFail([M3]);
      const still = await x.save({ ...x.base('2026-12-15T18:48:00.000Z'), verdict: 'fail', modelVerdict: 'fail', mustFix: [M4], shouldFix: [], findings: [{ text: M4, class: 'core' }] });
      check('E1 a same-head FAIL that still blocks replaces the head file', `${still.path.split('/').pop()} · ${still.scope ?? 'head file'}`, 'pr-…json · head file',
        still.path === x.headFile && !still.scope);
    }
    // E1 · the way out is a new head: the repair commit's delta clear admits it — the old head's route FAIL stays on the old head
    {
      const x = world();
      x.writeHeadFail([M3]);
      const routeBefore = x.writeRouteFail([M3]);
      const h2File = join(x.dir, `pr-${x.pr.number}-${x.H2.slice(0, 12)}.json`);
      const r2 = { ...x.base('2026-12-15T18:58:00.000Z'), headCommit: x.H2, currentHeadCommit: x.H2, verdict: 'warn', modelVerdict: 'warn', mustFix: [], shouldFix: [],
        findings: [{ text: M3, class: 'core', fixed: true }], deltaOutcome: 'reviewed', basedOn: x.pr.head, deltaFindings: [{ finding: M3, status: 'fixed' }] };
      const saved = await persistReviewedResult({ enriched: r2, pinnedHead: x.H2, pr: String(x.pr.number), canonicalResultPath: h2File, normalized: { result: r2, count: 0 }, lessonSignal: false });
      const onOld = x.admission();
      const onNew = x.hold.admission({ number: x.pr.number, head: x.H2, title: x.pr.title, labels: [], files: x.pr.files }, null, null);
      check('E1 new head delta clear → its head file written · new head admits · old head still review-fail · route FAIL untouched',
        `${saved.scope ?? 'head file'} · new ${onNew.admit ? 'admit' : onNew.cls} · old ${onOld.admit ? 'admit' : onOld.cls} · route ${x.read(x.routeFile) === routeBefore ? 'unchanged' : 'CHANGED'}`,
        'head file · new admit · old review-fail · route unchanged',
        saved.path === h2File && !saved.scope && onNew.admit && !onOld.admit && onOld.cls === 'review-fail' && x.read(x.routeFile) === routeBefore);
    }

    const bad = rows.filter(r => !r.ok);
    return bad.length
      ? { ok: false, reason: 'a same-head re-review lowered or hid a stored FAIL of its head (head file or route file)', diff: bad.map(r => `${r.id}: got ${r.got} · want ${r.want}`).join('\n') }
      : { ok: true };
  },
}];
