// kit/outcome-check — OUTCOME-CHECK-ONE «결과 계약» (대표 11-30 05:4x «밤사이 관측·인지·힐링 구멍이 너무 많다»).
//
// S: one night (11-29 22:00 → 11-30 05:00), 14 holes found by hand, 0 raised by the system (seat-state/OP/evidence/20261130/
//    OCH-HOLES-1130.md). kit/incident already had a closed-loop readback (action → predicate + deadline → retry → incident),
//    but every body had to write its own probe in TS — so no live action used it (`rg "readback: \{" src` = the kit and sims).
// C: «sent» was counted as «done»: wakes never checked for seen (⑤ ⑦ ⑭), hints never checked for a claim (③), a refire never
//    checked for a tick; an unreadable confirmation read as fine (④).
// Q: what makes the closed loop the default for every supervisor, without per-agent TS and without a new resident?
// A: contracts.yaml — action → expect{source, within_min} in the trigger-conditions Occurrence grammar ⊕ a mail receipt —
//    and ONE generic probe (outcomeProbe) over the existing readback ledger. The loop-agent runtime registers the contract on
//    every acted action whose body declared none; CLI doors register it with checker `auditor`, walked by the supervisor
//    auditor's tick (checkDoorOutcomes). Acts with no contract are counted (uncontracted.jsonl), never silent.
//
// 세 얼굴: 관측 = `<stateRoot>/incidents/readbacks.jsonl` (rows carry `expect`) ⊕ `<stateRoot>/incidents/uncontracted.jsonl` /
//          판단 근거 = contracts.yaml (expect · within_min · requires_ref) ⊕ kit/incident policy (retry · repeat → coordinator) /
//          수복과 인계 = kit/incident: retry (the issuer re-runs) → incident owned by the issuer → 2nd failure of one action ·
//          target → its coordinator → the clock ladder; unreadable at the deadline → «미측정» incident.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { appendAuditSafe, readAuditTail } from '../audit-ledger/index.js';
import { checkReadbacks, readback, readReadbacks, tick, type IncidentIo, type Readback, type ReadbackCheck, type TickResult } from '../incident/index.js';
import { lastOccurrence, parseOccurrence, type ConditionProbes, type Occurrence } from '../../loops/trigger-conditions.js';

// ── contracts ───────────────────────────────────────────────────────────────────────────────────────────────────────

export type Expect = Occurrence | { receipt: { mail: string; state: 'seen' } };
export interface OutcomeContract {
  readonly id: string;
  readonly actions: readonly string[];
  readonly expect: Expect;
  readonly withinMin: number;
  readonly requiresRef?: string;
  readonly targetParts?: readonly string[];
}
export interface OutcomeContracts { readonly doorChecker: string; readonly uncontractedWindowH: number; readonly selfEvident: readonly string[]; readonly contracts: readonly OutcomeContract[] }
export const CONTRACTS_PATH = join(import.meta.dir, 'contracts.yaml');

