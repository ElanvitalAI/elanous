// NEXUS · elan signals — an Elan posts a signal on the shared board · the receptor (owner) answers it · subscribers hear it
// (LOOP-V5-RECEPTOR-AUTOWIRE · 대표 12-02 21:5x «기존 감독자들에게 신호 · 서로 조정» · FEDERATION-SHARED-STATE «메시지는 깨우기만»).
//
// No new ledger (Occam): the board is the incident kit on the shared case ledger (kit/incident · kit/case-ledger) in its own domain
// `elan-signals` (<stateRoot>/cases/elan-signals.jsonl). One signal = one incident row: one named owner · a clock · the ladder
// (an owner that never answers climbs the incident ladder like every incident) · the opening mail to the owner is the
// wake-up (the fact is the row) · subscribers get one bus line each (the liaison fan-out port). The answer = a note row with the
// receptor's verb ⊕ resolve. The signal's own facts (kind · elan · parent · subscribers · guide version) ride the case meta.
//
// Receivers are never written by the elan: `post` resolves them from the world model the nexus serves (./store.ts · ./model.ts).
// A kind with no owner → the signal is HELD (row kept · no owner mail) ⊕ one first-class incident `comm-gap:<kind>` to the
// world's coordinator (merged per kind) · `repostHeld` re-posts held signals once the guide has an owner again (zero lost).
//
// 세 얼굴: 관측 = `eln signal ls [--owner X] [--state open|held|answered]` ⊕ <stateRoot>/cases/elan-signals.jsonl ⊕ the receptor
//          line in every loop agent's situation tail / 판단 근거 = the world model (owner · subscribers · basis) ⊕ kit/incident
//          policy.yaml (clock · ladder) / 수복과 인계 = no answer → the incident ladder · no owner → comm-gap → held → repost.
import { noteCase } from '../../../kit/case-ledger/index.js';
import { raise, readIncidents, resolve, type Incident, type IncidentIo } from '../../../kit/incident/index.js';
import { RESPONSE_OF, commGapKey, isSignalKind, resolveSignal, type Receptor, type SignalKind, type WorldModel } from './model.js';

export const SIGNAL_DOMAIN = 'elan-signals';
/** Kinds whose owner must act within the clock (mail kind request) · result.done only informs. */
const ACTION_REQUIRED: ReadonlySet<SignalKind> = new Set(['need.resource', 'need.capacity', 'health.stall', 'pr.ready', 'evidence.ready', 'proposal.over-cap']);

export interface SignalMeta {
  readonly kind: SignalKind; readonly elan: string; readonly parent: string | null; readonly subscribers: readonly string[];
  readonly basis: string; readonly guideVersion: number | null; readonly held: boolean;
}
export interface SignalResponse { readonly verb: string; readonly by: string; readonly detail: string; readonly at: string }
export interface SignalRow {
  readonly key: string; readonly kind: SignalKind; readonly elan: string; readonly owner: string; readonly subscribers: readonly string[];
  readonly state: 'open' | 'held' | 'answered'; readonly detail: string; readonly at: string; readonly guideVersion: number | null;
  readonly basis: string; readonly response: SignalResponse | null; readonly step: number;
}
export interface ElanSignalInput {
  readonly kind: SignalKind;
  /** The elan instance raising it (its address · `[A-Za-z][A-Za-z0-9._:-]*`). */
  readonly elan: string;
  readonly detail: string;
  readonly parent?: string | null;
  /** Idempotency: the same kind ⊕ elan ⊕ ref while open = the same signal (merged). Default = the minute stamp. */
  readonly ref?: string;
  readonly severity?: string;
}
export interface PostResult {
  readonly key: string;
  readonly outcome: 'posted' | 'merged' | 'held' | 'refused';
  readonly receptor: Receptor;
  readonly error?: string;
  /** Held: the comm-gap incident outcome (opened · merged). */
  readonly gap?: 'opened' | 'merged' | 'refused';
}

export const signalKey = (kind: SignalKind, elan: string, ref: string): string => `sig:${kind}:${elan}:${ref}`;

export interface SignalBoardIo {
  /** The signal board io (domain elan-signals) — its notify is the owner wake-up · its fanout reaches the subscribers. */
  readonly board: IncidentIo;
  /** The incident io for comm-gap incidents (the shared incident domain). */
  readonly incidents: IncidentIo;
  /** Subscriber lines (one per subscriber · bus) — called on open and on answer. Fail-soft. */
  readonly hear?: (to: string, line: { body: string; key: string; refs: readonly string[] }) => void;
}

