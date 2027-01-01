// GOAL-FAIL-STRUCT-B27946AC1F99AD8AB003-3213-PROOF — cell FAIL-STRUCT-B27946AC1F99AD8AB003-3213 (x3 «held»).
// An explicit hold (review-hold.ts:600, cls:'held') is an administrative stop: «never auto-readied or landed; remove the
// mark to release» — an OP/DIRECTOR command, not a defect RECOVERY can fix. But codeOf counted it as a refusal code
// (refusals.ts:91 skipped landed/state-merged/state-closed only), so 22 held rows over 19 held PRs topped the window
// ranking, classify('held') → unknown → fail-repair, and TRAIN-MANAGER re-minted «held» into failure-inbox every 60 min
// tick — x3 while nothing RECOVERY-side could ever close it. The repair: 'held' joins the non-refusal skip set (one line).
// C1: a decision row cls:'held' yields no code, no remedy, no escalation — the mint chain is dead at its head.
// E1: against the pre-repair codeOf (copy of the skip line without 'held'), the same rows mint the exact «held» code
// the incident grew from — the defect is proven to exist, and to be gone after the fix.
// U1: landed / state-merged / state-closed skips and a genuine review-fail refusal are untouched — the ratchet is NOT weakened.
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { parseTrainSituations } from '../../../land-graph/train/adapt.js';
import { codeOf, superviseRefusals, type Row } from '../../../land-graph/train/refusals.js';
import type { SimWorldScenario } from '../types.js';

const ROOT = resolve(import.meta.dir, '../../../..');
const SIT = parseTrainSituations(readFileSync(join(ROOT, 'graphs/land/train-situations.yaml'), 'utf8'));
const T = SIT.refusals!;
const NOW = Date.UTC(2026, 11, 24, 12, 0, 0);
const MIN = 60_000;
const UP: Record<string, string> = { 'TRAIN-MANAGER': 'COS', COS: 'OP', OP: 'CROWN' };
const upOf = (id: string) => UP[id] ?? null;

/** The exact shape the mint grew from: 22 decision rows across 19 held PRs (evidence from the cell body). */
function heldRows(n: number, prs: number, atMs: number): Row[] {
  return Array.from({ length: n }, (_, i) => ({
    at: new Date(atMs + i * MIN).toISOString(),
    pr: 50000 + (i % prs),
    head: `h${i % prs}`,
    event: 'decision',
    action: 'hold',
    cls: 'held',
    why: `held (land-hold by OP) — explicit hold, never auto-readied or landed; remove the mark to release`,
  }));
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FAIL-STRUCT-B27946AC1F99AD8AB003-3213-PROOF',
  title: 'An explicit hold is an administrative stop, not a fixable refusal: no code, no remedy, no re-mint; real refusals still count',
  async run(ctx) {
    const rows = heldRows(22, 19, NOW - 60 * MIN);
    // C1 — the shipped codeOf: held is skipped → no code at the head of the mint chain.
    const codes = rows.map(r => codeOf(r, T)).filter(Boolean);
    ctx.recorder.event('held-3213.codeOf', { total: rows.length, nonNullCodes: codes.length });
    const c1 = codes.length === 0;
    if (!c1) return { ok: false, reason: `C1 shipped codeOf still minted codes from held rows: ${JSON.stringify(codes.slice(0, 3))}`, diff: JSON.stringify(codes.slice(0, 5)) };

    // C1 — the whole supervise chain: no remedy, no escalation, nothing to submit to failure-inbox.
    const sup = superviseRefusals({ rows, history: [], t: T, nowMs: NOW, accountable: 'TRAIN-MANAGER', upOf });
    ctx.recorder.event('held-3213.supervise', { remedies: sup.remedies.map(r => [r.code, r.to]), acts: sup.acts.map(a => [a.act, a.to]) });
    const c1Chain = sup.remedies.length === 0 && sup.acts.length === 0;
    if (!c1Chain) return { ok: false, reason: `C1 superviseRefusals produced output for held rows: ${JSON.stringify({ remedies: sup.remedies, acts: sup.acts })}`, diff: JSON.stringify(sup) };

    // E1 — mutation proof against the pre-repair skip line: the same rows mint 'held' again (the x3 defect exists).
    const preRepair = (row: Row): { code: string; host: string | null } | null => {
      if (typeof row.event !== 'string') throw new Error('preRepair requires a string event');
      const cls = typeof row.cls === 'string' ? row.cls : '';
      if (row.event === 'decision' && !cls) return null;
      if (cls === 'landed' || cls === 'state-merged' || cls === 'state-closed') return null; // ← 'held' absent: pre-repair
      const event = typeof row.event === 'string' ? row.event : '';
      return { code: cls || event, host: null };
    };
    let invalidEventRejected = false;
    try { preRepair({ event: 7 }); } catch (error) {
      invalidEventRejected = error instanceof Error && error.message === 'preRepair requires a string event';
    }
    if (!invalidEventRejected) return { ok: false, reason: 'E1 non-string event was not rejected', diff: 'expected a string-event error' };
    const e1codes = rows.map(r => preRepair(r)).filter(Boolean);
    ctx.recorder.event('held-3213.e1', { preRepairNonNull: e1codes.length, sample: e1codes[0] ?? null });
    const e1 = e1codes.length === rows.length && (e1codes[0] as { code: string } | undefined)?.code === 'held';
    if (!e1) return { ok: false, reason: `E1 pre-repair codeOf did not reproduce the held mint: ${e1codes.length}/${rows.length}`, diff: JSON.stringify(e1codes.slice(0, 3)) };

    // U1 — the skip does not weaken the refusal ratchet: terminal states stay skipped, real refusals still count.
    const u1 = codeOf({ event: 'train.intake-skip', why: 'state MERGED' } as Row, T) === null
      && codeOf({ event: 'train.intake-skip', why: 'state CLOSED' } as Row, T) === null
      && codeOf({ event: 'decision', action: 'wait', cls: 'state-merged' } as Row, T) === null
      && codeOf({ event: 'decision', action: 'wait', cls: 'review-fail' } as Row, T) !== null;
    ctx.recorder.event('held-3213.u1', { terminalSkipped: u1 });
    if (!u1) return { ok: false, reason: 'U1 the held skip changed the landed/state-merged/state-closed or review-fail behavior', diff: 'ratchet weakened' };

    return { ok: true };
  },
}];