const ID_RE = /^[a-z][a-z0-9-]{0,62}$/u;
/** Parse contracts.yaml. Every field is required — a bad file is an error, never a silent default (fail-closed). */
export function parseOutcomeContracts(text: string): { contracts: OutcomeContracts | null; error: string | null } {
  const bad = (error: string) => ({ contracts: null, error: `outcome contracts: ${error}` });
  let y: Record<string, unknown>;
  try { y = parse(text) as Record<string, unknown>; } catch (e) { return bad(`yaml ${e instanceof Error ? e.message : String(e)}`); }
  if (!y || typeof y !== 'object') return bad('not a mapping');
  if (y.schema !== 'outcome-contracts/1') return bad('schema must be outcome-contracts/1');
  const doorChecker = typeof y.door_checker === 'string' && y.door_checker.trim() ? y.door_checker.trim() : null;
  const win = y.uncontracted_window_h;
  if (!doorChecker || typeof win !== 'number' || !(win > 0)) return bad('door_checker · uncontracted_window_h required');
  if (!Array.isArray(y.contracts) || !y.contracts.length) return bad('contracts must be a non-empty list');
  if (!Array.isArray(y.self_evident) || !y.self_evident.every(a => typeof a === 'string' && ID_RE.test(a))) return bad('self_evident must be a list of action ids');
  const selfEvident = y.self_evident as string[];
  const out: OutcomeContract[] = []; const seen = new Set<string>(selfEvident);
  for (const [i, raw] of y.contracts.entries()) {
    const c = (raw ?? {}) as Record<string, unknown>; const at = `contracts[${i}]`;
    if (typeof c.id !== 'string' || !ID_RE.test(c.id)) return bad(`${at}.id must be a slug`);
    if (!Array.isArray(c.actions) || !c.actions.length || !c.actions.every(a => typeof a === 'string' && ID_RE.test(a))) return bad(`${at}.actions must be a list of action ids`);
    for (const a of c.actions as string[]) { if (seen.has(a)) return bad(`${at}: action ${a} has two contracts (or is self_evident)`); seen.add(a); }
    if (typeof c.within_min !== 'number' || !(c.within_min > 0)) return bad(`${at}.within_min must be positive minutes`);
    let expect: Expect;
    const e = c.expect as Record<string, unknown> | undefined;
    if (e && typeof e === 'object' && 'receipt' in e) {
      const r = e.receipt as Record<string, unknown> | null;
      if (!r || typeof r.mail !== 'string' || !r.mail || r.state !== 'seen') return bad(`${at}.expect.receipt must be { mail, state: seen }`);
      expect = { receipt: { mail: r.mail, state: 'seen' } };
    } else {
      try { expect = parseOccurrence(e, `${at}.expect`); } catch (err) { return bad(err instanceof Error ? err.message : String(err)); }
    }
    if (c.requires_ref !== undefined && (typeof c.requires_ref !== 'string' || !ID_RE.test(c.requires_ref))) return bad(`${at}.requires_ref must be a ref kind (msg · cell …)`);
    if (c.target_parts !== undefined && !(Array.isArray(c.target_parts) && c.target_parts.length && c.target_parts.every(p => typeof p === 'string' && /^[a-z][a-z0-9]*$/u.test(p)))) return bad(`${at}.target_parts must be a list of names`);
    out.push({ id: c.id, actions: c.actions as string[], expect, withinMin: c.within_min,
      ...(c.requires_ref ? { requiresRef: c.requires_ref as string } : {}), ...(c.target_parts ? { targetParts: c.target_parts as string[] } : {}) });
  }
  return { contracts: { doorChecker, uncontractedWindowH: win, selfEvident, contracts: out }, error: null };
}

export function loadOutcomeContracts(path = CONTRACTS_PATH): { contracts: OutcomeContracts | null; error: string | null } {
  try { return existsSync(path) ? parseOutcomeContracts(readFileSync(path, 'utf8')) : { contracts: null, error: `outcome contracts: ${path} missing` }; }
  catch (e) { return { contracts: null, error: `outcome contracts: ${e instanceof Error ? e.message : String(e)}` }; }
}

export const contractFor = (c: OutcomeContracts | null, action: string): OutcomeContract | null => c?.contracts.find(x => x.actions.includes(action)) ?? null;

// ── register ────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface ExpectInput {
  /** The action the issuer took (its own name: wake · assign · refire …). */
  readonly action: string;
  readonly target: string;
  /** The issuer — the readback's owner and the incident's owner on a first failure. */
  readonly by: string;
  /** The action's own id (msg:<n> · cell:<id> …). */
  readonly ref?: string;
  /** The issuer's action and target to re-run on retry (loop agents) — absent for a door (a retry only extends the deadline). */
  readonly act?: string;
  readonly actTarget?: string;
  /** Who walks the row when the issuer is not a loop agent (contracts.door_checker). */
  readonly checker?: string;
}
export type ExpectResult =
  | { readonly registered: Readback }
  | { readonly uncontracted: string };

export const uncontractedPath = (stateRoot: string): string => join(stateRoot, 'incidents', 'uncontracted.jsonl');
const UNCONTRACTED_SCHEMA = 'outcome-uncontracted/1';

const refKind = (ref: string | undefined): string | null => (ref && ref.includes(':') ? ref.slice(0, ref.indexOf(':')) : null);
const refId = (ref: string | undefined): string => (ref && ref.includes(':') ? ref.slice(ref.indexOf(':') + 1) : ref ?? '');