const toRow = (i: Incident): SignalRow | null => {
  const s = (i.meta as unknown as { signal?: SignalMeta }).signal;
  const r = (i.meta as unknown as { response?: SignalResponse }).response ?? null;
  if (!s || !isSignalKind(s.kind)) return null;
  return { key: i.key, kind: s.kind, elan: s.elan, owner: i.owner, subscribers: s.subscribers, detail: i.meta.detail, at: i.detectedAt,
    state: i.state === 'resolved' ? 'answered' : s.held ? 'held' : 'open', guideVersion: s.guideVersion, basis: s.basis, response: r, step: i.meta.step };
};

/** Every signal on the board (latest episode per key). */
export function listSignals(io: Pick<SignalBoardIo, 'board'>, f: { owner?: string; state?: SignalRow['state']; kind?: SignalKind; elan?: string } = {}): SignalRow[] {
  return readIncidents(io.board).map(toRow).filter((r): r is SignalRow => !!r)
    .filter(r => (!f.owner || r.owner === f.owner) && (!f.state || r.state === f.state) && (!f.kind || r.kind === f.kind) && (!f.elan || r.elan === f.elan));
}

/** A receptor's inbox: open signals it owns ⊕ open signals it hears (subscriber) — what a supervisor tick reads. */
export function receptorInbox(io: Pick<SignalBoardIo, 'board'>, address: string, kinds?: readonly SignalKind[]): { owns: SignalRow[]; hears: SignalRow[] } {
  const open = listSignals(io, { state: 'open' }).filter(r => !kinds || kinds.includes(r.kind));
  return { owns: open.filter(r => r.owner === address), hears: open.filter(r => r.owner !== address && r.subscribers.includes(address)) };
}

/** Post one signal: resolve the receiver from the model → open the board row (wake mail to owner · lines to subscribers) ·
 *  no owner → held ⊕ comm-gap incident. */
export function postSignal(io: SignalBoardIo, model: WorldModel, guideVersion: number | null, input: ElanSignalInput, now: Date): PostResult {
  const receptor = resolveSignal(model, input.kind, { parent: input.parent ?? null });
  const ref = input.ref?.trim() || now.toISOString().slice(0, 16).replace(/[-:T]/gu, '');
  const key = signalKey(input.kind, input.elan, ref);
  const refused = (error: string): PostResult => ({ key, outcome: 'refused', receptor, error });
  if (!input.detail.trim()) return refused('detail required');
  const held = !receptor.owner;
  const owner = receptor.owner ?? model.coordinator;
  const signal: SignalMeta = { kind: input.kind, elan: input.elan, parent: input.parent ?? null, subscribers: held ? [] : receptor.subscribers,
    basis: receptor.basis, guideVersion, held };
  // A held signal sends no owner mail (nobody owns it) — the comm-gap incident below is the one notice.
  const board: IncidentIo = held ? { ...io.board, notify: undefined, fanout: undefined } : { ...io.board, fanout: undefined };
  const r = raise(board, { key, owner, by: input.elan, severity: input.severity, detail: `[${input.kind}${held ? ' · held' : ''}] ${input.detail}`,
    why: held ? `held — ${receptor.gap?.why ?? 'no owner'}` : `owner ${owner} (${receptor.basis})${receptor.rerouted ? ` · ${receptor.rerouted.why}` : ''}`,
    refs: [`signal:${input.kind}`, `elan:${input.elan}`], actionRequired: !held && ACTION_REQUIRED.has(input.kind) }, now);
  if (r.outcome === 'refused' || !r.incident) return refused(r.error ?? 'board write failed');
  if (r.outcome === 'merged') return { key, outcome: 'merged', receptor };
  noteCase(io.board.stateRoot, io.board.domain ?? SIGNAL_DOMAIN, key, { by: input.elan, why: 'signal facts', meta: { signal } }, now);
  if (held) {
    const g = raise(io.incidents, { key: commGapKey(input.kind), owner: model.coordinator, by: input.elan, severity: 'P1',
      detail: `엘란 신호 ${input.kind} 에 주인이 없다(커뮤니케이션 구멍) — ${receptor.gap?.why ?? ''} · 신호 ${key} 보류(held) · 조직(R&R A)을 고치면 다음 깨움에 다시 보낸다`,
      why: 'comm-gap: world guide has no owner for this signal kind', refs: [`signal:${input.kind}`], actionRequired: true }, now);
    return { key, outcome: 'held', receptor, gap: g.outcome === 'opened' ? 'opened' : g.outcome === 'refused' ? 'refused' : 'merged' };
  }
  for (const to of signal.subscribers) try {
    io.hear?.(to, { body: `[엘란 신호 ${input.kind} · ${input.elan} → 주인 ${owner}] ${input.detail.slice(0, 240)} · 구독 ${to}`, key: `elan-signal:${key}:open:${to}`, refs: [`incident:${key}`, `seat:${to}`, `seat:${owner}`] });
  } catch { /* one subscriber fails alone */ }
  return { key, outcome: 'posted', receptor };
}

