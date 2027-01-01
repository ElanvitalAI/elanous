// LAND-SINGLE-RESPECTS-HOLDS (0.4.16 P0) — the single-PR land lane reads the holds the train reads before any land decision.
// 12-15 22:25 KST the single lane decided land for #46701 @e9875568 (a supervisor's queue drop «델타 전 착지 금지» on that head · r1 FAIL
// core 3 with no delta verdict) on a same-head receipt alone and merged it at 22:33, while the train's green-intake skipped the same PR.
// Each row drives the real land tick (tickLand) with a GREEN same-head receipt and one hold source — the drops ledger written by the
// train's own writer (dropQueueLine · read back through queueDropReader at the train queue's path), the GitHub draft flag, the review
// admission (review-hold.ts · the live policy) — and reads the decision the tick acts on.
//   C1: draft · a drop of THIS head · a review FAIL with open core on this head · a head with no verdict while an earlier head holds an
//       open-core FAIL («core fix awaiting delta verdict» · OP 12-15 23:1x) → never `land` (also a land decision reused from cache) ·
//       draft and drop leave a visible hold row with no refusal class (no card · no seat case)
//   E1: a drop of an OLDER head does not bind a new head · undraft / a clearing review release it next tick · the why names the hold
//   U1: a draft PR with a GREEN same-head receipt and a drop row is refused by the single lane and by the train intake alike
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { readLedger, tickLand, type LandDeps, type PrInfo, type Decision } from '../../../land-graph/land-graph.js';
import type { IncrementalDecideDeps } from '../../../land-graph/incremental-decide.js';
import { loadReviewHoldPolicy, reviewAdmission, type ReviewRecord } from '../../../land-graph/review-hold.js';
import type { IdentityMatch } from '../../../kit/receipt-identity/index.js';
import { decideGreenIntake } from '../../../land-graph/train/green-intake.js';
import { droppedHeadOf, dropQueueLine, queueDropFile, queueDropReader } from '../../../land-graph/train/queue-drop.js';
import { landTrainQueuePath } from '../../../land-graph/train/queue.js';
import type { SimWorldScenario } from '../types.js';

const sha = (tag: string, n: number): string => `${tag}${String(n).padStart(40 - tag.length, '0')}`;
const NOW = new Date('2026-12-15T13:25:00Z');

