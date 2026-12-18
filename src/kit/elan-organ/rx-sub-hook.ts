// kit/elan-organ/rx-sub-hook — TC-RX-SUB-READER (내부 문서 `TC-SUPER-ELAN` §4.9 · 대표 12-17 «TC 는 서브 조율자를 거느리므로 설계가
// 잘되어야 · 시뮬레이션 월드에서 엣지 시나리오까지»). Slice 1 of the loop «TC prescription → sub action → verify».
// S: TC writes machine-verifiable rows to its sub-coordinators (stage-jam · subcoord) and wakes them with one mail line.
// C: no sub read those rows (only DSP read an organ ledger) — the prescription was a record; the TC sweep could only watch the due
//    pass and climb the ladder.
// Q: the smallest shared step that makes a sub act on its own row on its own tick, without a second judge?
// A: one hook at the start of the sub's tick (shared v3 door): owedRx (all organ ledgers · actor = this sub) → the lever table
//    (graphs/policies/rx-levers.yaml) → authority check (coordinator-authority.yaml decision owner = this sub) → pull ONE lever per row →
//    closeRx «done». No lever / no authority / lever failed → the row is handed up its succession (COS → OP) in the same tick with the
//    reason. A torn ledger = one incident line, act 0 on that organ. Verification stays the TC sweep's (verify on the row's KPI).
// 세 얼굴: 관측 = owedRx ⊕ <state>/elan/rx-levers/<ACTOR>.jsonl (each pull / hand-up) ⊕ rx-read-incidents.jsonl / 판단 근거 = the lever
//   table ⊕ the authority decision ⊕ its per_hour_max / 수복과 인계 = closeRx done → TC sweep verified · hand-up → COS → OP.
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { appendRx, closeRx, loadElanLedgerPolicy, rxPath, type ElanLedgerPolicy, type RxRow } from '../elan-ledger/index.js';
import { owedRx, type OwedRx } from './rx-actor.js';
import { leverLogPath, leverPullsInHour } from './lever-pulls.js';

const MIN_MS = 60_000; // not-policy: unit conversion
const HOUR_MS = 60 * MIN_MS; // not-policy: «per hour» = 60 min
export const RX_LEVERS_POLICY_PATH = join(import.meta.dir, '../../../graphs/policies/rx-levers.yaml');
const AUTHORITY_PATH = join(import.meta.dir, '../../../graphs/policies/coordinator-authority.yaml');

/** A table row: a lever ⊕ its authority · or `none` = no lever by design (handed up at once with that declared reason · TC-RX-LEVERS). */
export type LeverRule = { readonly lever: string; readonly authority: string; readonly none?: undefined } | { readonly none: string; readonly lever?: undefined; readonly authority?: undefined };
export interface RxLeverPolicy { readonly organ: string; readonly families: readonly string[]; readonly levers: Readonly<Record<string, Readonly<Record<string, LeverRule>>>> }
export interface Authority { readonly owner: string; readonly perHourMax: number | null }

/** Parse the lever table (refused with every reason). */
export function parseRxLeverPolicy(raw: unknown): { policy: RxLeverPolicy | null; errors: string[] } {
  const errors: string[] = [];
  const doc = raw as { schema?: unknown; organ?: unknown; families?: unknown; levers?: unknown } | null;
  if (!doc || doc.schema !== 'rx-levers@1') return { policy: null, errors: ['schema must be rx-levers@1'] };
  if (typeof doc.organ !== 'string' || !doc.organ) errors.push('organ required');
  const families = Array.isArray(doc.families) ? doc.families.filter((f): f is string => typeof f === 'string' && /^[a-z][a-z0-9-]*$/u.test(f)) : [];
  if (!families.length) errors.push('families: at least one row family');
  const levers: Record<string, Record<string, LeverRule>> = {};
  if (!doc.levers || typeof doc.levers !== 'object') errors.push('levers required');
  for (const [actor, causes] of Object.entries((doc.levers ?? {}) as Record<string, unknown>)) {
    if (!/^[A-Z][A-Z0-9-]*$/u.test(actor)) { errors.push(`levers.${actor}: an actor address (upper case)`); continue; }
    levers[actor] = {};
    for (const [cause, r] of Object.entries((causes ?? {}) as Record<string, { lever?: unknown; authority?: unknown; none?: unknown }>)) {
      if (r && r.none !== undefined) {
        if (typeof r.none !== 'string' || !r.none.trim() || r.lever !== undefined || r.authority !== undefined) { errors.push(`levers.${actor}.${cause}: none = a reason, alone`); continue; }
        levers[actor]![cause] = { none: r.none.trim() }; continue;
      }
      if (typeof r?.lever !== 'string' || !r.lever || typeof r.authority !== 'string' || !r.authority) { errors.push(`levers.${actor}.${cause}: lever ⊕ authority required (or none: <reason>)`); continue; }
      levers[actor]![cause] = { lever: r.lever, authority: r.authority };
    }
  }
  return errors.length ? { policy: null, errors } : { policy: { organ: doc.organ as string, families, levers }, errors };
}
export function loadRxLeverPolicy(path = RX_LEVERS_POLICY_PATH): RxLeverPolicy {
  const { parse } = require('yaml') as typeof import('yaml');
  const r = parseRxLeverPolicy(parse(readFileSync(path, 'utf8')));
  if (!r.policy) throw new Error(`rx-levers.yaml refused: ${r.errors.join(' · ')}`);
  return r.policy;
}
/** The authority decision (coordinator-authority.yaml organs.<organ>.decisions.<id>) · null = not declared. */
export function loadAuthority(organ: string, id: string, path = AUTHORITY_PATH): Authority | null {
  const { parse } = require('yaml') as typeof import('yaml');
  const doc = parse(readFileSync(path, 'utf8')) as { organs?: Record<string, { decisions?: Record<string, { owner?: unknown; per_hour_max?: unknown }> }> };
  const d = doc.organs?.[organ]?.decisions?.[id];
  if (!d || typeof d.owner !== 'string') return null;
  return { owner: d.owner.toUpperCase(), perHourMax: typeof d.per_hour_max === 'number' && d.per_hour_max >= 0 ? d.per_hour_max : null };
}

