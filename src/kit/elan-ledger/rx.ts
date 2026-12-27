// kit/elan-ledger/rx — prescription rows: build, read, append, sweep, triage, card.
// The succession clock and the card close live here; knob rows do not.
import { organId, resolveOrganAlias } from '../../loop-agent/organ-id.js';
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { liveOwnerLiveness, type OwnerLiveness } from './owner-liveness.js';
import { withFileLockSync } from '../../storage/file-lock.js';
import { debug } from '../../debug/log.js';
import { isObj, MIN_MS, loadElanLedgerPolicy, rxPath, type ElanLedgerPolicy } from './policy.js';
import { holds, parsePredicate, parseProbe, verifyIsMachine, type KpiRead, type ProbeRead } from './verify.js';

// ── Rx rows ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
// carded (SUPER-COORDINATOR-COVERS-SUBS · OP 12-18): the super covered the row and could not close it — its first-class card carries it
// now. Closed for the sweep (never handed to COS a second time — one escalation, not two) · the card's outcome is joined to the row
// later (`resolution` · resolveCardedRx) without reopening it.
export type RxStatus = 'open' | 'assigned' | 'handoff' | 'done' | 'verified' | 'failed' | 'escalated' | 'carded' | 'withdrawn';
const OPEN: ReadonlySet<RxStatus> = new Set(['open', 'assigned', 'handoff', 'done']);
export interface RxRow {
  readonly kind: 'rx'; readonly id: string; readonly elan: string; readonly kpi: string; readonly symptom: string;
  /** role address (liaison-map actor) — never a tab or seat name */
  readonly actor: string; readonly door: string; readonly due: string;
  /** `<kpi> <op> <number>` · `<kpi> measured` · or free text (then only the due/succession clock moves it) */
  readonly verify: string;
  /** next actors on a miss, in order — ends at OP / DIRECTOR */
  readonly succession: readonly string[];
  /** how many succession steps were taken */
  readonly step: number;
  readonly status: RxStatus; readonly at: string;
  readonly no_act_door?: string;
  readonly treg?: TregClass;
  readonly why?: string;
  /** RX-VERIFY-MACHINE-PROBE r1: the row is the writer's own act read back (actor = elan allowed) — the mark stays on the row for audit */
  readonly actReceipt?: true;
  /** A spent body lease asks the organ sweep to continue the succession after recording failure. */
  readonly successionOnFailure?: true;
}
export type RxInput = Omit<RxRow, 'kind' | 'status' | 'step' | 'at' | 'succession'> & { readonly succession?: readonly string[] };

/** Build one open Rx (refused when a field is missing) · the succession chain gets the policy tail (OP · DIRECTOR) and never names its actor. */
export function rxRow(i: RxInput, now: Date, p: ElanLedgerPolicy, o: { readonly actReceipt?: boolean } = {}): RxRow {
  for (const f of ['id', 'elan', 'kpi', 'symptom', 'actor', 'door', 'verify'] as const) if (!String(i[f] ?? '').trim()) throw new Error(`Rx ${i.id || '?'}: ${f} required`);
  // RX-VERIFY-MACHINE-PROBE (B2 · TC-SUPER-ELAN §3): «verified» is read by a machine, never claimed in prose — text is refused here
  if (!verifyIsMachine(i.verify, p)) throw new Error(`Rx ${i.id}: verify «${i.verify.slice(0, 80)}» is text — use «<kpi> <op> <n>» · «<kpi> measured» · probe:<${p.rx.probes.join('|')}>:<arg>`);
  // V9 on prescriptions: an Elan does not prescribe to itself (a self row is a wish, not a hand-off) — an act receipt (the writer's
  // own reversible act, read back by machine in the same call) is the one exception, and it says so
  i = { ...i, elan: resolveOrganAlias(i.elan), actor: resolveOrganAlias(i.actor), succession: i.succession?.map(resolveOrganAlias) };
  if (!o.actReceipt && i.actor.trim().toUpperCase() === i.elan.trim().toUpperCase()) throw new Error(`Rx ${i.id}: actor ${i.actor} = elan ${i.elan} — a prescription names another owner (self_owned_rx)`);
  if (!Number.isFinite(Date.parse(i.due))) throw new Error(`Rx ${i.id}: due must be a time`);
  const noReader = new Set((p.rx.noReader ?? []).map(a => a.toUpperCase()));
  if (noReader.has(i.actor.toUpperCase())) throw new Error(`Rx ${i.id}: actor ${i.actor} reads no ledger of this family (rx.noReader) — name an owner with a door`);
  const chain: string[] = [];
  for (const a of [...(i.succession ?? []), ...p.rx.successionTail]) if (a && a !== i.actor && !chain.includes(a) && !noReader.has(a.toUpperCase())) chain.push(a);
  return { kind: 'rx', id: i.id, elan: i.elan, kpi: i.kpi, symptom: i.symptom, actor: i.actor, door: i.door, due: new Date(i.due).toISOString(), verify: i.verify, succession: chain, step: 0, status: 'open', at: now.toISOString(), ...(o.actReceipt ? { actReceipt: true as const } : {}) };
}

