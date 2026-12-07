// loops/idle-wake-escalate — IDLE-WITH-WORK-CLAIM-FOR (Claude OP 11-30 03:4x · ready 16 · idle-with-work 8–10 hands for hours).
//
// S: the idle-with-work trigger (graphs/triggers/idle-with-work-wake.yaml) woke every idle hand, and each hand answered the
//    wake with «WIP 1 · waiting on X · next check 06:10» and slept again: HAND-06 held REL-LOOP-STABLE until a 06:10 wake
//    (2 h 47 m away) and parked a steward hint behind an unanswered conflict mail (#224713 → HAND-STEWARD, no reply) ·
//    other hands deferred twice with no claim. The bottleneck was not «no cells» but «one WIP that waits on someone else
//    ties the whole hand» (OP 11-30 04:0x).
// C: no new loop, no per-agent TypeScript, no second pairing path, and never wipe a waiting hand's context (no hand-release
//    ritual · no worktree removal · no session reset — OP 11-30 04:0x): the steward's ONE claim-for door (kit/work-pull/claim-for
//    · shared wake ledger → `eln work next`) and the block ledger's reply rule (cell-block.ts · block.resolve_on) already exist.
// A: the idle-wake node asks this module per target, before it wakes:
//      WIP + waits on a missing party (an address nobody answers) → the cell alone goes back to the pool (writer / owner
//        cleared by compare-and-set · no ritual), then claim-for
//      WIP + next wake ≥ far_wake_min away / its ask to a steward unanswered ≥ steward_answer_min → WAIT PARK: the cell stays
//        the hand's and gets a park row in cell-blocks.jsonl (waiting-on:<party> · evidence = the hand's ask mail id) — an
//        open park is a wait, so it leaves the WIP-1 count; claim-for gives one more READY cell (active 1 + parked ≤
//        max_parked). When the party answers (reply to that mail · cell:<ID> ref · it touches the cell) the park closes and
//        the cell is the hand's active work again
//      no WIP + woken claim_after_defers times in a row with no claim (or a silent steward) → claim-for
//      WIP waiting on a live party, near wake → the plain wake, as before
//    Every number is the YAML's (`escalate:` on the wake node) · no `escalate:` block = off (the old behaviour).
// 세 얼굴: 관측 = the idle-wake receipt line (claimed · parked · returned · wouldEscalate) ⊕ cell-blocks.jsonl park rows ⊕
//   work-next.jsonl · 판단 근거 = this module's pure rules over the ledger, the seat's wakeup file, the saved fed snapshot's
//   waitingMissing and the msg store · 수복과 인계 = a refused park / return / claim is a skipped row with the door's line (the
//   next window tries again); a read that fails holds nothing (fail-open to the plain wake).
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { ClaimForResult } from '../kit/work-pull/claim-for.js';

export interface IdleEscalatePolicy {
  /** A hand without WIP woken this many times in a row (no claim between) → claim-for instead of another wake. */
  readonly claimAfterDefers: number;
  /** A hand holding WIP whose next scheduled wake is at least this far away → wait park + claim-for. */
  readonly farWakeMin: number;
  /** A hand's request/coord/question mail to a steward unanswered this long → wait park + the steward's claim-for. */
  readonly stewardAnswerMin: number;
  /** Addresses that answer as stewards (their silence counts). */
  readonly stewards: readonly string[];
  /** The claim-for caller (the wake ledger row and the claim mail's sender). */
  readonly claimBy: string;
  /** The awaited seat of a far-wake park when the hand has no unanswered ask (the HQ board). */
  readonly parkOn: string;
  /** Parked (waiting) cells one hand may hold beside its one active cell. */
  readonly maxParked: number;
  /** How far back the hand's unanswered ask (the park evidence) is looked for. */
  readonly askWindowMin: number;
}

const up = (s: string): string => s.trim().toUpperCase();