/** The family and cause a TC row id names · null = not a lever-table row. */
export function rxCauseOf(id: string): { family: string; cause: string } | null {
  const sj = /^[a-z0-9-]+:stage-jam:[^:@]+:([^:@]+)@/u.exec(id);
  if (sj) return { family: 'stage-jam', cause: sj[1]! };
  const sc = /^[a-z0-9-]+:subcoord:([a-z-]+):[^@]+@/u.exec(id);
  if (sc) return { family: 'subcoord', cause: `subcoord-${sc[1]}` };
  // PIPELINE-STAGE-CAPACITY-OWNER: the capacity council's rows (kit/stage-capacity/council-node) — `tc:stage-capacity:stage:<id>@…` →
  // stage-<id> · `tc:stage-capacity:organ:<ACTOR>:<kpi>@…` → <kpi> · `tc:stage-capacity:request:<kind>:<stage>@…` → request-<kind>
  const cs = /^[a-z0-9-]+:stage-capacity:(?:stage:([a-z]+)|organ:[A-Z][A-Z0-9-]*:([a-z_]+)|request:([a-z]+):[a-z]+)@/u.exec(id);
  if (cs) return { family: 'stage-capacity', cause: cs[1] ? `stage-${cs[1]}` : cs[2] ?? `request-${cs[3]}` };
  return null;
}

/** A lever the sub's body registers: pull it once for this row · ok = done (the row's verify decides «verified» later). */
export type Lever = (rx: OwedRx, now: Date) => { readonly ok: boolean; readonly why: string };
export interface SubRxResult {
  readonly actor: string;
  readonly pulled: ReadonlyArray<{ readonly rx: string; readonly lever: string; readonly why: string }>;
  readonly handedUp: ReadonlyArray<{ readonly rx: string; readonly to: string | null; readonly why: string }>;
  readonly held: ReadonlyArray<{ readonly rx: string; readonly why: string }>;
  readonly incidents: ReadonlyArray<{ readonly organ: string; readonly why: string }>;
}

export { leverLogPath } from './lever-pulls.js';
const appendLine = (path: string, row: unknown): void => { mkdirSync(dirname(path), { recursive: true }); appendFileSync(path, `${JSON.stringify(row)}\n`); };

/** r1 should: the newest lever result already logged for this Rx row (intent · pulled · failed · held) — a crash between the lever and
 *  closeRx never pulls the same door twice on the next tick. */
function lastLeverResult(path: string, rx: string): string | null {
  if (!existsSync(path)) return null;
  let last: string | null = null;
  for (const l of readFileSync(path, 'utf8').split('\n')) {
    if (!l.includes(rx)) continue;
    try { const r = JSON.parse(l) as { rx?: string; result?: string }; if (r.rx === rx && r.result) last = r.result; } catch { /* torn line — skipped */ }
  }
  return last;
}

