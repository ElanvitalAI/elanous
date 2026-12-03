// kit/hand-stall/wait-ledger — HAND-WAIT-LEDGER-BOUND (0.4.3 P0 · 대표 12-01 20:5x · quick-surgery-2355.md Top 3 #2).
//
// S: 12-01 quick-surgery-2355 found three repeat hand stalls caused by waits not bound to ledger facts:
//    ① pregate receipt already in PREGATE-GREEN/RED while the hand waited for a completion notice (HAND-02·05·11·14)
//    ② coordinator reply already in the msg ledger while a remote BLOCKED hand never re-read it (HAND-22 · 25 min)
//    ③ waiting on a «owner» of a cell whose writer was empty or changed on the checklist ledger (HAND-02→HAND-18 · 70 min+)
//    plus remote hands (msb1 · minim5) reporting local NO_WORK while holding WIP cells on the HQ board.
// A: pure verdicts over ledger facts attached to a HandView ({@link resolveLedgerWait} · {@link retargetTextFor}).
//    No I/O, no LLM — every threshold and template comes from graphs/policies/hand-stall.yaml `ledger_bound:`.
import type { HandStallKind } from './index.js';

export interface LedgerReceiptFact {
  readonly pr: number;
  readonly lane: 'green' | 'red';
  readonly id: string;
  readonly head?: string;
  readonly atMs: number;
}

export interface LedgerReplyFact {
  readonly handId?: number;
  readonly blockCell?: string;
  readonly answerId: number;
  readonly by: string;
  readonly closedBy: 'resolved' | 'rejected' | 'replied' | 'direct-reply';
  readonly text: string;
  readonly atMs: number;
}

export interface LedgerCellWhoFact {
  readonly cell: string;
  readonly version?: string;
  readonly status: string;
  readonly owner: string | null;
  readonly writer: string | null;
  readonly awaitedSeat?: string;
}

export interface HandLedgerFacts {
  /** Latest PREGATE-GREEN or PREGATE-RED receipt on disk for a PR this hand waits on. */
  readonly receipt?: LedgerReceiptFact;
  /** Already-arrived answer mail in the HQ msg store for this hand's ✋ / block / question. */
  readonly reply?: LedgerReplyFact;
  /** Live checklist `work who` state for the cell this hand waits on. */
  readonly cellWho?: LedgerCellWhoFact;
  /** Open (yellow) cells this hand holds on the HQ board (beats a remote hand's empty local NO_WORK). */
  readonly heldCells?: readonly string[];
}

export interface LedgerBoundPolicy {
  readonly unblockMin: number;
  readonly pregateLookbackMin: number;
  readonly replyLookbackMin: number;
  readonly remoteIdleRetargetMin: number;
  readonly idleReminderMin: number;
  readonly unblockReceiptGreenText: string;
  readonly unblockReceiptRedText: string;
  readonly unblockReplyText: string;
  readonly unblockCellUnownedText: string;
  readonly unblockCellGreenText: string;
  readonly unblockCellOwnerChangedText: string;
  readonly remoteWipText: string;
}

export type ResolvedLedgerWaitKind = 'pregate-receipt' | 'mail-reply' | 'work-who';

export interface ResolvedLedgerWait {
  readonly kind: ResolvedLedgerWaitKind;
  readonly subkind: string;
  readonly ref: string;
  readonly summary: string;
  readonly unblockText: string;
}

const up = (s: string | null | undefined): string => (s ?? '').trim().toUpperCase();
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {});

/** Parse `ledger_bound:` from graphs/policies/hand-stall.yaml — missing numbers or templates fail loudly. */
export function parseLedgerBoundPolicy(raw: unknown): LedgerBoundPolicy {
  const o = obj(raw);
  const num = (k: string): number => {
    const v = o[k];
    if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) throw new Error(`hand-stall.yaml: ledger_bound.${k} must be a number ≥ 0`);
    return v;
  };
  const str = (k: string): string => {
    const v = o[k];
    if (typeof v !== 'string' || !v.trim()) throw new Error(`hand-stall.yaml: ledger_bound.${k} missing`);
    return v;
  };
  return {
    unblockMin: num('unblock_min'),
    pregateLookbackMin: num('pregate_lookback_min'),
    replyLookbackMin: num('reply_lookback_min'),
    remoteIdleRetargetMin: num('remote_idle_retarget_min'),
    idleReminderMin: num('idle_reminder_min'),
    unblockReceiptGreenText: str('unblock_receipt_green_text'),
    unblockReceiptRedText: str('unblock_receipt_red_text'),
    unblockReplyText: str('unblock_reply_text'),
    unblockCellUnownedText: str('unblock_cell_unowned_text'),
    unblockCellGreenText: str('unblock_cell_green_text'),
    unblockCellOwnerChangedText: str('unblock_cell_owner_changed_text'),
    remoteWipText: str('remote_wip_text'),
  };
}

