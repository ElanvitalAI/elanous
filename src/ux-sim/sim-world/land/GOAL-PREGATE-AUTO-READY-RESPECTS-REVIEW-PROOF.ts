// PREGATE-AUTO-READY-RESPECTS-REVIEW · C9 (0.4.17 · security4 authz) — the standing PR triage readies a draft by the same hold rule as
// the pregate door. 12-16 01:22:16 KST the triage (graphs/triggers/pr-triage.yaml · kit/pr-aging triageRows «GREEN draft on base main →
// gh pr ready») readied #46741 (r1 FAIL · 3 musts open · body first line «[hold] r1/델타 clear 전 ready 금지») — it read title markers
// only — green intake boarded it 01:22:44 and it landed 01:25:45, while the pregate door had refused the same PR (skip=hold-marker).
// Each row drives the production input reader (triageInputs: GREEN / RED receipt folders written into this universe · the PR body from
// the open-PR snapshot · the review gate asked as the land admission answers it — reviewAdmission ⊕ openReviewMust on the live policy)
// ⊕ the kit (triageRows · triageKpi · applyTriageWithSmartMerge) with GitHub `ready` recorded, never called.
//   C9: a draft whose title ⊕ first body_chars of its body carry a hold marker (the pregate door's list · graphs/policies/pr-aging.yaml
//       triage.ready_hold) or whose current head has an open review must (a blocking FAIL · an open core awaiting its delta verdict) is
//       never readied — class keep with the hold named · not counted in green_draft_prs · the smart-merge «up-to-date → ready» step of an
//       incident row refreshes it without ready
//   E1: a normal draft with a clear review (or none) and a GREEN receipt is still readied (the 11-29 rule) · a marker past body_chars
//       does not bind (the door's slice) · a delta clear releases the fix head
//   U1: the #46741 shape — [hold] body ⊕ r1 FAIL core 3 ⊕ GREEN: kept; the [hold] line removed: still kept (open must); a clearing
//       review on a new head: readied
// Out of this scene (same cell, other ids): C1 / E1 of the pregate door itself (seat-state/RES/tools/pregate.py auto_ready_after_green).
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { triageInputs, triageCellsFrom } from '../../../cli/land-graph-cli.js';
import {
  applyTriageWithSmartMerge, livePrTriagePolicy, triageKpi, triageRows,
  type TriageAct, type TriageEffects, type TriageRow,
} from '../../../kit/pr-aging/index.js';
import { loadReviewHoldPolicy, openReviewMust, reviewAdmission, type ReviewRecord } from '../../../land-graph/review-hold.js';
import type { IdentityMatch } from '../../../kit/receipt-identity/index.js';
import type { PrInfo } from '../../../land-graph/land-graph.js';
import type { SimWorldScenario } from '../types.js';

const NOW = new Date('2026-12-15T16:22:16Z'); // 12-16 01:22:16 KST — the triage run that readied #46741
const RECEIPT_HOST = 'host-a'; // synthetic receipt host (resource-facts-literals: never a real host name)
const sha = (tag: string, n: number): string => `${tag}${n.toString(16)}`.padEnd(40, '0');

type Row = { readonly id: string; readonly got: string; readonly want: string; readonly ok: boolean };