const LEGACY_STATUS: Readonly<Record<string, RxStatus>> = { ongoing: 'assigned', handed: 'handoff', acted: 'verified' };
/** A legacy state word (doctor · COS tracker · cognition result) → the Rx status. */
export const rxStatusOf = (state: string): RxStatus => (LEGACY_STATUS[state] ?? state) as RxStatus;
const s = (v: unknown): string => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '');
/** One reader for every prescription shape on disk today (v2 rows ⊕ doctor/COS ⊕ organ rows) · null = not a prescription. */
export function normalizeRx(raw: unknown): RxRow | null {
  if (!isObj(raw)) return null;
  const pred = parsePredicate(s(raw.verify));
  const id = s(raw.id) || (raw.unit && raw.since ? `${s(raw.organ)}:${s(raw.unit)}@${s(raw.since)}` : '');
  const actor = resolveOrganAlias(s(raw.actor) || s(raw.owner) || s(raw.restorer));
  const due = s(raw.due) || s(raw.due_at) || s(raw.dueAt) || s(raw.deadline);
  if (!id || !actor || !Number.isFinite(Date.parse(due))) return null;
  const st = s(raw.status) || s(raw.state) || 'open';
  const deputy = s(raw.deputy);
  return {
    kind: 'rx', id, elan: resolveOrganAlias(s(raw.elan) || s(raw.issued_by) || s(raw.organ) || '?'), kpi: s(raw.kpi) || pred?.kpi || s(raw.metric) || '?',
    symptom: s(raw.symptom) || s(raw.cause_key) || s(raw.unit) || s(raw.finding) || '?', actor, door: s(raw.door) || s(raw.action) || '?',
    due: new Date(due).toISOString(), verify: s(raw.verify), succession: Array.isArray(raw.succession) ? raw.succession.map(String).map(resolveOrganAlias) : deputy ? [resolveOrganAlias(deputy), 'OP'] : [],
    // 12-23: 25 rows were taken back before the status existed. They were never tried, so they are not failures.
    step: typeof raw.step === 'number' ? raw.step : 0, status: st === 'failed' && s(raw.why).startsWith('withdrawn:') ? 'withdrawn' : rxStatusOf(st), at: s(raw.at) || new Date(due).toISOString(),
    ...(raw.no_act_door ? { no_act_door: s(raw.no_act_door) } : {}),
    ...(raw.why ? { why: s(raw.why) } : {}),
    ...(raw.successionOnFailure === true ? { successionOnFailure: true as const } : {}),
    ...(raw.actReceipt === true ? { actReceipt: true as const } : {}),
  };
}

export function rows(path: string): unknown[] {
  let text = '';
  try { text = readFileSync(path, 'utf8'); } catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return []; throw e; }
  const out: unknown[] = [];
  let torn = 0;
  for (const line of text.split('\n')) { if (!line.trim()) continue; try { out.push(JSON.parse(line)); } catch { torn += 1; } }
  // a torn line (a partial append) is skipped — one observation line per read, never a silent count
  if (torn) debug.log('elan-ledger.rx', 'torn-lines-skipped', { path, torn });
  return out;
}
/** Latest row per id (append-only ledger) · `raw` = that row as written (a writer's own legacy fields). */
function latestRx(path: string): Map<string, { row: RxRow; raw: Record<string, unknown> }> {
  const latest = new Map<string, { row: RxRow; raw: Record<string, unknown> }>();
  for (const r of rows(path)) { const n = normalizeRx(r); if (n) latest.set(n.id, { row: n, raw: r as Record<string, unknown> }); }
  return latest;
}
/** The resolved-body fields of a stored row (carried by a closing / sweeping row). */
const resolvedFieldsOf = (raw: Record<string, unknown>): Record<string, unknown> =>
  Object.fromEntries(['resolved_body', 'resolved_via', 'resolved_why'].filter(k => raw[k] !== undefined).map(k => [k, raw[k]]));