/** The receptor answers: verb must be one of the kind's response verbs · `by` must be the owner (or the ladder holder). */
export function respondSignal(io: SignalBoardIo, key: string, a: { by: string; verb: string; detail: string }, now: Date): { row: SignalRow | null; error?: string } {
  const cur = listSignals(io).find(r => r.key === key);
  if (!cur) return { row: null, error: `no signal ${key}` };
  if (cur.state === 'answered') return { row: cur, error: 'already answered' };
  const inc = readIncidents(io.board).find(i => i.key === key)!;
  if (a.by !== cur.owner && a.by !== inc.meta.holder) return { row: null, error: `only the owner ${cur.owner} (or ladder holder ${inc.meta.holder}) answers` };
  const verbs = RESPONSE_OF[cur.kind];
  if (!verbs.includes(a.verb)) return { row: null, error: `verb ${a.verb} is not a response of ${cur.kind} (${verbs.join('|')})` };
  const response: SignalResponse = { verb: a.verb, by: a.by, detail: a.detail, at: now.toISOString() };
  noteCase(io.board.stateRoot, io.board.domain ?? SIGNAL_DOMAIN, key, { by: a.by, why: `response ${a.verb}`, meta: { response } }, now);
  const done = resolve({ ...io.board, fanout: undefined }, key, { by: a.by, why: `${a.verb}: ${a.detail}`.slice(0, 280) }, now);
  if (!done) return { row: null, error: 'resolve failed (board busy)' };
  for (const to of cur.subscribers) try {
    io.hear?.(to, { body: `[엘란 신호 ${cur.kind} 답 ${a.verb} · ${a.by}] ${a.detail.slice(0, 200)}`, key: `elan-signal:${key}:answer:${to}`, refs: [`incident:${key}`, `seat:${to}`] });
  } catch { /* fail-soft */ }
  return { row: listSignals(io).find(r => r.key === key) ?? null };
}

/** Held signals whose kind now has an owner → resolve the held row («re-posted») and post it again under the new owner. The
 *  comm-gap incident of a kind with no held signal left is resolved. Already-posted (non-held) rows keep their owner. */
export function repostHeld(io: SignalBoardIo, model: WorldModel, guideVersion: number | null, now: Date, by: string): { reposted: string[]; stillHeld: string[]; gapsClosed: string[] } {
  const reposted: string[] = []; const stillHeld: string[] = []; const gapsClosed: string[] = [];
  for (const h of listSignals(io, { state: 'held' })) {
    const rc = resolveSignal(model, h.kind);
    if (!rc.owner) { stillHeld.push(h.key); continue; }
    const inc = readIncidents(io.board).find(i => i.key === h.key);
    const parent = (inc?.meta as unknown as { signal?: SignalMeta } | undefined)?.signal?.parent ?? null;
    resolve({ ...io.board, fanout: undefined }, h.key, { by, why: `re-posted: owner now ${rc.owner} (guide v${guideVersion ?? '?'})` }, now);
    const p = postSignal(io, model, guideVersion, { kind: h.kind, elan: h.elan, parent, detail: h.detail.replace(/^\[[^\]]*\]\s*/u, ''), ref: `${h.key.split(':').pop()}-r` }, now);
    if (p.outcome === 'posted' || p.outcome === 'merged') reposted.push(p.key);
  }
  const heldKinds = new Set(listSignals(io, { state: 'held' }).map(r => r.kind));
  for (const g of readIncidents(io.incidents).filter(i => i.key.startsWith('comm-gap:') && i.state !== 'resolved')) {
    const kind = g.key.slice('comm-gap:'.length);
    if (isSignalKind(kind) && !heldKinds.has(kind) && resolveSignal(model, kind).owner) {
      if (resolve(io.incidents, g.key, { by, why: `owner restored: ${resolveSignal(model, kind).owner}` }, now)) gapsClosed.push(g.key);
    }
  }
  return { reposted, stillHeld, gapsClosed };
}