function renderTemplate(template: string, vars: Readonly<Record<string, string>>): string {
  let out = template;
  for (const [k, v] of Object.entries(vars)) out = out.split(`{${k}}`).join(v);
  return out;
}

function prFromRef(ref: string): number | null {
  const m = /^pr:#?([1-9]\d{2,7})$/iu.exec(ref.trim());
  return m ? Number(m[1]) : null;
}

function prFromText(text: string | undefined): number | null {
  if (!text) return null;
  const pregate = /\bpregate(?:\.py)?\s+#?([1-9]\d{3,7})\b/iu.exec(text);
  if (pregate) return Number(pregate[1]);
  const pr = /\bPR\s*#?([1-9]\d{3,7})\b/iu.exec(text);
  if (pr) return Number(pr[1]);
  const hash = /(?:^|[\s(])#([1-9]\d{3,7})\b/u.exec(text);
  return hash ? Number(hash[1]) : null;
}

/** Extract the PR number a hand is waiting on: structured refs first, screen tail last. */
export function extractAwaitedPr(v: {
  readonly block?: { readonly refs?: readonly string[]; readonly dependsOn?: string; readonly reason?: string };
  readonly hand?: { readonly refs?: readonly string[]; readonly reason?: string };
  readonly screen?: string;
}): number | null {
  for (const ref of [...(v.block?.refs ?? []), ...(v.block?.dependsOn ? [v.block.dependsOn] : []), ...(v.hand?.refs ?? [])]) {
    const n = prFromRef(ref);
    if (n !== null) return n;
  }
  const fromReason = prFromText(v.block?.reason) ?? prFromText(v.hand?.reason);
  if (fromReason !== null) return fromReason;
  if (!v.screen) return null;
  const tail = v.screen.split('\n').filter(l => l.trim().length > 0).slice(-14).join('\n');
  return prFromText(tail);
}

function cellFromRef(ref: string): string | null {
  const m = /^cell:([A-Z0-9][A-Z0-9._-]{1,120})$/iu.exec(ref.trim());
  return m ? m[1]!.toUpperCase() : null;
}

/** Extract the checklist cell and expected seat a hand waits on (structured dependsOn / refs / block first). */
export function extractAwaitedCell(v: {
  readonly block?: { readonly cell: string; readonly on: string; readonly dependsOn?: string; readonly refs?: readonly string[] };
  readonly hand?: { readonly owner: string; readonly refs?: readonly string[] };
}): { readonly cell: string; readonly awaitedSeat?: string } | null {
  if (v.block) {
    const dep = v.block.dependsOn ? cellFromRef(v.block.dependsOn) : null;
    if (dep) return { cell: dep, awaitedSeat: up(v.block.on) };
    const refCells = (v.block.refs ?? []).map(cellFromRef).filter((c): c is string => c !== null);
    const foreign = refCells.find(c => c !== up(v.block!.cell));
    if (foreign) return { cell: foreign, awaitedSeat: up(v.block.on) };
    if (v.block.cell) return { cell: up(v.block.cell), awaitedSeat: up(v.block.on) };
  }
  if (v.hand) {
    for (const r of v.hand.refs ?? []) {
      const c = cellFromRef(r);
      if (c) return { cell: c, awaitedSeat: up(v.hand.owner) };
    }
  }
  return null;
}

const isHandSeat = (seat: string | null | undefined): boolean => {
  const s = up(seat);
  return s.startsWith('HAND-') || s.includes('-H-');
};

/**
 * Pure: check whether ledger facts already resolve this hand's wait.
 * Never touches `working` or `approval` (approval panes never take typed input).
 * Priority: ① arrived reply mail → ② landed pregate receipt → ③ `work who` mismatch (green · unowned · owner-changed).
 */
export function resolveLedgerWait(
  stall: { readonly kind: HandStallKind; readonly sinceMs: number; readonly seat: string },
  ledger: HandLedgerFacts | undefined,
  policy: LedgerBoundPolicy,
): ResolvedLedgerWait | null {
  if (!ledger || stall.kind === 'working' || stall.kind === 'approval') return null;

  // ① Already-arrived answer mail (HAND-22: TC replied, BLOCKED hand never re-read it).
  if (ledger.reply) {
    const r = ledger.reply;
    const excerpt = r.text.replace(/\s+/gu, ' ').trim().slice(0, 220);
    return {
      kind: 'mail-reply',
      subkind: r.closedBy,
      ref: `msg:${r.answerId}`,
      summary: `답 우편 #${r.answerId} 도착(${up(r.by)} · ${r.closedBy})`,
      unblockText: renderTemplate(policy.unblockReplyText, {
        answerId: String(r.answerId),
        by: up(r.by),
        closedBy: r.closedBy,
        excerpt,
      }),
    };
  }

  // ② Already-landed pregate receipt (HAND-02·05·11·14: PREGATE-GREEN/RED on disk while waiting for a notice).
  if (ledger.receipt) {
    const r = ledger.receipt;
    const isGreen = r.lane === 'green';
    return {
      kind: 'pregate-receipt',
      subkind: r.lane,
      ref: `pregate:${r.id}`,
      summary: `PR #${r.pr} PREGATE-${r.lane.toUpperCase()} 영수 이미 존재(${r.id})`,
      unblockText: renderTemplate(isGreen ? policy.unblockReceiptGreenText : policy.unblockReceiptRedText, {
        pr: String(r.pr),
        id: r.id,
        head: r.head ?? '',
      }),
    };
  }

  // ③ Checklist `work who` state of the awaited cell (HAND-02→HAND-18: waited on an unowned cell).
  if (ledger.cellWho) {
    const w = ledger.cellWho;
    const status = w.status.trim().toLowerCase();
    if (status === 'green' || status === 'done') {
      return {
        kind: 'work-who',
        subkind: 'already-green',
        ref: `cell:${w.cell}`,
        summary: `기다리는 칸 ${w.cell} 이미 ${status}`,
        unblockText: renderTemplate(policy.unblockCellGreenText, { cell: w.cell, status }),
      };
    }
    const awaited = up(w.awaitedSeat);
    const owner = up(w.owner);
    const writer = up(w.writer);
    // A waiting hand may remain the recorded writer while it is parked; only another hand is a changed writer.
    const otherWriter = writer && writer !== up(stall.seat) && writer !== awaited ? writer : '';
    const otherHandOwner = !writer && isHandSeat(owner) && owner !== up(stall.seat) && owner !== awaited ? owner : '';
    // HAND-02→HAND-18: waiting on a hand seat when the cell only has a coordinator owner and no writer = unowned by any hand.
    const unownedForAwaited = (!writer && !owner) || (isHandSeat(awaited) && !writer && owner !== awaited);
    if (awaited && (otherWriter || otherHandOwner || unownedForAwaited)) {
      // Another concrete hand took it, or no writer/owner exists: the awaited seat is no longer the actual wait target.
      const actual = otherWriter || otherHandOwner;
      if (actual) {
        return {
          kind: 'work-who',
          subkind: 'owner-changed',
          ref: `cell:${w.cell}`,
          summary: `칸 ${w.cell} 담당 변경(${awaited} → ${actual})`,
          unblockText: renderTemplate(policy.unblockCellOwnerChangedText, {
            cell: w.cell,
            awaited,
            actual,
          }),
        };
      }
      return {
        kind: 'work-who',
        subkind: 'unowned',
        ref: `cell:${w.cell}`,
        summary: `칸 ${w.cell} 주인 비어 있음(기대 ${awaited} · owner=${owner || 'none'} writer=none)`,
        unblockText: renderTemplate(policy.unblockCellUnownedText, {
          cell: w.cell,
          awaited,
          owner: owner || 'none',
          writer: 'none',
        }),
      };
    }
  }

  return null;
}

/** Retarget text for `retarget-hand`: names concrete HQ WIP cells when an idle/NO_WORK hand holds them. */
export function retargetTextFor(
  stall: { readonly kind: HandStallKind; readonly heldCells?: readonly string[] },
  policy: { readonly retargetText: string; readonly ledgerBound: LedgerBoundPolicy },
): string {
  if (stall.kind === 'idle' && stall.heldCells && stall.heldCells.length > 0) {
    return renderTemplate(policy.ledgerBound.remoteWipText, { cells: stall.heldCells.join(', ') });
  }
  return policy.retargetText;
}