interface SimPr { info: PrInfo; green: boolean; red?: boolean; reviews: ReviewRecord[]; sameDiff?: boolean }

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-PREGATE-AUTO-READY-RESPECTS-REVIEW-PROOF',
  title: 'The PR triage never readies a draft the pregate door would hold (body/title hold marker) or whose head has an open review must',
  async run(ctx) {
    const pol = livePrTriagePolicy();
    if (!pol) return { ok: false, reason: 'pr-triage policy unreadable', diff: 'graphs/policies/pr-aging.yaml triage:' };
    const holdPolicy = loadReviewHoldPolicy();
    const rows: Row[] = [];
    let n = 46740 + ctx.seed * 100;
    let world = 0;

    const fail = (h: string, at: string, core: boolean, must = 3): ReviewRecord => ({ head: h, verdict: 'fail', reviewer: 'terra', at, security: 0, must,
      proof: { findings: Array.from({ length: must }, (_, i) => ({ text: `authz must ${i + 1}: refresh token accepted for a revoked device`, class: core ? 'core' as const : 'edge' as const })) } });
    const clear = (h: string, at: string): ReviewRecord => ({ head: h, verdict: 'pass', reviewer: 'terra', at, security: 0, must: 0, proof: { findings: [] } });
    const mk = (over: { title?: string; body?: string; green?: boolean; red?: boolean; reviews?: (h: string) => ReviewRecord[] } = {}): SimPr => {
      n += 1;
      const head = sha('e', n);
      return { info: { number: n, head, base: 'main', draft: true, state: 'OPEN', title: over.title ?? `[OP] p0 SIM-${n} — authz door`,
        author: 'HAND-11', files: [`src/auth/door-${n}.ts`], labels: [], body: over.body ?? `칸: SIM-${n}\n\nS — sim change ${n}.` },
      green: over.green ?? true, ...(over.red ? { red: true } : {}), reviews: over.reviews?.(head) ?? [] };
    };

    /** One triage run over these PRs in a fresh universe (receipts on disk · the production reader) — rows, acts, KPI, ready calls. */
    const triage = async (prs: readonly SimPr[], smartMergeUpToDate = false): Promise<{ rows: TriageRow[]; acts: TriageAct[]; readied: number[]; greenDrafts: number }> => {
      const root = join(ctx.universeRoot, `seed-${ctx.seed}`, `w${++world}`);
      const seatRoot = join(root, 'seat'); const stateRoot = join(root, 'state');
      for (const p of prs) {
        if (p.green) {
          const dir = join(seatRoot, 'RES', 'evidence', 'PREGATE-GREEN', `${p.info.number}-${p.info.head.slice(0, 12)}-${RECEIPT_HOST}`);
          mkdirSync(dir, { recursive: true });
          writeFileSync(join(dir, 'receipt.json'), JSON.stringify({ pr: p.info.number, head: p.info.head, host: RECEIPT_HOST, status: 'LIGHT_PASS_NOT_FULL_GATE', steps: [] }));
          writeFileSync(join(dir, 'SUMMARY.json'), JSON.stringify({ status: 'LIGHT_PASS_NOT_FULL_GATE', head: p.info.head }));
        }
        if (p.red) {
          const dir = join(seatRoot, 'RES', 'evidence', 'PREGATE-RED', `${p.info.number}-${p.info.head.slice(0, 12)}-${RECEIPT_HOST}`);
          mkdirSync(dir, { recursive: true });
          writeFileSync(join(dir, 'receipt.json'), JSON.stringify({ pr: p.info.number, head: p.info.head, host: RECEIPT_HOST, status: 'RED', steps: [{ name: 'merge-main', exit: 1 }] }));
        }
      }
      mkdirSync(join(stateRoot, 'land-graph'), { recursive: true });
      writeFileSync(join(stateRoot, 'land-graph', 'ledger.jsonl'), '');
      writeFileSync(join(stateRoot, 'land-graph', 'holds.json'), '{}');
      const byNo = new Map(prs.map(p => [p.info.number, p] as const));
      // the land admission's own judgement (review-hold.ts · live policy) — the same call the live gate makes for the triage (no receipt)
      const reviewMust = (info: PrInfo): string | null => {
        const p = byNo.get(info.number)!;
        return openReviewMust(reviewAdmission({ pr: info.number, head: info.head, title: info.title, labels: info.labels ?? [], files: info.files, landHold: null,
          pregateSecurity: 'unreadable', reviews: p.reviews, waivers: [], now: NOW.getTime(),
          carries: () => (p.sameDiff ? { same: true, via: 'patch-id', patchId: 'sim-own-diff' } : { same: false }) as IdentityMatch }, holdPolicy));
      };
      const { inputs } = await triageInputs({ stateRoot, listPrs: async () => prs.map(p => p.info), headTimes: () => new Map(prs.map(p => [p.info.head, NOW.getTime() - 3_600_000] as const)) },
        { seatRoot, cellOf: triageCellsFrom(null), reviewMust });
      const out = triageRows(inputs, pol, NOW.getTime());
      const readied: number[] = [];
      const fx: TriageEffects = {
        ready: k => { readied.push(k); return { ok: true }; },
        close: () => ({ ok: true }), launchPregate: () => ({ ok: true, pid: 1 }), alive: () => false,
        incidents: () => ({ opened: [], open: 0 }),
        ...(smartMergeUpToDate ? { smartMergeRefresh: () => ({ result: 'up-to-date' as const }) } : {}),
      };
      const r = await applyTriageWithSmartMerge(out, pol, fx, {}, NOW);
      return { rows: out, acts: r.acts, readied, greenDrafts: triageKpi(inputs, pol, NOW.getTime()).green_draft_prs };
    };
    const check = (id: string, got: string, want: string, ok: boolean) => {
      rows.push({ id, got, want, ok });
      ctx.recorder.event('triage.ready-hold', { case: id, got, want, ok });
    };
    const rowOf = (t: { rows: TriageRow[] }, p: SimPr) => t.rows.find(r => r.pr === p.info.number)!;

    // C9 · a body hold marker on line 1 (the #46741 first line) → keep · not readied · not a green draft for the KPI
    {
      const p = mk({ body: '[hold] r1/델타 clear 전 ready 금지\n\n칸: SIM — authz' });
      const t = await triage([p]);
      const r = rowOf(t, p);
      check('C9 body [hold] line', `${r.cls} · ${r.why} · readied ${t.readied.length} · green drafts ${t.greenDrafts}`, 'keep · hold marker · readied 0 · green drafts 0',
        r.cls === 'keep' && r.why.includes('hold marker') && t.readied.length === 0 && t.greenDrafts === 0);
    }
    // C9 · every marker of the door's list binds — body (WIP · draft 유지 · do-not-ready · ready 금지) and title ([hold])
    {
      const ps = [
        mk({ body: '칸: SIM\n\nWIP — the migration half is not pushed yet' }),
        mk({ body: '칸: SIM\n\n리뷰 델타 전까지 draft 유지' }),
        mk({ body: '칸: SIM\n\ndo-not-ready until the r2 delta clears' }),
        mk({ body: '칸: SIM\n\n착지 전 확인 — ready  금지' }),
        mk({ title: '[hold] [OP] p0 SIM authz door' }),
      ];
      const t = await triage(ps);
      const got = ps.map(p => rowOf(t, p).cls);
      check('C9 each marker of the list', `${got.join(',')} · readied ${t.readied.length}`, 'keep ×5 · readied 0', got.every(c => c === 'keep') && t.readied.length === 0);
    }
    // C9 · an open-core FAIL on this head (security4 authz · must 3 · no marker) → keep, named as the open review must
    {
      const p = mk({ reviews: h => [fail(h, '2026-12-15T16:05:00Z', true)] });
      const t = await triage([p]);
      const r = rowOf(t, p);
      check('C9 open-core FAIL on this head', `${r.cls} · ${r.why}`, 'keep · open review must · review fail', r.cls === 'keep' && r.why.includes('open review must') && /review fail/i.test(r.why) && t.readied.length === 0);
    }
    // C9 · the fix head has no verdict while the earlier head's FAIL left core open → keep (awaiting delta) · E1: the delta clear readies it
    {
      const p = mk();
      const h1 = sha('d', p.info.number);
      p.reviews = [fail(h1, '2026-12-15T15:40:00Z', true)];
      const t = await triage([p]);
      const r = rowOf(t, p);
      check('C9 core fix awaiting delta verdict', `${r.cls} · ${r.why}`, 'keep · core fix awaiting delta verdict', r.cls === 'keep' && r.why.includes('core fix awaiting delta verdict') && t.readied.length === 0);
      p.reviews = [fail(h1, '2026-12-15T15:40:00Z', true), clear(p.info.head, '2026-12-15T16:10:00Z')];
      const t2 = await triage([p]);
      check('E1 delta clear on the fix head readies', `${rowOf(t2, p).cls} · readied ${t2.readied.join(',')}`, 'ready · readied', rowOf(t2, p).cls === 'ready' && t2.readied.includes(p.info.number));
    }
    // C9 · smart-merge «up-to-date → ready» of an incident row (merge-conflict RED) holds the same rule
    {
      const held = mk({ green: false, red: true, body: '[hold] r1 clear 전 ready 금지' });
      const free = mk({ green: false, red: true });
      const t = await triage([held, free], true);
      const heldAct = t.acts.find(a => a.pr === held.info.number);
      const freeAct = t.acts.find(a => a.pr === free.info.number);
      check('C9 smart-merge up-to-date · held → refreshed, not readied', `${heldAct?.state} · ${heldAct?.why} | free ${freeAct?.state} · readied ${t.readied.join(',')}`,
        'held refreshed · free readied', heldAct?.state === 'refreshed' && !!heldAct.why.includes('not readied') && freeAct?.state === 'readied'
          && !t.readied.includes(held.info.number) && t.readied.includes(free.info.number));
    }
    // E1 · a normal draft with a clear review, one with no review yet, and a marker past body_chars → readied (the 11-29 rule)
    {
      const reviewed = mk({ reviews: h => [clear(h, '2026-12-15T16:00:00Z')] });
      const none = mk();
      const far = mk({ body: `칸: SIM\n\n${'x'.repeat(pol.readyHold.bodyChars)}\n[hold] past the door's slice` });
      const edgeOnly = mk({ reviews: h => [fail(h, '2026-12-15T16:00:00Z', false, 2)] });
      const t = await triage([reviewed, none, far, edgeOnly]);
      const got = [reviewed, none, far, edgeOnly].map(p => rowOf(t, p).cls);
      check('E1 clear · no review · marker past body_chars · edge-only FAIL → ready', `${got.join(',')} · readied ${t.readied.length}`, 'ready ×4 · readied 4',
        got.every(c => c === 'ready') && t.readied.length === 4);
    }
    // U1 · the #46741 shape end to end: [hold] body ⊕ r1 FAIL core 3 ⊕ GREEN → kept · line removed → still kept (open must) · a clearing
    //      review of a new head (same PR-own diff carry off) → readied
    {
      const p = mk({ body: '[hold] r1/델타 clear 전 ready 금지\n\n칸: WIN-NATIVE-DYNAMIC-APP-PERMISSIONS (sim)', reviews: h => [fail(h, '2026-12-15T16:01:00Z', true)] });
      const t1 = await triage([p]);
      p.info = { ...p.info, body: '칸: WIN-NATIVE-DYNAMIC-APP-PERMISSIONS (sim)' };
      const t2 = await triage([p]);
      const h1 = p.info.head;
      p.info = { ...p.info, head: sha('f', p.info.number) };
      p.reviews = [fail(h1, '2026-12-15T16:01:00Z', true), clear(p.info.head, '2026-12-15T16:20:00Z')];
      const t3 = await triage([p]);
      const a = rowOf(t1, p); const b = rowOf(t2, p); const c = rowOf(t3, p);
      check('U1 #46741 shape: marker → open must → delta clear', `${a.cls} (${a.why.slice(0, 60)}) → ${b.cls} (${b.why.slice(0, 60)}) → ${c.cls} · readied ${t1.readied.length}/${t2.readied.length}/${t3.readied.length}`,
        'keep (marker) → keep (open must) → ready · readied 0/0/1',
        a.cls === 'keep' && a.why.includes('hold marker') && b.cls === 'keep' && b.why.includes('open review must') && c.cls === 'ready'
          && t1.readied.length === 0 && t2.readied.length === 0 && t3.readied.length === 1);
      ctx.recorder.event('triage.ready-hold.u1', { marker: a.why, openMust: b.why, released: c.why });
    }

    const bad = rows.filter(r => !r.ok);
    return bad.length
      ? { ok: false, reason: 'the PR triage readied (or would ready) a draft the pregate door holds', diff: bad.map(r => `${r.id}: got ${r.got} · want ${r.want}`).join('\n') }
      : { ok: true };
  },
}];