export const readRx = (path: string): RxRow[] => [...latestRx(path).values()].map(x => x.row);
/** The ledger's file-append edge (the one port every Rx line goes through · scenes inject a partial write here). */
export const rxFilePort = { append: (path: string, text: string): void => { appendFileSync(path, text); } };
/** The newline a torn tail (a partial append) is missing — '' when the file ends clean or does not exist. */
export function tornTailLead(path: string): string {
  try { const t = readFileSync(path, 'utf8'); return t.length && !t.endsWith('\n') ? '\n' : ''; } catch { return ''; }
}
/** Every append starts on its own line: a torn tail left by a partial append is closed first (never glued to the next row). */
export const appendLine = (path: string, row: unknown): void => { mkdirSync(dirname(path), { recursive: true }); rxFilePort.append(path, `${tornTailLead(path)}${JSON.stringify(row)}\n`); };
/** Append rows under the ledger lock. `extra` keeps a writer's own legacy fields on the same line (its readers keep working). */
export function appendRx(path: string, list: readonly RxRow[], extra: (r: RxRow) => Record<string, unknown> = () => ({})): void {
  if (!list.length) return;
  mkdirSync(dirname(path), { recursive: true });
  withFileLockSync(`${path}.lock`, () => { for (const r of list) appendLine(path, {
    ...extra(r), ...r, actor: resolveOrganAlias(r.actor), elan: resolveOrganAlias(r.elan), succession: r.succession.map(resolveOrganAlias),
  }); }, { breakDeadHolder: true });
}
/** Append only the rows whose id is not in the ledger yet (once per id). Returns what was written. */
export function appendRxOnce(path: string, list: readonly RxRow[], extra?: (r: RxRow) => Record<string, unknown>): RxRow[] {
  const have = new Set(readRx(path).map(r => r.id));
  const fresh = list.filter(r => !have.has(r.id));
  appendRx(path, fresh, extra);
  return fresh;
}

export interface RxStep { readonly id: string; readonly from: RxStatus; readonly to: RxStatus; readonly row: RxRow }
/** Pure sweep on one clock: verify true → verified · due passed → next succession address (same tick) · chain spent → escalated. */
export function sweepRx(list: readonly RxRow[], now: Date, read: KpiRead, p: ElanLedgerPolicy, probe?: ProbeRead, liveness?: OwnerLiveness): RxStep[] {
  const at = now.toISOString(); const out: RxStep[] = [];
  const actorKey = (role: string) => organId(role.trim().replace(/^role:/iu, '').split('/')[0]!);
  for (const r of list) {
    const spentLease = r.status === 'failed' && r.successionOnFailure === true;
    if (!OPEN.has(r.status) && !spentLease) continue;
    const { successionOnFailure: _consumed, ...base } = r;
    const pred = parsePredicate(r.verify);
    const pr = pred ? null : parseProbe(r.verify);
    // B2: the due-time re-read is the machine's — a probe the sweep can read decides verified/failed like a KPI predicate
    const ok = pred ? holds(pred, read) : pr && probe ? probe(pr) : null;
    if (!spentLease && ok === true) { out.push({ id: r.id, from: r.status, to: 'verified', row: { ...base, status: 'verified', at, why: `verify holds: ${r.verify}` } }); continue; }
    if (!spentLease && now.getTime() <= Date.parse(r.due)) continue;
    // a legacy row written without a chain still climbs the policy tail (OP · DIRECTOR) — never «spent» on an empty chain
    // noReader and non-acting (liveness === false) addresses are skipped in place — the chain and the step index keep their positions,
    // so a skipped address never shifts or re-visits the next owner
    const noReader = new Set((p.rx.noReader ?? []).map(a => a.toUpperCase()));
    const chain = r.succession.length ? r.succession : p.rx.successionTail.filter(a => a !== r.actor);
    let at_ = r.step;
    while (at_ < chain.length && (
      noReader.has(chain[at_]!.toUpperCase())
      || (liveness !== undefined && liveness.live(actorKey(chain[at_]!)) === false)
    )) at_ += 1;
    const next = chain[at_];
    const why = spentLease ? `${r.why ?? 'body leases spent'} · succession requested` : `due ${r.due} passed · ${ok === null ? (pred ? `${pred.kpi} unmeasured` : pr ? `probe ${pr.kind} unmeasured` : 'verify is text only') : `verify false: ${r.verify}`} · ${r.actor} missed`;
    out.push(next
      ? { id: r.id, from: r.status, to: 'handoff', row: { ...base, actor: next, succession: chain, step: at_ + 1, status: 'handoff', due: new Date(now.getTime() + p.rx.handoffDueMin * MIN_MS).toISOString(), at, why } }
      : { id: r.id, from: r.status, to: 'escalated', row: { ...base, status: 'escalated', at, why: `${why} · succession spent` } });
  }
  return out;
}
/** Live sweep of one ledger file (read · sweep · append the steps) · each step row keeps its writer's own fields (readers keep working). */
/** `view` (TC-ELAN-ACT-ZERO): how the sweep READS a stored row (a writer's read-time policy · e.g. a pre-ladder row read on the declared
 *  ladder) — the stored line is never rewritten; only the sweep's own transition line (hand-off · verified …) is appended, as for any row. */