type Row = { readonly id: string; readonly action: string; readonly why: string; readonly want: string; readonly ok: boolean };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LAND-SINGLE-RESPECTS-HOLDS',
  title: 'The single-PR land lane honors the holds the train reads (draft · queue drop of this head · open-core review FAIL)',
  async run(ctx) {
    // The scene's day lies inside an absence delegation, and it states that window itself (a scene reads no wall-clock window).
    const policy = { ...loadReviewHoldPolicy(), absenceDelegation: { id: 'scene-window', grantedAt: '2026-12-15T00:00:00Z', expiresAt: '2026-12-31T00:00:00Z' } }; // not-policy: the scene's own window
    const rows: Row[] = [];
    let n = 46700;

    const world = (id: string) => {
      const stateRoot = join(ctx.universeRoot, id);
      const queueFile = landTrainQueuePath(stateRoot, {} as NodeJS.ProcessEnv);
      mkdirSync(dirname(queueFile), { recursive: true });
      writeFileSync(queueFile, '');
      const dropFile = queueDropFile(queueFile);
      const readDrops = queueDropReader(dropFile);
      const queue = { transact(update: (before: string) => string | undefined): boolean {
        const next = update(readFileSync(queueFile, 'utf8')); if (next !== undefined) writeFileSync(queueFile, next); return true; } };
      const drop = (pr: number, head: string) => dropQueueLine(queue, dropFile, { pr, head, by: 'OP', why: '델타 전 착지 금지' }, () => NOW);
      const pr: PrInfo = { number: ++n, head: sha('e', n), base: 'main', draft: false, state: 'OPEN', title: `[OP] p1 ${id}`, author: 'HAND-11',
        files: [`src/mod-${n}/index.ts`], headRef: `OP/${id}` };
      const prs = [pr];
      let reviews: ReviewRecord[] = [];
      let sameDiff = false;
      const landCalls: number[] = [];
      const deps = (extra: Partial<LandDeps> = {}): LandDeps => ({ stateRoot, now: () => NOW, mode: 'shadow', slots: 4,
        listPrs: async () => prs, prNow: async k => prs.find(p => p.number === k) ?? null,
        receipt: (k, h) => ({ dir: `/r/${k}-${h.slice(0, 12)}-msb1`, head: h, host: 'msb1', focused: ['focused.test.ts'], rawDir: '/sim', focusedExit: 0 }),
        olderReceiptHead: () => null, focused: () => ({ pass: 179, fail: 0 }), security: () => [],
        land: async k => { landCalls.push(k.number); return { rc: 0, text: '' }; }, post: () => {}, record: () => {},
        queueDrop: k => readDrops().get(k) ?? null,
        reviewHold: p => reviewAdmission({ pr: p.number, head: p.head, title: p.title, labels: [], files: p.files, landHold: null,
          pregateSecurity: null, reviews, waivers: [], now: NOW.getTime(), repairPush: () => false,
          carries: () => (sameDiff ? { same: true, via: 'patch-id', patchId: 'sim-own-diff' } : { same: false }) as IdentityMatch }, policy),
        ...extra });
      const decision = async (extra: Partial<LandDeps> = {}): Promise<Decision & { pr: number }> => {
        const out = await tickLand(deps(extra));
        // a `skip` (draft · closed) leaves no decision row — the tick acted on nothing for this PR
        const d = out.decisions.find(x => x.pr === prs[0]!.number);
        return (d ?? { pr: prs[0]!.number, action: 'skip', why: 'no decision row (skipped)' }) as Decision & { pr: number };
      };
      return { stateRoot, prs, drop, readDrops, decision, landCalls, setReviews: (r: ReviewRecord[]) => { reviews = r; }, setSameDiff: (v: boolean) => { sameDiff = v; } };
    };
    const check = (id: string, d: Decision, want: string, ok: boolean) => {
      rows.push({ id, action: d.action, why: d.why, want, ok });
      ctx.recorder.event('land.single-lane.hold', { case: id, action: d.action, why: d.why, want, ok });
    };
    const fail = (r: { headX: string; core: boolean; at: string }): ReviewRecord => ({ head: r.headX, verdict: 'fail', reviewer: 'terra', at: r.at,
      security: 0, must: 3, proof: { findings: [{ text: 'refreshable token misread', class: r.core ? 'core' : 'edge' }] } });
    const clear = (headX: string, at: string): ReviewRecord => ({ head: headX, verdict: 'pass', reviewer: 'terra', at, security: 0, must: 0, proof: { findings: [] } });

    // C1 · the #46701 shape: a supervisor's drop of THIS head → no land (the why names the drop) · E1: a newer head is not bound by it
    {
      const w = world('drop-this-head');
      w.drop(w.prs[0]!.number, w.prs[0]!.head);
      const held = await w.decision();
      check('C1 drop of this head', held, 'hold · held: queue drop', held.action === 'hold' && held.why.includes('held: queue drop of this head') && held.why.includes('by OP'));
      w.prs[0] = { ...w.prs[0]!, head: sha('f', w.prs[0]!.number) };
      const next = await w.decision();
      check('E1 drop of an older head · new head', next, 'land', next.action === 'land');
    }
    // C1 · GitHub draft → no land · E1: ready → land next tick
    {
      const w = world('draft');
      w.prs[0] = { ...w.prs[0]!, draft: true };
      const held = await w.decision();
      check('C1 draft', held, 'hold · held: draft (GitHub)', held.action === 'hold' && held.why.startsWith('held: draft (GitHub)') && held.cls === undefined);
      w.prs[0] = { ...w.prs[0]!, draft: false };
      const next = await w.decision();
      check('E1 undraft releases', next, 'land', next.action === 'land');
    }
    // C1 · the latest stored review of this PR-own diff is a FAIL with open core → no land, also on a head that carries the same diff
    //      (a main merge · no delta verdict yet) · E1: a later clearing review of the delta head → land
    {
      const w = world('review-fail');
      const h1 = w.prs[0]!.head;
      w.setReviews([fail({ headX: h1, core: true, at: '2026-12-15T12:57:48Z' })]);
      const held = await w.decision();
      check('C1 open-core FAIL on this head', held, 'refuse · review-must-fix', held.action === 'refuse' && held.cls === 'review-must-fix' && /review fail/i.test(held.why));
      const h2 = sha('d', w.prs[0]!.number);
      w.prs[0] = { ...w.prs[0]!, head: h2 };
      w.setSameDiff(true);
      const carried = await w.decision();
      check('C1 FAIL not closed by a later delta (same PR-own diff head)', carried, 'refuse · review-must-fix', carried.action === 'refuse' && carried.cls === 'review-must-fix');
      w.setReviews([fail({ headX: h1, core: true, at: '2026-12-15T12:57:48Z' }), clear(h2, '2026-12-15T13:20:00Z')]);
      const next = await w.decision();
      check('E1 clearing delta review releases', next, 'land', next.action === 'land');
    }
    // C1 · OP 12-15 23:1x: an earlier head holds an open-core FAIL · this head has no verdict · no drop · no draft → no land (the head
    //      waits for its delta review, also under the absence delegation) · E1: the delta clear → land on the next tick
    {
      const w = world('awaiting-delta');
      const h1 = w.prs[0]!.head;
      const h2 = sha('c', w.prs[0]!.number);
      w.prs[0] = { ...w.prs[0]!, head: h2 };
      w.setReviews([fail({ headX: h1, core: true, at: '2026-12-15T12:57:48Z' })]);
      const held = await w.decision();
      check('C1 core fix awaiting delta verdict', held, 'wait · review-required · core fix awaiting delta verdict',
        held.action === 'wait' && held.cls === 'review-required' && held.why.includes('core fix awaiting delta verdict'));
      w.setReviews([fail({ headX: h1, core: true, at: '2026-12-15T12:57:48Z' }), clear(h2, '2026-12-15T13:20:00Z')]);
      const next = await w.decision();
      check('E1 delta clear on the fix head releases', next, 'land', next.action === 'land');
      w.setReviews([{ head: h1, verdict: 'fail', reviewer: 'terra', at: '2026-12-15T12:57:48Z' }]);
      const unclassified = await w.decision();
      check('C1 an unclassified FAIL on the earlier head is unconfirmed → awaits the delta verdict', unclassified, 'wait · review-required',
        unclassified.action === 'wait' && unclassified.cls === 'review-required' && unclassified.why.includes('core fix awaiting delta verdict'));
      w.setReviews([{ head: h1, verdict: 'fail', reviewer: 'terra', at: '2026-12-15T12:57:48Z', security: 0, must: 4 }]);
      const noSecurity = await w.decision();
      check('C1 a FAIL with no security finding on the earlier head awaits the delta verdict too', noSecurity, 'wait · review-required',
        noSecurity.action === 'wait' && noSecurity.cls === 'review-required' && noSecurity.why.includes('core fix awaiting delta verdict'));
      w.setReviews([{ head: h1, verdict: 'fail', reviewer: 'terra', at: '2026-12-15T12:57:48Z', security: 0, must: 4 }, clear(h2, '2026-12-15T13:20:00Z')]);
      const noSecurityNext = await w.decision();
      check('E1 its delta clear releases', noSecurityNext, 'land', noSecurityNext.action === 'land');
      w.setReviews([fail({ headX: h1, core: false, at: '2026-12-15T12:57:48Z' })]);
      const edgeOnly = await w.decision();
      check('E1 an edge-only FAIL on the earlier head does not hold the fix head', edgeOnly, 'land', edgeOnly.action === 'land');
    }
    // C1 · a land decision reused from the decide cache is gated too: tick 1 decides land (incremental cache) · the drop arrives · tick 2
    {
      const w = world('cache-reuse');
      const incremental: IncrementalDecideDeps = { mainSha: () => sha('m', 1), mainChangedFiles: () => new Set(),
        receiptFingerprint: (k, h) => `verified-receipts|g:${k}-${h.slice(0, 12)}` };
      const first = await w.decision({ incremental });
      w.drop(w.prs[0]!.number, w.prs[0]!.head);
      const second = await w.decision({ incremental });
      check('C1 cached land decision · drop after', second, 'hold · held: queue drop', first.action === 'land' && second.action === 'hold' && second.why.includes('held: queue drop'));
    }
    // C1 · live tick: the dropped head is never handed to the land command
    {
      const w = world('live-drop');
      w.drop(w.prs[0]!.number, w.prs[0]!.head);
      const held = await w.decision({ mode: 'live' });
      check('C1 live · land command not called', held, 'hold · land calls 0', held.action === 'hold' && w.landCalls.length === 0);
      // r2: the same head turns draft — the ledger gets a new «held: draft (GitHub)» decision row (a changed hold reason is a new row)
      w.prs[0] = { ...w.prs[0]!, draft: true };
      const draftHeld = await w.decision({ mode: 'live' });
      const holdRows = readLedger(w.stateRoot).filter(r => r.pr === w.prs[0]!.number && r.head === w.prs[0]!.head && r.event === 'decision' && r.action === 'hold').map(r => String(r.why ?? ''));
      check('C1 ledger · drop hold then draft hold on one head = two rows', draftHeld, 'ledger rows: queue drop · draft',
        holdRows.length === 2 && holdRows[0]!.startsWith('held: queue drop of this head') && holdRows[1]!.startsWith('held: draft (GitHub)'));
    }
    // U1 · a draft PR with a GREEN same-head receipt and a drop row: the single lane and the train intake refuse it alike
    {
      const w = world('u1-draft-drop');
      const p = w.prs[0]!;
      w.drop(p.number, p.head);
      w.prs[0] = { ...p, draft: true };
      const single = await w.decision();
      const receipt = { pr: p.number, head: p.head, receipt: `${p.number}-${p.head.slice(0, 12)}-msb1`, at: NOW.getTime() };
      const dropped = droppedHeadOf(w.readDrops(), p.number, p.head);
      const train = decideGreenIntake(receipt, { head: p.head, state: 'OPEN', draft: true, roundCap: false }, undefined, {}, 3, false, false, dropped);
      const trainUndrafted = decideGreenIntake(receipt, { head: p.head, state: 'OPEN', draft: false, roundCap: false }, undefined, {}, 3, false, false, dropped);
      w.prs[0] = { ...p, draft: false };
      const singleUndrafted = await w.decision();
      const ok = single.action === 'hold' && single.why.startsWith('held: draft (GitHub)') && train === 'draft' && trainUndrafted === 'dropped' && singleUndrafted.action === 'hold' && singleUndrafted.why.includes('queue drop');
      check('U1 draft ⊕ drop · single lane = train', single, 'single hold · train draft/dropped', ok);
      ctx.recorder.event('land.single-lane.u1', { single: single.why, train, trainUndrafted, singleUndrafted: singleUndrafted.why });
    }

    const bad = rows.filter(r => !r.ok);
    return bad.length
      ? { ok: false, reason: 'the single-PR lane decided past a hold the train reads', diff: bad.map(r => `${r.id}: got ${r.action} «${r.why}» want ${r.want}`).join('\n') }
      : { ok: true };
  },
}];
