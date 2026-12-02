// kit/hand-ledger — HAND-LEDGER (0.4.2 P1 · 내부 문서 `HAND-CONTRACT` §4):
// Append-only event-sourced hand execution ledger + deterministic replay projection +
// post-commit idempotent effect outbox worker on top of the existing world ledger
// (`resource-ledger/events.jsonl`).
//
// Invariants:
//   1. Append-only: every §1d hand event lands in the world ledger first with (sessionId, turnId, seq).
//   2. Replay equivalence: projecting from scratch over the ledger reproduces the exact live state.
//   3. Receipt truth: judging/landing reads `turn.terminal` (+ disposition, usage, artifacts) — never freeform text.
//   4. Post-commit exactly-once effects: external side effects (mail · bus · card · pr-comment · els-badge)
//      are enqueued ONLY from committed hand events and drained idempotently by `effectId` across restarts.
import {
  readResourceLedger,
  recordHandLedgerEvents,
  resourceLedgerPath,
  type ResourceLedgerEvent,
} from '../../resource-ledger/resource-ledger.js';
import type { HandEventSink } from '../../acp/acp-hand-event-adapter.js';
import { HAND_1D_EVENT_KINDS, type Hand1dEventKind } from '../../acp/codex-hand-event-adapter.js';
import type {
  HandEffectAppliedEvent,
  HandEffectEnqueuedEvent,
  HandEffectKind,
  HandExecutionEvent,
  HandLedgerEvent,
  HandTerminalDisposition,
  HandTerminalStatus,
} from './events.js';

export * from './events.js';

export interface HandTurnReceipt {
  readonly sessionId: string;
  readonly turnId: string;
  readonly hand: string;
  readonly seq: number;
  readonly at: string;
  readonly status: HandTerminalStatus;
  readonly disposition: HandTerminalDisposition;
  readonly failure?: Readonly<Record<string, unknown>>;
  readonly usage?: Readonly<Record<string, unknown>>;
  readonly artifactPointers: readonly string[];
}

export interface HandTurnProjection {
  readonly turnId: string;
  readonly startedAt: string;
  readonly lastSeq: number;
  readonly state: 'running' | HandTerminalStatus;
  readonly disposition: HandTerminalDisposition | 'unknown';
  readonly deltaCount: number;
  readonly toolEvents: number;
  readonly commandOutputs: number;
  readonly planEntries: number;
  readonly openRequests: readonly string[];
  readonly resolvedRequests: readonly string[];
  readonly usage?: Readonly<Record<string, unknown>>;
  readonly receipt: HandTurnReceipt | null;
}

export interface HandSessionProjection {
  readonly sessionId: string;
  readonly hand: string;
  readonly lastSeq: number;
  readonly state: 'open' | 'running' | 'idle' | 'broken';
  readonly activeTurnId: string | null;
  readonly lastDisposition: HandTerminalDisposition | 'unknown';
  readonly updatedAt: string;
  /** DESKTOP-HAND-TAB slice 1: pane-row meta derived from §1d `session.updated` payloads (never invented). */
  readonly host: string;
  readonly title: string;
  readonly unread: number;
  readonly turns: Readonly<Record<string, HandTurnProjection>>;
}

export interface HandEffectRecord {
  readonly effectId: string;
  readonly sessionId: string;
  readonly turnId: string;
  readonly sourceSeq: number;
  readonly effectKind: HandEffectKind;
  readonly payload: Readonly<Record<string, unknown>>;
  readonly enqueuedAt: string;
  readonly status: 'pending' | 'applied' | 'failed';
  readonly appliedAt?: string;
  readonly attempts: number;
  readonly detail?: string;
}

export interface HandLedgerProjection {
  readonly sessions: Readonly<Record<string, HandSessionProjection>>;
  readonly committedSeqs: Readonly<Record<string, readonly number[]>>;
  readonly effects: Readonly<Record<string, HandEffectRecord>>;
}