export function sweepRxFile(path: string, now: Date, read: KpiRead, p: ElanLedgerPolicy, probe?: ProbeRead, view?: (r: RxRow) => RxRow | null, liveness?: OwnerLiveness): RxStep[] {
  // #47630 r1b must 3: read ⊕ sweep ⊕ append under ONE ledger lock — a «carded» close (cardRx) and a due hand-off never interleave
  // (neither writes over a transition the other made after its read)
  mkdirSync(dirname(path), { recursive: true });
  return withFileLockSync(`${path}.lock`, () => {
    const latest = latestRx(path);
    const steps = sweepRx([...latest.values()].map(x => (view ? view(x.row) : x.row)).filter((r): r is RxRow => r !== null), now, read, p, probe, liveness);
    // OWNER-BODY-RESOLVE r1c: a hand-off names its new body (resolvedTo · the succession) — never the previous actor's raw value
    const ob = require('../owner-body/index.js') as typeof import('../owner-body/index.js');
    const addr = (a: string) => a.trim().replace(/^role:/iu, '').split('/')[0]!.toUpperCase();
    for (const x of steps) {
      const { successionOnFailure: _consumed, ...rawBase } = latest.get(x.row.id)?.raw ?? {};
      const prevActor = latest.get(x.row.id)?.row.actor ?? x.row.actor;
      const body = x.to === 'handoff' ? ob.resolvedBodyField(ob.resolvedTo(addr(prevActor), addr(x.row.actor), 'succession', [addr(prevActor), addr(x.row.actor)], x.row.why ?? null)) : resolvedFieldsOf(rawBase);
      appendLine(path, { ...rawBase, ...x.row, ...body });
    }
    return steps;
  }, { breakDeadHolder: true });
}