/** The node input `escalate:` block · null = off (absent or malformed · the plain wake). */
export function readIdleEscalatePolicy(v: unknown): IdleEscalatePolicy | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  const pos = (k: string): number | null => (typeof o[k] === 'number' && Number.isFinite(o[k]) && (o[k] as number) > 0 ? o[k] as number : null);
  const str = (k: string): string | null => (typeof o[k] === 'string' && (o[k] as string).trim() ? up(o[k] as string) : null);
  const defers = pos('claim_after_defers'); const far = pos('far_wake_min'); const steward = pos('steward_answer_min');
  const maxParked = pos('max_parked'); const askWindow = pos('ask_window_min');
  const claimBy = str('claim_by'); const parkOn = str('park_on');
  const stewards = Array.isArray(o.stewards) ? o.stewards.filter((s): s is string => typeof s === 'string' && !!s.trim()).map(up) : null;
  if (defers === null || far === null || steward === null || maxParked === null || askWindow === null || !claimBy || !parkOn || !stewards) return null;
  return { claimAfterDefers: Math.floor(defers), farWakeMin: far, stewardAnswerMin: steward, stewards, claimBy, parkOn, maxParked: Math.floor(maxParked), askWindowMin: askWindow };
}

export interface IdleLedgerLine { readonly targets?: readonly string[]; readonly posted?: readonly string[]; readonly claimed?: readonly string[] }

/** Posted wakes for `seat` in a row, newest first, while it stayed a target and nothing claimed for it. */
export function seatDeferrals(lines: readonly IdleLedgerLine[], seatRaw: string): number {
  const seat = up(seatRaw); let n = 0;
  for (let i = lines.length - 1; i >= 0; i--) {
    const l = lines[i]!;
    if ((l.claimed ?? []).some(s => up(s) === seat)) break;
    if (!(l.targets ?? []).some(s => up(s) === seat)) break;
    if ((l.posted ?? []).some(s => up(s) === seat)) n++;
  }
  return n;
}

export interface MailRow { readonly id: number; readonly sender: string; readonly recipient: string; readonly kind: string | null; readonly createdAt: string; readonly replyTo: number | null }
export interface Ask { readonly id: number; readonly to: string; readonly ageMin: number }

/** Pure: the newest request/coord/question mail from `seat` (to one of `to`, or anyone when null) aged in [minAgeMin,
 *  maxAgeMin) that its recipient has not answered (no later mail from it to the seat with reply_to = that id) · null = none. */
export function unansweredAsk(rows: readonly MailRow[], seatRaw: string, to: readonly string[] | null, minAgeMin: number, maxAgeMin: number, nowMs: number): Ask | null {
  const seat = up(seatRaw); const set = to ? new Set(to.map(up)) : null;
  const age = (r: MailRow): number => nowMs - Date.parse(r.createdAt);
  const asks = rows.filter(r => up(r.sender) === seat && up(r.recipient) !== seat && (!set || set.has(up(r.recipient))) && ['coord', 'request', 'question'].includes(r.kind ?? '')
    && age(r) >= minAgeMin * 60_000 && age(r) < maxAgeMin * 60_000).sort((a, b) => b.id - a.id);
  for (const r of asks) {
    // answered = a reply to this mail reached the hand — from the addressee or the address it forwards to (an old address's ask
    // is answered by its current owner · DSP-RENAME)
    if (rows.some(x => x.replyTo === r.id && up(x.recipient) === seat && up(x.sender) !== seat)) continue;
    return { id: r.id, to: up(r.recipient), ageMin: Math.round(age(r) / 60_000) };
  }
  return null;
}

export type EscalateCause = 'missing-party' | 'far-wake' | 'steward-silent' | 'defers';
export interface EscalateFacts {
  /** Cells the hand holds as active WIP (what `eln work next` answers «continue» for · parked cells excluded). */
  readonly held: readonly string[];
  /** Open parks the hand already holds. */
  readonly parked: number;
  readonly defers: number;
  readonly missing: { readonly party: string; readonly why: string } | null;
  readonly nextWakeMs: number | null;
  /** The hand's unanswered ask to a steward, ≥ steward_answer_min old. */
  readonly stewardSilent: Ask | null;
  /** The hand's newest unanswered ask to anyone inside ask_window_min (a far-wake park's evidence and party). */
  readonly ask: Ask | null;
  readonly nowMs: number;
}
export type EscalateAction = 'return' | 'park' | 'claim';
export interface Escalation {
  readonly cause: EscalateCause;
  /** return = the held cells go to the pool (missing party) · park = they stay, waiting-on `on` · claim = nothing held. */
  readonly action: EscalateAction;
  readonly cells: readonly string[];
  readonly on: string;
  /** The park's evidence mail (the hand's ask) — its reply re-activates the cell. */
  readonly mailId?: number;
  readonly why: string;
}

