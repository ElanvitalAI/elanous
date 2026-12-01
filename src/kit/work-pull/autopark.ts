// kit/work-pull/autopark — WIP-GUARD-AUTOPARK pure judgement (the live reads are autopark-live.ts).
import type { CellWait, WaitReceipt, WaitVerdict } from '../../steward/space/cell-wait.js';

// WIP-GUARD-AUTOPARK (대표 12-01 06:1x «agy 손들이 놀고 있다 · 작업 완료 뒤 다음 배정이 빠르게 안 된다») — a hand whose cell is
// «PR ready ⊕ same-head PREGATE-GREEN receipt» has nothing left to do on it: the land line (TRAIN-MANAGER) or the judge
// (JUDGE-BUTLER) has it. The cell is parked from WIP 1 by itself — no `eln work block --on TRAIN-MANAGER` to remember.
// Facts are LOCAL only (no gh): the cell's evidence `pr:<N>` lines (ledger) · the receipts dir · the verdict files · the
// open-PR snapshot FILE (draft flag · head — never refreshed here) · the local PR ref (~/elanous-hq/latest refs/remotes/pr/N
// — when present it wins over the snapshot head). A cited PR the snapshot does not list (merged · closed · unknown) is
// skipped; a cited draft, red receipt or FAIL verdict keeps the cell active.
export interface ParkPr { readonly number: number; readonly head: string | null; readonly draft: boolean }
export interface ParkFacts {
  readonly receipts: readonly (WaitReceipt & { readonly atMs?: number })[];
  readonly verdicts: readonly WaitVerdict[];
  /** The PR as the local open-PR snapshot file knows it · undefined = not listed (closed · merged · unknown). */
  readonly prOf: (pr: number) => ParkPr | undefined;
  /** The local PR ref head (full sha) · undefined = no ref here. */
  readonly localHeadOf?: (pr: number) => string | undefined;
}
export type ParkWait = Extract<CellWait, 'hold' | 'awaiting-land' | 'awaiting-verdict'>;
export interface AutoPark { readonly pr: number; readonly head12: string; readonly wait: ParkWait; readonly owner: 'TRAIN-MANAGER' | 'JUDGE-BUTLER'; readonly readyAtMs: number | null }

/** The structured `pr:<N>` evidence lines of a cell (the ledger's `evidence add` form · prose «PR #N» never counts). */
export function evidencePrs(evidence: string | undefined): number[] {
  const out: number[] = [];
  for (const m of (evidence ?? '').matchAll(/^pr:(\d+)\s*$/gmu)) { const n = Number(m[1]); if (n > 0 && !out.includes(n)) out.push(n); }
  return out;
}

/** The park owner of a wait: a PASS verdict waits on the land train · a receipt (or HOLD) waits on the judge. */
export const parkOwnerOf = (wait: ParkWait): AutoPark['owner'] => (wait === 'awaiting-land' ? 'TRAIN-MANAGER' : 'JUDGE-BUTLER');

/** Why this cell is parked by its own evidence, or null (owner work left · no ready PR · no green receipt on its head). */
export function autoParkOf(cell: { readonly evidence?: string }, facts: ParkFacts): AutoPark | null {
  const parks: AutoPark[] = [];
  for (const n of evidencePrs(cell.evidence)) {
    const pr = facts.prOf(n);
    if (!pr) continue; // not open per the snapshot (merged · closed · unknown) — the green-triage lanes own merged PRs
    if (pr.draft) return null; // a draft = the owner's own work, never parked
    let local: string | undefined;
    try { local = facts.localHeadOf?.(n); } catch { local = undefined; }
    const head = (local || pr.head || '').toLowerCase();
    if (!/^[0-9a-f]{12,40}$/u.test(head)) return null;
    const head12 = head.slice(0, 12);
    const verdicts = facts.verdicts.filter((v) => v.pr === n && v.head12 === head12);
    const receipts = facts.receipts.filter((r) => r.pr === n && r.head12 === head12);
    const green = receipts.filter((r) => /PASS/.test(r.status));
    const readyAtMs = green.length ? Math.max(...green.map((r) => r.atMs ?? 0)) || null : null;
    // A same-head green receipt is required for every park; any red receipt or FAIL / changes verdict on this head = owner work.
    if (!green.length || receipts.length !== green.length) return null;
    const failing = verdicts.some((v) => !['pass', 'hold'].includes(v.verdict.toLowerCase()));
    if (failing) return null;
    let wait: ParkWait = 'awaiting-verdict';
    if (verdicts.some((v) => v.kind === 'hold' || v.verdict.toLowerCase() === 'hold')) wait = 'hold';
    else if (verdicts.some((v) => v.verdict.toLowerCase() === 'pass')) wait = 'awaiting-land';
    parks.push({ pr: n, head12, wait, owner: parkOwnerOf(wait), readyAtMs });
  }
  return parks[0] ?? null;
}