export type TregClass = 'none' | 'destructive' | 'paid' | 'security';
const TREG: ReadonlySet<string> = new Set(['none', 'destructive', 'paid', 'security']);
export interface TriageInput {
  readonly id: string; readonly elan: string; readonly kpi: string; readonly symptom: string;
  readonly actor: string; readonly door: string; readonly due: string; readonly verify: string;
  readonly succession?: readonly string[]; readonly treg?: TregClass;
}
export interface OutcomeInput { readonly rx: string; readonly by: string; readonly outcome: 'done' | 'no-effect' | 'blocked' | 'refused'; readonly why?: string; readonly successionOnFailure?: true; readonly seen?: { readonly actor: string; readonly step?: number; readonly startedAt?: string } }
export interface LedgerRunResult { readonly prescriptions: RxRow[]; readonly outcomes: RxRow[]; readonly steps: RxStep[] }
/** One triage → one open prescription on the real ledger file. A seat/tab address or a missing field is refused. */
export function triage(stateRoot: string, family: string, vars: Readonly<Record<string, string>>, row: TriageInput, now: Date, p: ElanLedgerPolicy = loadElanLedgerPolicy(),
  /** scenes inject the liveness reader ⊕ the card port · absent = the live ones of this state root */
  io: { readonly liveness?: import('./owner-liveness.js').OwnerLiveness; readonly proxyCard?: import('../owner-body/index.js').ProxyCardPort } = {}): RxRow {
  if (/\b(seat|tab|pane)-/iu.test(row.actor)) throw new Error(`Rx ${row.id}: actor must be a role address`);
  const treg: TregClass = row.treg ?? 'none';
  if (!TREG.has(treg)) throw new Error(`Rx ${row.id}: treg class required`);
  const live = io.liveness ?? liveOwnerLiveness(stateRoot, now);
  const address = (role: string) => organId(role.trim().replace(/^role:/iu, '').split('/')[0]!);
  const primary = address(row.actor);
  // OWNER-BODY-RESOLVE r1: the default succession = THE canonical breadth-first deputy ⊕ up order (kit/owner-body walkDeputyUp) — an
  // acting up behind a dead deputy is on the chain (before: [deputy, up] of the primary only)
  const ob = require('../owner-body/index.js') as typeof import('../owner-body/index.js');
  const chain = row.succession?.length ? row.succession : ob.walkDeputyUp(primary, live, () => false).order.slice(1);
  const rx = rxRow({ ...row, succession: chain }, now, p);
  // Check before the first append. Consume skipped positions so a later due sweep cannot go backwards.
  const candidates = [rx.actor, ...rx.succession];
  const step = candidates.findIndex(actor => {
    const key = address(actor);
    return key && key !== address(row.elan) && !/\b(seat|tab|pane)-/iu.test(actor)
      && !p.rx.noReader?.some(a => a.toUpperCase() === key) && live.live(key) !== false;
  });
  const built: RxRow = step < 0
    ? { ...rx, treg, status: 'escalated', why: 'No live prescription actor on the succession chain' }
    : step === 0 ? { ...rx, treg }
    : { ...rx, treg, actor: candidates[step]!, step, status: 'handoff',
        why: `Skipped unavailable actors: ${candidates.slice(0, step).join(', ')}` };
  // OWNER-BODY-RESOLVE: the row names the body that receives it — built by THE canonical shapes (kit/owner-body resolvedTo · standIn ·
  // resolvedBodyField) · nobody acts on the chain → the stand-in: one «대행 요청» row ⊕ one OP card (an undelivered card of any row is
  // retried here too — retryProxyCards)
  const bp = ob.loadOwnerBodyPolicy();
  const path = candidates.map(address);
  const resolved = step < 0 ? ob.standIn(primary, path, built.why ?? 'no live prescription actor', bp)
    : ob.resolvedTo(primary, address(candidates[step]!), 'succession', path.slice(0, step + 1), built.why ?? null);
  const card = io.proxyCard ?? ob.liveProxyCardPort((require('../../msg/msg-path.js') as typeof import('../../msg/msg-path.js')).defaultMsgStorePath(stateRoot));
  if (step < 0) {
    try { ob.recordProxyRequest(stateRoot, ob.proxyRequestRow({ key: `rx:${family}:${built.id}`, door: 'rx', ask: `처방 ${built.id} (${built.kpi}) 을 대행 — ${built.symptom.slice(0, 200)}`, resolved, now }, bp), bp, card); }
    catch { /* the row is in the ledger un-carded: retryProxyCards sends it on the next triage */ }
  }
  try { ob.retryProxyCards(stateRoot, bp, card); } catch { /* next triage */ }
  appendRx(rxPath(stateRoot, family, vars, p), [built], () => ob.resolvedBodyField(resolved));
  return built;
}
/** Record the actor's outcome; only the machine sweep turns `done` into `verified`.
 * Outcome retries never reopen a terminal row or append the same transition twice. The read and append share the sweep lock. */