/** Register the result an acted action expects. No contract (or no ref of the kind the contract needs) → one uncontracted row. */
export function expectOutcome(io: Pick<IncidentIo, 'stateRoot' | 'policy'>, contracts: OutcomeContracts | null, input: ExpectInput, now: Date): ExpectResult {
  const c = contractFor(contracts, input.action);
  const why = !c ? 'no contract' : c.requiresRef && refKind(input.ref) !== c.requiresRef ? `ref ${input.ref ?? '없음'} is not ${c.requiresRef}:<id>` : null;
  if (!c || why) {
    appendAuditSafe(uncontractedPath(io.stateRoot), UNCONTRACTED_SCHEMA, { at: now.toISOString(), by: input.by, action: input.action, target: input.target, ...(input.ref ? { ref: input.ref } : {}), why: why ?? 'no contract' });
    return { uncontracted: why ?? 'no contract' };
  }
  const parts = c.targetParts ? Object.fromEntries(c.targetParts.map((p, i) => [p, input.target.split('@')[i] ?? ''])) : {};
  const rb = readback(io, { action: input.action, target: input.target, by: input.by, ...(input.ref ? { ref: input.ref } : {}),
    ...(input.act ? { act: input.act } : {}), ...(input.actTarget ? { actTarget: input.actTarget } : {}), ...(input.checker ? { checker: input.checker } : {}),
    deadlineMin: c.withinMin, expect: { contract: c.id, source: c.expect as unknown as Record<string, unknown>, vars: { target: input.target, ref: input.ref ?? '', refId: refId(input.ref), ...parts } } }, now);
  return rb ? { registered: rb } : { uncontracted: 'readback ledger refused (busy · write failed)' };
}

// ── probe ───────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface OutcomePorts {
  /** readLines · mtimeMs · readJson · lastMailAt · lastSeenAt (trigger-conditions probes). */
  readonly conditions: Pick<ConditionProbes, 'readLines' | 'mtimeMs' | 'readJson' | 'lastMailAt' | 'lastSeenAt' | 'now'>;
  /** Receipt states of one mail (any recipient) · null = the store cannot be read. */
  receiptStates(messageId: number): readonly string[] | null;
  /** undefined selects the existing wake probe. null means the selected evidence source is unreadable. */
  wakeReceipt?(rb: Readback, through: Date): "ack" | "sent-as" | false | null | undefined;
  readonly stateRoot: string;
  readonly seatState: string;
}
/** A receipt at or past «seen» — the woken seat opened the mail. */
export const SEEN_STATES: readonly string[] = ['seen', 'started', 'accepted', 'rejected', 'done'];

interface Carried { contract?: string; source?: Record<string, unknown>; vars?: Record<string, string> }
const fill = (s: string, vars: Record<string, string>): string => s.replace(/\{([A-Za-z][A-Za-z0-9]*)\}/gu, (m, k: string) => (k in vars ? vars[k]! : m));
function filled<T>(v: T, vars: Record<string, string>): T {
  if (typeof v === 'string') return fill(v, vars) as unknown as T;
  if (Array.isArray(v)) return v.map(x => filled(x, vars)) as unknown as T;
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, x]) => [k, filled(x, vars)])) as T;
  return v;
}

/** The generic answer to a contract readback: true = the expected event came at/after the action · false = not yet ·
 *  null = unreadable (→ «미측정» at the deadline). A row without `expect` → null (the caller's own probe answers it). */
async function contractProbe(rb: Readback, ports: OutcomePorts): Promise<boolean | null> {
  const ex = rb.expect as Carried | undefined;
  if (!ex?.source) return null;
  const vars: Record<string, string> = { stateRoot: ports.stateRoot, seatState: ports.seatState, ...(ex.vars ?? {}) };
  const src = filled(ex.source, vars) as unknown as Expect;
  const since = Date.parse(rb.issuedAt);
  if ('receipt' in src) {
    const id = Number(src.receipt.mail);
    if (!Number.isSafeInteger(id) || id <= 0) return null;
    let states: readonly string[] | null;
    try { states = ports.receiptStates(id); } catch { return null; }
    return states === null ? null : states.some(s => SEEN_STATES.includes(s));
  }
  // a template left unfilled ({cell} with no target part) is not a source — unreadable, never «not met»
  if (/\{[A-Za-z][A-Za-z0-9]*\}/u.test(JSON.stringify(src))) return null;
  const occ = await lastOccurrence(src, ports.conditions as ConditionProbes, s => s);
  if ('unknown' in occ) return null;
  return occ.at !== null && occ.at >= since;
}

async function probeWithEvidence(rb: Readback, ports: OutcomePorts, now: Date, fallback?: (rb: Readback) => boolean | null) {
  if (rb.action === 'wake') {
    const evidence = ports.wakeReceipt?.(rb, new Date(Math.min(now.getTime(), Date.parse(rb.deadlineAt))));
    if (evidence !== undefined) return typeof evidence === 'string' ? { ok: true, evidence } : { ok: evidence };
  }
  const ok = rb.expect ? await contractProbe(rb, ports) : fallback?.(rb) ?? null;
  return { ok, evidence: ok && rb.action === 'wake' ? 'turn' : undefined };
}