interface MutableTurn {
  turnId: string;
  startedAt: string;
  lastSeq: number;
  state: 'running' | HandTerminalStatus;
  disposition: HandTerminalDisposition | 'unknown';
  deltaCount: number;
  toolEvents: number;
  commandOutputs: number;
  planEntries: number;
  openRequests: Set<string>;
  resolvedRequests: Set<string>;
  usage?: Readonly<Record<string, unknown>>;
  receipt: HandTurnReceipt | null;
}

interface MutableSession {
  sessionId: string;
  hand: string;
  lastSeq: number;
  state: 'open' | 'running' | 'idle' | 'broken';
  activeTurnId: string | null;
  lastDisposition: HandTerminalDisposition | 'unknown';
  updatedAt: string;
  host: string;
  title: string;
  unread: number;
  turns: Map<string, MutableTurn>;
}

interface MutableEffect {
  effectId: string;
  sessionId: string;
  turnId: string;
  sourceSeq: number;
  effectKind: HandEffectKind;
  payload: Readonly<Record<string, unknown>>;
  enqueuedAt: string;
  status: 'pending' | 'applied' | 'failed';
  appliedAt?: string;
  attempts: number;
  detail?: string;
}

const isRec = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const is1dKind = (k: string): k is Hand1dEventKind => (HAND_1D_EVENT_KINDS as readonly string[]).includes(k);

function extractArtifacts(payload: Readonly<Record<string, unknown>>): string[] {
  const raw = payload.artifactPointers ?? payload.artifacts;
  if (!Array.isArray(raw)) return [];
  return raw.filter((x): x is string => typeof x === 'string' && x.trim().length > 0).map(x => x.trim());
}