export function closeRx(stateRoot: string, family: string, vars: Readonly<Record<string, string>>, outcome: OutcomeInput, now: Date, p: ElanLedgerPolicy = loadElanLedgerPolicy()): RxRow {
  const path = rxPath(stateRoot, family, vars, p);
  mkdirSync(dirname(path), { recursive: true });
  return withFileLockSync(`${path}.lock`, () => {
    const prev = latestRx(path).get(outcome.rx);
    if (!prev) throw new Error(`Rx ${outcome.rx}: no open prescription`);
    const open = prev.row;
    // A late report from the previous owner cannot complete a successor's work.
    if (open.status === 'handoff' && organId(outcome.by) !== organId(open.actor)) return open;
    if (outcome.seen) {
      const sameActor = open.actor.toUpperCase() === resolveOrganAlias(outcome.seen.actor).toUpperCase();
      const sameStep = outcome.seen.step !== undefined
        ? open.step === outcome.seen.step
        : outcome.seen.startedAt !== undefined
          ? Date.parse(open.at) <= Date.parse(outcome.seen.startedAt)
          : open.step === 0;
      if (!sameActor || !sameStep) return open;
    }
    const status = outcome.outcome === 'done' ? 'done' : 'failed';
    if (!OPEN.has(open.status) || open.status === status) return open;
    const { successionOnFailure: _prevFlag, ...openBase } = open;
    const { successionOnFailure: _rawFlag, ...rawBase } = prev.raw;
    const closed: RxRow = { ...openBase, status, ...(status === 'failed' && outcome.successionOnFailure ? { successionOnFailure: true as const } : {}), at: now.toISOString(), why: `${outcome.by}: ${outcome.outcome}${outcome.why ? ` · ${outcome.why}` : ''}` };
    // Keep legacy fields and the assigned body on the same append-only history.
    appendLine(path, { ...rawBase, ...closed });
    return closed;
  }, { breakDeadHolder: true });
}
/** The writer takes open orders back: not done and not failed. Rows that are closed, or done and waiting for their check, stay as they are. Returns the ids taken back. */
export function withdrawRx(stateRoot: string, family: string, vars: Readonly<Record<string, string>>, match: (r: RxRow) => boolean, by: string, why: string, now: Date, p: ElanLedgerPolicy = loadElanLedgerPolicy()): string[] {
  const path = rxPath(stateRoot, family, vars, p);
  mkdirSync(dirname(path), { recursive: true });
  return withFileLockSync(`${path}.lock`, () => [...latestRx(path).values()].filter(x => OPEN.has(x.row.status) && x.row.status !== 'done' && match(x.row)).map(({ row, raw }) => {
    appendLine(path, { ...raw, ...row, status: 'withdrawn', at: now.toISOString(), why: `withdrawn: ${by}: ${why}` });
    return row.id;
  }), { breakDeadHolder: true });
}
/** SUPER-COORDINATOR-COVERS-SUBS: the super's card took the row — «carded» = an OPEN matter the super did everything it could for and
 *  handed to a person / OP by its card: only the sweep's re-hand-off stops (never «resolved» · no resolution until the card's outcome is
 *  joined · resolveCardedRx). #47630 r1b must 3: the read and the transition are ONE critical section under the ledger lock (the sweep
 *  takes the same lock) and compare-and-set on what the caller saw (`seen` actor ⊕ step) — a row the sweep handed to a new owner after
 *  the caller's read is never overwritten by a stale «carded» (null = not carded · the row stays with its new owner). */