export async function outcomeProbe(rb: Readback, ports: OutcomePorts): Promise<boolean | null> {
  return (await probeWithEvidence(rb, ports, ports.conditions.now())).ok;
}

/** Answer every row first (the probe is async), then hand kit/incident a synchronous probe over the answers. */
async function walk(io: IncidentIo, now: Date, ports: OutcomePorts, filter: (rb: Readback) => boolean, fallback?: (rb: Readback) => boolean | null): Promise<ReadbackCheck> {
  const answers = new Map<string, { row: string; ok: boolean | null; evidence?: string }>();
  for (const rb of readReadbacks(io.stateRoot)) {
    if ((rb.state !== 'pending' && rb.state !== 'retry') || !filter(rb)) continue;
    const row = JSON.stringify(rb);
    try {
      const result = await probeWithEvidence(rb, ports, now, fallback);
      answers.set(rb.id, { row, ...result });
    } catch { answers.set(rb.id, { row, ok: null }); }
  }
  return checkReadbacks(io, now, rb => answers.get(rb.id)?.ok ?? null, { where: rb => answers.get(rb.id)?.row === JSON.stringify(rb), evidence: rb => answers.get(rb.id)?.evidence });
}

/** The auditor's walk: every readback a door registered (checker = contracts.door_checker) ⊕ the ladder clocks of the
 *  incidents those rows raised (a door issuer is no loop agent, so nobody else climbs them). */
export async function checkDoorOutcomes(io: IncidentIo, contracts: OutcomeContracts, now: Date, ports: OutcomePorts): Promise<ReadbackCheck & { readonly climbed: TickResult }> {
  const door = (rb: Readback) => rb.checker === contracts.doorChecker;
  const chk = await walk(io, now, ports, door);
  const keys = new Set(readReadbacks(io.stateRoot).filter(door).flatMap(rb => [`readback:${rb.id}`, `unmeasured:${rb.id}`]));
  return { ...chk, climbed: tick(io, now, { only: i => keys.has(i.key) }) };
}

/** A loop agent's walk (runtime closedLoop): its own rows — contract rows by the generic probe, the rest by the body's. */
export function checkAgentOutcomes(io: IncidentIo, by: string, now: Date, ports: OutcomePorts | null, bodyProbe: (rb: Readback) => boolean | null, include: (rb: Readback) => boolean = () => true): Promise<ReadbackCheck> {
  if (!ports) return Promise.resolve(checkReadbacks(io, now, rb => (rb.expect ? null : bodyProbe(rb)), { by, where: include }));
  return walk(io, now, ports, rb => rb.by === by && include(rb), bodyProbe);
}

// ── the auditor's fact line ─────────────────────────────────────────────────────────────────────────────────────────

export interface OutcomeStats {
  readonly pending: number; readonly met: number; readonly failed: number; readonly unmeasured: number;
  /** Acts with no contract in the window, by action (most first). */
  readonly uncontracted: readonly { readonly action: string; readonly n: number }[];
}
export function outcomeStats(stateRoot: string, contracts: OutcomeContracts | null, now: Date): OutcomeStats {
  const rbs = readReadbacks(stateRoot).filter(r => r.expect);
  const since = now.getTime() - (contracts?.uncontractedWindowH ?? 24) * 3_600_000;
  const n = new Map<string, number>();
  for (const r of readAuditTail<{ at?: string; action?: string }>(uncontractedPath(stateRoot), 0))
    if (r && typeof r.action === 'string' && typeof r.at === 'string' && Date.parse(r.at) >= since) n.set(r.action, (n.get(r.action) ?? 0) + 1);
  return { pending: rbs.filter(r => r.state === 'pending' || r.state === 'retry').length, met: rbs.filter(r => r.state === 'met').length,
    failed: rbs.filter(r => r.state === 'failed' && !r.unmeasured).length, unmeasured: rbs.filter(r => r.state === 'failed' && r.unmeasured).length,
    uncontracted: [...n].map(([action, k]) => ({ action, n: k })).sort((a, b) => b.n - a.n || a.action.localeCompare(b.action)) };
}
export const outcomeLine = (s: OutcomeStats): string =>
  `결과 계약: 대기 ${s.pending} · 충족 ${s.met} · 실패 ${s.failed} · 미측정 ${s.unmeasured} · 미계약 행동 ${s.uncontracted.reduce((a, x) => a + x.n, 0)}${s.uncontracted.length ? ` (${s.uncontracted.slice(0, 4).map(x => `${x.action} ${x.n}`).join(' · ')})` : ''}`;