/** Deterministic pure replay: folds all hand-ledger events from the world ledger into current session/turn/outbox state. */
export function projectHandLedger(events: readonly ResourceLedgerEvent[]): HandLedgerProjection {
  const sessions = new Map<string, MutableSession>();
  const committedSeqs = new Map<string, Set<number>>();
  const effects = new Map<string, MutableEffect>();

  const ensureSession = (ev: HandExecutionEvent): MutableSession => {
    let s = sessions.get(ev.sessionId);
    if (!s) {
      s = {
        sessionId: ev.sessionId,
        hand: ev.hand,
        lastSeq: 0,
        state: 'open',
        activeTurnId: null,
        lastDisposition: 'unknown',
        updatedAt: ev.at,
        host: '',
        title: '',
        unread: 0,
        turns: new Map(),
      };
      sessions.set(ev.sessionId, s);
    }
    return s;
  };

  const ensureTurn = (s: MutableSession, ev: HandExecutionEvent): MutableTurn => {
    let t = s.turns.get(ev.turnId);
    if (!t) {
      t = {
        turnId: ev.turnId,
        startedAt: ev.at,
        lastSeq: ev.seq,
        state: 'running',
        disposition: 'unknown',
        deltaCount: 0,
        toolEvents: 0,
        commandOutputs: 0,
        planEntries: 0,
        openRequests: new Set(),
        resolvedRequests: new Set(),
        receipt: null,
      };
      s.turns.set(ev.turnId, t);
    }
    return t;
  };

  for (const ev of events) {
    if (ev.event === 'hand-event') {
      const s = ensureSession(ev);
      if (ev.seq > s.lastSeq) s.lastSeq = ev.seq;
      s.updatedAt = ev.at;
      const seqSet = committedSeqs.get(ev.sessionId) ?? new Set<number>();
      seqSet.add(ev.seq);
      committedSeqs.set(ev.sessionId, seqSet);

      if (ev.kind === 'session.updated') {
        // DESKTOP-HAND-TAB slice 1: derive optional metadata if supplied in a session.updated payload.
        // Current runner does not supply these fields; junk/absent values keep the last value.
        const sp = ev.payload;
        if (typeof sp.host === 'string' && sp.host.trim()) s.host = sp.host.trim();
        if (typeof sp.title === 'string' && sp.title.trim()) s.title = sp.title.trim();
        if (typeof sp.unread === 'number' && Number.isFinite(sp.unread) && sp.unread >= 0) s.unread = Math.trunc(sp.unread);
        if (s.state !== 'broken') s.state = s.activeTurnId ? 'running' : 'open';
        continue;
      }

      const t = ensureTurn(s, ev);
      if (ev.seq > t.lastSeq) t.lastSeq = ev.seq;
      const p = ev.payload;

      switch (ev.kind) {
        case 'turn.started':
          s.activeTurnId = ev.turnId;
          s.state = 'running';
          t.state = 'running';
          break;
        case 'message.delta':
          t.deltaCount += 1;
          break;
        case 'tool.updated':
          t.toolEvents += 1;
          break;
        case 'command.output':
          t.commandOutputs += 1;
          break;
        case 'plan.updated':
          if (typeof p.entries === 'number' && Number.isFinite(p.entries)) t.planEntries = p.entries;
          break;
        case 'request.opened': {
          const reqId = String(p.id ?? p.requestId ?? ev.seq);
          t.openRequests.add(reqId);
          break;
        }
        case 'request.resolved': {
          const reqId = String(p.id ?? p.requestId ?? '');
          if (reqId) {
            t.openRequests.delete(reqId);
            t.resolvedRequests.add(reqId);
          }
          break;
        }
        case 'usage.updated':
          t.usage = isRec(p.tokens) ? { ...p.tokens } : isRec(p.context) ? { ...p.context } : { ...p };
          break;
        case 'turn.terminal': {
          const status = p.status as HandTerminalStatus;
          const disposition = p.disposition as HandTerminalDisposition;
          const usage = isRec(p.usage) ? { ...p.usage } : t.usage;
          const failure = isRec(p.failure) ? { ...p.failure } : undefined;
          const artifactPointers = extractArtifacts(p);
          t.state = status;
          t.disposition = disposition;
          if (usage) t.usage = usage;
          t.receipt = {
            sessionId: ev.sessionId,
            turnId: ev.turnId,
            hand: ev.hand,
            seq: ev.seq,
            at: ev.at,
            status,
            disposition,
            ...(failure ? { failure } : {}),
            ...(usage ? { usage } : {}),
            artifactPointers,
          };
          s.lastDisposition = disposition;
          if (s.activeTurnId === ev.turnId) s.activeTurnId = null;
          s.state = disposition === 'broken' ? 'broken' : 'idle';
          break;
        }
      }
      continue;
    }

    if (ev.event === 'hand-effect-enqueued') {
      // Idempotent enqueue: keep the first enqueued record per effectId.
      if (!effects.has(ev.effectId)) {
        effects.set(ev.effectId, {
          effectId: ev.effectId,
          sessionId: ev.sessionId,
          turnId: ev.turnId,
          sourceSeq: ev.sourceSeq,
          effectKind: ev.effectKind,
          payload: { ...ev.payload },
          enqueuedAt: ev.at,
          status: 'pending',
          attempts: 0,
        });
      }
      continue;
    }

    if (ev.event === 'hand-effect-applied') {
      const existing = effects.get(ev.effectId);
      if (!existing) continue;
      existing.attempts += 1;
      // Once applied, never downgrade to failed or pending.
      if (existing.status === 'applied') continue;
      if (ev.status === 'applied') {
        existing.status = 'applied';
        existing.appliedAt = ev.at;
        if (ev.detail !== undefined) existing.detail = ev.detail;
      } else {
        existing.status = 'failed';
        if (ev.detail !== undefined) existing.detail = ev.detail;
      }
    }
  }

  const outSessions: Record<string, HandSessionProjection> = {};
  for (const [sid, s] of [...sessions.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const outTurns: Record<string, HandTurnProjection> = {};
    for (const [tid, t] of [...s.turns.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
      outTurns[tid] = {
        turnId: t.turnId,
        startedAt: t.startedAt,
        lastSeq: t.lastSeq,
        state: t.state,
        disposition: t.disposition,
        deltaCount: t.deltaCount,
        toolEvents: t.toolEvents,
        commandOutputs: t.commandOutputs,
        planEntries: t.planEntries,
        openRequests: [...t.openRequests].sort(),
        resolvedRequests: [...t.resolvedRequests].sort(),
        ...(t.usage ? { usage: t.usage } : {}),
        receipt: t.receipt,
      };
    }
    outSessions[sid] = {
      sessionId: s.sessionId,
      hand: s.hand,
      lastSeq: s.lastSeq,
      state: s.state,
      activeTurnId: s.activeTurnId,
      lastDisposition: s.lastDisposition,
      updatedAt: s.updatedAt,
      host: s.host,
      title: s.title,
      unread: s.unread,
      turns: outTurns,
    };
  }

  const outCommitted: Record<string, readonly number[]> = {};
  for (const [sid, set] of [...committedSeqs.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    outCommitted[sid] = [...set].sort((a, b) => a - b);
  }

  const outEffects: Record<string, HandEffectRecord> = {};
  for (const [eid, e] of [...effects.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    outEffects[eid] = { ...e };
  }

  return { sessions: outSessions, committedSeqs: outCommitted, effects: outEffects };
}

/** Read the authoritative receipt for a turn (ONLY from a committed `turn.terminal` event — never freeform text). */
export function readHandTurnReceipt(
  projection: HandLedgerProjection,
  sessionId: string,
  turnId: string,
): HandTurnReceipt | null {
  return projection.sessions[sessionId]?.turns[turnId]?.receipt ?? null;
}

export interface DerivedHandEffect {
  readonly effectId: string;
  readonly effectKind: HandEffectKind;
  readonly payload: Readonly<Record<string, unknown>>;
}

export interface HandLedgerSinkOptions {
  readonly hand: string;
  readonly sessionId: string;
  readonly turnId: string;
  readonly ledgerPath?: string;
  readonly now?: () => Date;
  /** Optional post-commit effect derivation: called ONLY AFTER the hand-event is durably committed. */
  readonly deriveEffects?: (committed: HandExecutionEvent) => readonly DerivedHandEffect[];
}

export interface HandLedgerSinkHandle {
  /** HandEventSink compatible with AcpHandEventAdapter / CodexHandEventAdapter / ClaudeHandEventAdapter. */
  readonly emit: HandEventSink;
  /** Current monotonic sequence number for this session. */
  readonly lastSeq: () => number;
  /** Current live projection built strictly from committed ledger rows. */
  readonly snapshot: () => HandLedgerProjection;
}

/** Create an append-only HandEventSink backed by the world ledger (`resource-ledger/events.jsonl`).
 *  Continues monotonic seq after restart and commits each `hand-event` BEFORE enqueueing derived effects. */
export function createHandLedgerSink(opts: HandLedgerSinkOptions): HandLedgerSinkHandle {
  const path = opts.ledgerPath ?? resourceLedgerPath();
  const now = opts.now ?? (() => new Date());
  const initialEvents = readResourceLedger(path);
  let seq = projectHandLedger(initialEvents).sessions[opts.sessionId]?.lastSeq ?? 0;

  const emit: HandEventSink = (kind, payload) => {
    if (!is1dKind(kind)) throw new Error(`hand-ledger: unknown §1d event kind «${kind}»`);
    const rec: Record<string, unknown> = isRec(payload) ? { ...payload } : { value: payload };
    const at = now().toISOString();
    seq += 1;
    const eventRow: HandExecutionEvent = {
      event: 'hand-event',
      at,
      seq,
      hand: opts.hand,
      sessionId: opts.sessionId,
      turnId: typeof rec.turnId === 'string' && rec.turnId.trim() ? rec.turnId.trim() : opts.turnId,
      kind,
      payload: rec,
    };
    // Step 1: commit the hand event first (append-only, validated, locked).
    recordHandLedgerEvents([eventRow], path);

    // Step 2: derive & enqueue post-commit effects ONLY after the event is durably committed.
    const derived = opts.deriveEffects?.(eventRow) ?? [];
    if (derived.length > 0) {
      const enqueued: HandEffectEnqueuedEvent[] = derived.map(d => ({
        event: 'hand-effect-enqueued',
        at: now().toISOString(),
        effectId: d.effectId,
        sessionId: eventRow.sessionId,
        turnId: eventRow.turnId,
        sourceSeq: eventRow.seq,
        effectKind: d.effectKind,
        payload: { ...d.payload },
      }));
      recordHandLedgerEvents(enqueued, path);
    }
  };

  return {
    emit,
    lastSeq: () => seq,
    snapshot: () => projectHandLedger(readResourceLedger(path)),
  };
}

export interface DrainHandEffectsResult {
  readonly applied: readonly string[];
  readonly skippedApplied: readonly string[];
  readonly skippedUncommitted: readonly string[];
  readonly failed: readonly { readonly effectId: string; readonly error: string }[];
}

/** Post-commit effect outbox worker: replays the world ledger from disk, skips already-applied effects
 *  and uncommitted sourceSeqs, executes each pending effect once, and durably records `hand-effect-applied`
 *  immediately per effect so a crash/restart never double-executes an applied effect. */
export async function drainHandEffects(input: {
  readonly ledgerPath?: string;
  readonly now?: () => Date;
  readonly execute: (effect: HandEffectRecord) => Promise<{ ok: boolean; detail?: string } | void> | { ok: boolean; detail?: string } | void;
}): Promise<DrainHandEffectsResult> {
  const path = input.ledgerPath ?? resourceLedgerPath();
  const now = input.now ?? (() => new Date());
  const projection = projectHandLedger(readResourceLedger(path));

  const applied: string[] = [];
  const skippedApplied: string[] = [];
  const skippedUncommitted: string[] = [];
  const failed: Array<{ effectId: string; error: string }> = [];

  const ordered = Object.values(projection.effects).sort(
    (a, b) => a.enqueuedAt.localeCompare(b.enqueuedAt) || a.effectId.localeCompare(b.effectId),
  );

  for (const eff of ordered) {
    if (eff.status === 'applied') {
      skippedApplied.push(eff.effectId);
      continue;
    }
    const committed = projection.committedSeqs[eff.sessionId] ?? [];
    if (!committed.includes(eff.sourceSeq)) {
      skippedUncommitted.push(eff.effectId);
      continue;
    }
    try {
      const res = await input.execute(eff);
      if (res && res.ok === false) {
        const detail = res.detail ?? 'executor returned ok=false';
        const failRow: HandEffectAppliedEvent = {
          event: 'hand-effect-applied',
          at: now().toISOString(),
          effectId: eff.effectId,
          sessionId: eff.sessionId,
          turnId: eff.turnId,
          status: 'failed',
          detail,
        };
        recordHandLedgerEvents([failRow], path);
        failed.push({ effectId: eff.effectId, error: detail });
        continue;
      }
      const okRow: HandEffectAppliedEvent = {
        event: 'hand-effect-applied',
        at: now().toISOString(),
        effectId: eff.effectId,
        sessionId: eff.sessionId,
        turnId: eff.turnId,
        status: 'applied',
        ...(res?.detail ? { detail: res.detail } : {}),
      };
      // Commit applied marker immediately after execution so a mid-batch crash never re-runs this effect.
      recordHandLedgerEvents([okRow], path);
      applied.push(eff.effectId);
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      const failRow: HandEffectAppliedEvent = {
        event: 'hand-effect-applied',
        at: now().toISOString(),
        effectId: eff.effectId,
        sessionId: eff.sessionId,
        turnId: eff.turnId,
        status: 'failed',
        detail,
      };
      recordHandLedgerEvents([failRow], path);
      failed.push({ effectId: eff.effectId, error: detail });
    }
  }

  return { applied, skippedApplied, skippedUncommitted, failed };
}

/** Deterministic helper to construct an idempotent effectId from a committed hand event. */
export const handEffectId = (ev: Pick<HandExecutionEvent, 'sessionId' | 'turnId' | 'seq'>, effectKind: HandEffectKind, target: string): string =>
  `${ev.sessionId}:${ev.turnId}:${ev.seq}:${effectKind}:${target}`;

/** Filter raw world-ledger rows down to HandLedgerEvent rows. */
export function handLedgerEventsFrom(events: readonly ResourceLedgerEvent[]): HandLedgerEvent[] {
  return events.filter(
    (e): e is HandLedgerEvent => e.event === 'hand-event' || e.event === 'hand-effect-enqueued' || e.event === 'hand-effect-applied',
  );
}