export function cardRx(stateRoot: string, family: string, vars: Readonly<Record<string, string>>, c: { readonly rx: string; readonly by: string; readonly card: string; readonly to: string; readonly why: string; readonly no_act_door?: string; readonly seen?: { readonly actor: string; readonly step: number; readonly status?: RxStatus } }, now: Date, p: ElanLedgerPolicy = loadElanLedgerPolicy()): RxRow | null {
  const path = rxPath(stateRoot, family, vars, p);
  mkdirSync(dirname(path), { recursive: true });
  return withFileLockSync(`${path}.lock`, () => {
    const latest = latestRx(path).get(c.rx);
    if (!latest) return null;
    // Only the no-door hook can card a spent chain. Keep it out of the sweep's OPEN set.
    const backfill = c.no_act_door && c.seen?.status === 'escalated' && latest.row.status === 'escalated';
    if (!OPEN.has(latest.row.status) && !backfill) return null;
    if (c.no_act_door && c.seen?.status && latest.row.status !== c.seen.status) return null;
    if (c.seen && (latest.row.actor.toUpperCase() !== c.seen.actor.toUpperCase() || latest.row.step !== c.seen.step)) return null;
    const row = { ...latest.raw, ...latest.row, status: 'carded' as const, at: now.toISOString(), why: `${c.by}: carded to ${c.to} · ${c.why}`.slice(0, 900), card: c.card, card_to: c.to,
      ...(c.no_act_door ? { no_act_door: c.no_act_door } : {}) };
    appendLine(path, row);
    return row as RxRow;
  }, { breakDeadHolder: true });
}
/** A carded row's card state: pending (no outcome yet) · resolved (its outcome) · null = not a carded row (absent · another status). */
export function cardedRxState(stateRoot: string, family: string, vars: Readonly<Record<string, string>>, id: string, p: ElanLedgerPolicy = loadElanLedgerPolicy()): { readonly pending: boolean; readonly outcome: string | null } | null {
  const latest = latestRx(rxPath(stateRoot, family, vars, p)).get(id);
  if (!latest || latest.row.status !== 'carded') return null;
  const res = (latest.raw as { resolution?: { outcome?: unknown } }).resolution;
  return res ? { pending: false, outcome: typeof res.outcome === 'string' ? res.outcome : '?' } : { pending: true, outcome: null };
}
/** The card's outcome (a person / OP decision on the card) joined to its carded row — the only writer of `resolution`. The row stays
 *  «carded» (closed for the sweep). Not carded / already resolved = null (one outcome per card) · one critical section (r1b must 3). */
export function resolveCardedRx(stateRoot: string, family: string, vars: Readonly<Record<string, string>>, r: { readonly rx: string; readonly by: string; readonly outcome: 'resolved' | 'rejected'; readonly why: string }, now: Date, p: ElanLedgerPolicy = loadElanLedgerPolicy()): RxRow | null {
  const path = rxPath(stateRoot, family, vars, p);
  mkdirSync(dirname(path), { recursive: true });
  return withFileLockSync(`${path}.lock`, () => {
    const latest = latestRx(path).get(r.rx);
    if (!latest || latest.row.status !== 'carded' || (latest.raw as { resolution?: unknown }).resolution) return null;
    const row = { ...latest.raw, ...latest.row, at: now.toISOString(), resolution: { by: r.by, outcome: r.outcome, why: r.why.slice(0, 600), at: now.toISOString() } };
    appendLine(path, row);
    return row as RxRow;
  }, { breakDeadHolder: true });
}
export interface ConformityReport { readonly reported: readonly string[]; readonly stopped: readonly string[] }
/** Report elans whose contract has no `v2:` block. Reporting never stops the named elan. */
export function reportNonCompliant(contracts: Readonly<Record<string, { readonly running: boolean; readonly v2?: unknown }>>): ConformityReport {
  return { reported: Object.entries(contracts).filter(([, c]) => c.v2 === undefined).map(([id]) => id), stopped: [] };
}
/** Direct entry: triage every row, record outcomes, then sweep the same fake-universe ledger. */
export async function run(input: { readonly universeRoot: string; readonly family?: string; readonly vars?: Readonly<Record<string, string>>; readonly now: Date; readonly triage: readonly TriageInput[]; readonly outcomes?: readonly OutcomeInput[]; readonly read?: KpiRead; readonly policy?: ElanLedgerPolicy; readonly liveness?: OwnerLiveness }): Promise<LedgerRunResult> {
  const family = input.family ?? 'default'; const vars = input.vars ?? { elan: 'op' }; const p = input.policy ?? loadElanLedgerPolicy();
  const prescriptions = input.triage.map(row => triage(input.universeRoot, family, vars, row, input.now, p, input.liveness ? { liveness: input.liveness } : {}));
  const outcomes = (input.outcomes ?? []).map(row => closeRx(input.universeRoot, family, vars, row, input.now, p));
  const steps = sweepRxFile(rxPath(input.universeRoot, family, vars, p), input.now, input.read ?? (() => null), p, undefined, undefined, input.liveness);
  return { prescriptions, outcomes, steps };
}