/** Pure: what to do instead of a plain wake (null = the plain wake). A park past max_parked is refused (`refused`). */
export function idleEscalation(f: EscalateFacts, p: IdleEscalatePolicy): Escalation | { readonly refused: string } | null {
  const farMin = f.nextWakeMs !== null ? Math.round((f.nextWakeMs - f.nowMs) / 60_000) : null;
  const far = farMin !== null && farMin >= p.farWakeMin;
  const hhmm = (ms: number): string => new Date(ms).toISOString().slice(11, 16) + 'Z';
  if (f.missing) {
    const on = up(f.missing.party); const why = `waits on ${on} — ${f.missing.why}`.slice(0, 180);
    return { cause: 'missing-party', action: f.held.length ? 'return' : 'claim', cells: [...f.held], on, why };
  }
  const reason: { cause: EscalateCause; on: string; mailId?: number; why: string } | null =
    f.stewardSilent ? { cause: 'steward-silent', on: f.stewardSilent.to, mailId: f.stewardSilent.id, why: `mail #${f.stewardSilent.id} to ${f.stewardSilent.to} unanswered ${f.stewardSilent.ageMin} min (≥ ${p.stewardAnswerMin})` }
    : far ? { cause: 'far-wake', on: f.ask?.to ?? p.parkOn, ...(f.ask ? { mailId: f.ask.id } : {}),
      why: `next wake ${hhmm(f.nextWakeMs!)} is ${farMin} min away (≥ ${p.farWakeMin})${f.ask ? ` · waiting on ${f.ask.to} #${f.ask.id}` : ''}` }
    : null;
  if (f.held.length) {
    if (!reason) return null; // waiting on a live party, near wake → the plain wake
    if (f.parked + f.held.length > p.maxParked) return { refused: `${reason.cause}: parked ${f.parked} + ${f.held.length} > max_parked ${p.maxParked}` };
    return { ...reason, action: 'park', cells: [...f.held] };
  }
  if (reason) return { ...reason, action: 'claim', cells: [] };
  if (f.defers >= p.claimAfterDefers) return { cause: 'defers', action: 'claim', cells: [], on: '', why: `${f.defers} wakes in a row without a claim (≥ ${p.claimAfterDefers})` };
  return null;
}

/** The claim mail body (the hand's tab opens a turn on it). */
export function claimedLine(seat: string, cell: string, e: Escalation): string {
  const held = e.cells.join(', ');
  const tail = e.action === 'park' ? ` · ${held} 는 네 칸 그대로 waiting-on:${e.on}${e.mailId !== undefined ? ` (#${e.mailId})` : ''} 로 주차 — ${e.on} 가 답하면 다시 활성`
    : e.action === 'return' ? ` · ${held} 는 답할 수 없는 ${e.on} 을 기다려 풀로 돌림(작업트리·세션은 그대로)` : '';
  return `${up(seat)}: ${cell} 를 네 이름으로 잡았다(claim-for · ${e.cause}: ${e.why}${tail}). 지금 시작: eln release checklist evidence ${cell} --json · 못 하면 eln work block ${cell} --on <seat> 뒤 eln work next`;
}

/** One wait-park row (cell-blocks.jsonl · op block · park true): the hand keeps the cell (no owner/writer swap). */
export function parkRow(input: { version: string; cell: string; seat: string; on: string; mailId?: number; reason: string; atMs: number }): import('../steward/space/cell-block.js').CellBlockRow {
  return { op: 'block', at: new Date(input.atMs).toISOString(), version: input.version, cell: input.cell, by: up(input.seat), on: up(input.on),
    reason: input.reason.slice(0, 200), park: true, ...(input.mailId !== undefined ? { mailId: input.mailId } : {}) };
}

/** What the idle-wake node needs to escalate (live = {@link liveIdleEscalateDeps}). */
export interface IdleEscalateDeps {
  /** Active WIP (an open park is a wait — not here). */
  heldWip(seat: string): readonly string[];
  /** Open parks the hand holds (still waiting). */
  parkedCount(seat: string): number;
  waitingMissing(seat: string): { party: string; why: string } | null;
  nextWakeMs(seat: string, nowMs: number): number | null;
  /** The hand's mail and the replies to it since `sinceMs` (msg store · read-only). */
  mailRows(seat: string, sinceMs: number): readonly MailRow[];
  park(seat: string, cell: string, on: string, mailId: number | undefined, reason: string, nowMs: number): { ok: boolean; line: string };
  /** The cell alone back to the pool (compare-and-set · no ritual). */
  giveBack(seat: string, cell: string, reason: string): { ok: boolean; line: string };
  claimFor(seat: string, by: string, nowMs: number): ClaimForResult;
  postClaimed(seat: string, cell: string, body: string, by: string): number;
  wakeClaimed(seat: string, mailId: number, by: string): Promise<string>;
}

/** The seat's next scheduled wake: the earliest future `dueAt` in its newest wakeup file (seat-state/<SEAT>/wakeups/). */
export function nextWakeFromDir(dir: string, nowMs: number): number | null {
  try {
    if (!existsSync(dir)) return null;
    const files = readdirSync(dir).filter(f => f.endsWith('.json')).map(f => ({ f, m: statSync(join(dir, f)).mtimeMs })).sort((a, b) => b.m - a.m);
    if (!files.length) return null;
    const rows = JSON.parse(readFileSync(join(dir, files[0]!.f), 'utf8')) as Array<{ dueAt?: unknown }>;
    const due = (Array.isArray(rows) ? rows : []).map(r => r.dueAt).filter((d): d is number => typeof d === 'number' && d > nowMs);
    return due.length ? Math.min(...due) : null;
  } catch { return null; }
}

/** Live reads and doors. `seatState` = the HQ seat-state root (the node's {seatState}). */
export function liveIdleEscalateDeps(seatState: string): IdleEscalateDeps {
  type Wv = typeof import('../release-loop/working-version.js');
  const version = (): string => (require('../release-loop/working-version.js') as Wv).liveWorkingVersion().version;
  const blocksFile = (): string => {
    const { cellBlocksPath } = require('../steward/space/cell-block.js') as typeof import('../steward/space/cell-block.js');
    const { effectiveInstanceRoot } = require('../instance/resolve.js') as typeof import('../instance/resolve.js');
    return cellBlocksPath(effectiveInstanceRoot());
  };
  return {
    heldWip(seat) {
      try {
        const { liveSeatWip } = require('../kit/work-pull/seat-wip-live.js') as typeof import('../kit/work-pull/seat-wip-live.js');
        const w = liveSeatWip(seat, '-', version());
        return [...new Set([...w.heldActive, ...w.activePrCells])].sort();
      } catch { return []; }
    },
    parkedCount(seat) {
      try {
        const cb = require('../steward/space/cell-block.js') as typeof import('../steward/space/cell-block.js');
        const { liveWorkNextContext } = require('../kit/work-pull/board-walk-live.js') as typeof import('../kit/work-pull/board-walk-live.js');
        const v = version(); const now = Date.now(); const ctx = liveWorkNextContext(now);
        let n = 0;
        for (const [cell, b] of cb.openBlocks(cb.readCellBlockRows(blocksFile()), v)) {
          if (!(b as { park?: boolean }).park || up(b.by) !== up(seat)) continue;
          const c = ctx.cells(v).find(x => x.id === cell) ?? { id: cell };
          if (ctx.blocks(v).stateOf(c, up(seat), now) === 'blocked') n += 1;
        }
        return n;
      } catch { return 0; }
    },
    waitingMissing(seat) {
      try {
        const { snapshotDir } = require('../fed-observe/fed-observe-cli.js') as typeof import('../fed-observe/fed-observe-cli.js');
        const file = join(snapshotDir(), 'latest.json');
        if (Date.now() - statSync(file).mtimeMs > 60 * 60_000) return null; // 출처: a snapshot older than an hour is no wait fact
        const snap = JSON.parse(readFileSync(file, 'utf8')) as { waitingMissing?: Array<{ waiter?: string; party?: string; why?: string }> };
        const w = (snap.waitingMissing ?? []).find(x => typeof x.waiter === 'string' && up(x.waiter) === up(seat) && typeof x.party === 'string');
        return w ? { party: w.party!, why: String(w.why ?? '') } : null;
      } catch { return null; }
    },
    nextWakeMs: (seat, nowMs) => nextWakeFromDir(join(seatState, up(seat), 'wakeups'), nowMs),
    mailRows(seat, sinceMs) {
      try {
        const { openMsgStoreReadOnly } = require('../msg/msg-store.js') as typeof import('../msg/msg-store.js');
        const store = openMsgStoreReadOnly();
        try {
          return (store.db.query(`SELECT id, sender, recipient, kind, created_at, reply_to FROM msg_messages WHERE created_at >= ? AND (sender = ? OR recipient = ?)`)
            .all(new Date(sinceMs).toISOString(), up(seat), up(seat)) as Array<{ id: number; sender: string; recipient: string; kind: string | null; created_at: string; reply_to: number | null }>)
            .map(r => ({ id: r.id, sender: r.sender, recipient: r.recipient, kind: r.kind, createdAt: r.created_at, replyTo: r.reply_to }));
        } finally { store.close(); }
      } catch { return []; }
    },
    park(seat, cell, on, mailId, reason, nowMs) {
      try {
        const file = blocksFile();
        const { withCellBlockLedger } = require('../kit/work-pull/block-close.js') as typeof import('../kit/work-pull/block-close.js');
        withCellBlockLedger(file, (append) => append(parkRow({
          version: version(), cell, seat, on, ...(mailId !== undefined ? { mailId } : {}), reason, atMs: nowMs,
        })));
        return { ok: true, line: `parked ${cell} waiting-on:${up(on)}${mailId !== undefined ? ` #${mailId}` : ''}` };
      } catch (error) { return { ok: false, line: `park write failed: ${(error instanceof Error ? error.message : String(error)).slice(0, 120)}` }; }
    },
    giveBack(seat, cell, reason) {
      try {
        const cl = require('../release-loop/checklist.js') as typeof import('../release-loop/checklist.js');
        const v = version(); const s = up(seat);
        const item = cl.listChecklist(v).items.find(i => i.id === cell);
        if (!item) return { ok: false, line: `${cell}: not on ${v}` };
        const by = 'IDLE-WAKE';
        if (item.writer?.seat && up(item.writer.seat) === s)
          return cl.setWriterIf(v, cell, { expectedOwner: item.owner ?? null, expectedWriter: item.writer.seat, to: null, actor: by, reason }).outcome === 'swapped'
            ? { ok: true, line: `${cell} writer ${s} → none (pool)` } : { ok: false, line: `${cell}: writer changed under us` };
        if (up((item.owner ?? '').split('/')[0] ?? '') === s)
          return cl.swapOwnerIf(v, cell, { expectedOwner: item.owner!, to: null, actor: by, reason }).outcome === 'swapped'
            ? { ok: true, line: `${cell} owner ${s} → none (pool)` } : { ok: false, line: `${cell}: owner changed under us` };
        return { ok: false, line: `${cell}: no longer ${s}'s` };
      } catch (error) { return { ok: false, line: `give back failed: ${(error instanceof Error ? error.message : String(error)).slice(0, 120)}` }; }
    },
    claimFor(seat, by, nowMs) {
      const { claimForHandLive } = require('../kit/work-pull/claim-for-live.js') as typeof import('../kit/work-pull/claim-for-live.js');
      return claimForHandLive(seat, { by, nowMs });
    },
    postClaimed(seat, cell, body, by) {
      const { openMsgStore } = require('../msg/msg-store.js') as typeof import('../msg/msg-store.js');
      const store = openMsgStore();
      try { return store.post({ from: by, to: up(seat), kind: 'coord', body, refs: [`cell:${cell}`, 'idle-wake-claim'], door: 'idle-wake:claim-for' }).id; } finally { store.close(); }
    },
    wakeClaimed: async (seat, mailId, by) => (require('../kit/work-pull/claim-for-live.js') as typeof import('../kit/work-pull/claim-for-live.js')).wakeClaimedHand(seat, mailId, by),
  };
}