/** The sub's tick hook. `levers` = the lever ids this body has wired (absent id = handed up with the reason). Never throws for one row. */
export function subRxTick(o: { stateRoot: string; actor: string; now: Date; levers: Readonly<Record<string, Lever>>;
  policy?: RxLeverPolicy; authority?: (organ: string, id: string) => Authority | null; organIds?: readonly string[]; ledger?: ElanLedgerPolicy }): SubRxResult {
  const actor = o.actor.trim().toUpperCase();
  const pol = o.policy ?? loadRxLeverPolicy();
  const empty: SubRxResult = { actor, pulled: [], handedUp: [], held: [], incidents: [] };
  const table = pol.levers[actor];
  if (!table) return empty; // not a sub this table governs (DSP · others keep their own readers)
  const ledger = o.ledger ?? loadElanLedgerPolicy();
  const auth = o.authority ?? loadAuthority;
  const read = owedRx(o.stateRoot, actor, o.organIds);
  const at = o.now.toISOString(); const day = at.slice(0, 10);
  const incidents: Array<{ organ: string; why: string }> = [];
  for (const u of read.unreadable) {
    // one incident line per (actor · organ · day) — the act is 0 on that organ until the ledger reads again
    const file = join(dirname(rxPath(o.stateRoot, 'organ', { organ: u.organ }, ledger)), 'rx-read-incidents.jsonl');
    const key = `${actor}:${u.organ}:${day}`;
    const seen = existsSync(file) && readFileSync(file, 'utf8').includes(`"key":"${key}"`);
    if (!seen) appendLine(file, { at, key, actor, organ: u.organ, why: u.why, door: 'repair the torn line (the TC sweep and every reader stop on it)' });
    incidents.push(u);
  }
  const log = leverLogPath(o.stateRoot, actor);
  const pulled: Array<{ rx: string; lever: string; why: string }> = []; const handedUp: Array<{ rx: string; to: string | null; why: string }> = []; const held: Array<{ rx: string; why: string }> = [];
  const handUp = (r: OwedRx, why: string): void => {
    // the ledger's convention (kit/elan-ledger sweepRx): the chain stays whole · `step` = the index of the next owner after this one
    let i = r.step; while (i < r.succession.length && r.succession[i]!.toUpperCase() === actor) i += 1;
    const next = r.succession[i] ?? null;
    const row: RxRow = next
      ? { ...r, actor: next, step: i + 1, status: 'handoff', due: new Date(o.now.getTime() + ledger.rx.handoffDueMin * MIN_MS).toISOString(), at, why: `${actor}: ${why} → ${next}` }
      : { ...r, status: 'escalated', at, why: `${actor}: ${why} · succession spent` };
    const { organ, ...plain } = row as OwedRx;
    appendRx(rxPath(o.stateRoot, 'organ', { organ: r.organ }, ledger), [plain], () => ({ organ, owner: next ?? actor }));
    appendLine(log, { at, rx: r.id, result: 'handed-up', to: next, why });
    handedUp.push({ rx: r.id, to: next, why });
  };
  for (const r of read.rows) {
    const c = rxCauseOf(r.id);
    if (!c || !pol.families.includes(c.family) || !r.id.startsWith(`${pol.organ}:`)) continue; // not this hook's row
    const rule = table[c.cause];
    if (!rule) { handUp(r, `no lever for ${c.cause} in rx-levers.yaml`); continue; }
    if (rule.none !== undefined) { handUp(r, `no lever by design for ${c.cause}: ${rule.none}`); continue; }
    const a = auth(pol.organ, rule.authority);
    if (!a || a.owner !== actor) { handUp(r, `no authority for ${rule.lever} (coordinator-authority ${pol.organ}.${rule.authority} owner ${a?.owner ?? 'undeclared'})`); continue; }
    const fn = o.levers[rule.lever];
    if (!fn) { handUp(r, `lever ${rule.lever} not wired in ${actor}'s body`); continue; }
    const before = lastLeverResult(log, r.id);
    if (before === 'pulled') { closeRx(o.stateRoot, 'organ', { organ: r.organ }, { rx: r.id, by: actor, outcome: 'done', why: `${rule.lever}: pulled on an earlier tick (closed now)` }, o.now, ledger); pulled.push({ rx: r.id, lever: rule.lever, why: 'pulled on an earlier tick' }); continue; }
    if (before === 'intent') { handUp(r, `lever ${rule.lever} began on an earlier tick with no result logged (died mid-pull) — not pulled twice`); continue; }
    // #47378 r1 m1: one count over both doors (this hook ⊕ the own-breach door) — the authority's per_hour_max is the lever's, not the door's
    const used = leverPullsInHour(o.stateRoot, actor, rule.lever, o.now.getTime());
    if (a.perHourMax !== null && used.rx + used.self >= a.perHourMax) {
      held.push({ rx: r.id, why: `${rule.lever} ${a.perHourMax}/h reached — next tick` });
      appendLine(log, { at, rx: r.id, lever: rule.lever, result: 'held', why: 'per_hour_max reached' });
      continue;
    }
    appendLine(log, { at, rx: r.id, lever: rule.lever, result: 'intent' });
    let res: { ok: boolean; why: string };
    try { res = fn(r, o.now); } catch (e) { res = { ok: false, why: `lever threw: ${(e instanceof Error ? e.message : String(e)).slice(0, 200)}` }; }
    if (!res.ok) { appendLine(log, { at, rx: r.id, lever: rule.lever, result: 'failed', why: res.why }); handUp(r, `lever ${rule.lever} failed: ${res.why}`); continue; }
    appendLine(log, { at, rx: r.id, lever: rule.lever, result: 'pulled', why: res.why });
    closeRx(o.stateRoot, 'organ', { organ: r.organ }, { rx: r.id, by: actor, outcome: 'done', why: `${rule.lever}: ${res.why}` }, o.now, ledger);
    pulled.push({ rx: r.id, lever: rule.lever, why: res.why });
  }
  return { actor, pulled, handedUp, held, incidents };
}
