// kit/elan-organ/rx-sub-hook — TC-RX-SUB-READER (내부 문서 `TC-SUPER-ELAN` §4.9 · 대표 12-17 «TC 는 서브 조율자를 거느리므로 설계가
// 잘되어야 · 시뮬레이션 월드에서 엣지 시나리오까지»). Slice 1 of the loop «TC prescription → sub action → verify».
// S: TC writes machine-verifiable rows to its sub-coordinators (stage-jam · subcoord) and wakes them with one mail line.
// C: no sub read those rows (only DSP read an organ ledger) — the prescription was a record; the TC sweep could only watch the due
//    pass and climb the ladder.
// Q: the smallest shared step that makes a sub act on its own row on its own tick, without a second judge?
// A: one hook at the start of the sub's tick (shared v3 door): owedRx (all organ ledgers · actor = this sub) → the lever table
//    (graphs/policies/rx-levers.yaml) → authority check (coordinator-authority.yaml decision owner = this sub) → pull ONE lever per row →
//    closeRx «done». No door → one structural card per family and cause. A failed pull follows succession with the
//    reason. A torn ledger = one incident line, act 0 on that organ. Verification stays the TC sweep's (verify on the row's KPI).
// 세 얼굴: 관측 = owedRx ⊕ <state>/elan/rx-levers/<ACTOR>.jsonl (each pull / hand-up) ⊕ rx-read-incidents.jsonl / 판단 근거 = the lever
//   table ⊕ the authority decision ⊕ its per_hour_max / 수복과 인계 = closeRx done → TC sweep verified · hand-up → COS → OP.
import { organId } from '../../loop-agent/organ-id.js';
import { withFileLockSync } from '../../storage/file-lock.js';
import { appendLine as appendReceipt, readRx } from '../elan-ledger/rx.js';
import { judgeGuards, judgeDemand } from './judge-caps.js';
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { appendRx, cardRx, closeRx, loadElanLedgerPolicy, rxPath, type ElanLedgerPolicy, type RxRow } from '../elan-ledger/index.js';
import { owedRx, type OwedRx } from './rx-actor.js';
import { leverHistory, leverLogPath, leverPullsInHour } from './lever-pulls.js';

const MIN_MS = 60_000; // not-policy: unit conversion
const HOUR_MS = 60 * MIN_MS; // not-policy: «per hour» = 60 min
export const RX_LEVERS_POLICY_PATH = join(import.meta.dir, '../../../graphs/policies/rx-levers.yaml');
const AUTHORITY_PATH = join(import.meta.dir, '../../../graphs/policies/coordinator-authority.yaml');

/** A table row: a lever ⊕ its authority · or `none` = no lever by design (carded once with that declared reason · TC-RX-LEVERS). */
export type LeverRule = { readonly lever: string; readonly authority: string; readonly none?: undefined } | { readonly none: string; readonly lever?: undefined; readonly authority?: undefined };
export interface RxLeverPolicy { readonly noActDoorTo?: string; readonly organ: string; readonly families: readonly string[]; readonly levers: Readonly<Record<string, Readonly<Record<string, LeverRule>>>> }
export interface Authority { readonly guards?: ReturnType<typeof judgeGuards>; readonly owner: string; readonly perHourMax: number | null }

/** Parse the lever table (refused with every reason). */
export function parseRxLeverPolicy(raw: unknown): { policy: RxLeverPolicy | null; errors: string[] } {
  const errors: string[] = [];
  const doc = raw as { schema?: unknown; no_act_door_to?: unknown; organ?: unknown; families?: unknown; levers?: unknown } | null;
  if (!doc || doc.schema !== 'rx-levers@1') return { policy: null, errors: ['schema must be rx-levers@1'] };
  if (typeof doc.organ !== 'string' || !doc.organ) errors.push('organ required');
  const target = doc.no_act_door_to;
  if (typeof target !== 'string' || !/^[A-Z][A-Z0-9-]*$/u.test(target)) errors.push('no_act_door_to: actor address required');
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
  return errors.length ? { policy: null, errors } : { policy: { noActDoorTo: target as string, organ: doc.organ as string, families, levers }, errors };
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
  const guards = judgeGuards(d);
  return { owner: organId(d.owner), guards, perHourMax: guards?.floor ?? (typeof d.per_hour_max === 'number' && d.per_hour_max >= 0 ? d.per_hour_max : null) };
}

/** The family and cause a TC row id names · null = not a lever-table row. */
export function rxCauseOf(id: string): { family: string; cause: string } | null {
  const order = /^tc:conductor:([a-z]+)@/u.exec(id);
  if (order && order[1] !== 'review') return { family: 'stage-capacity', cause: `stage-${order[1]}` };
  const sj = /^[a-z0-9-]+:stage-jam:[^:@]+:([^:@]+)@/u.exec(id);
  if (sj) return { family: 'stage-jam', cause: sj[1]! };
  const sc = /^[a-z0-9-]+:subcoord:([a-z-]+):[^@]+@/u.exec(id);
  if (sc) return { family: 'subcoord', cause: `subcoord-${sc[1]}` };
  // PIPELINE-STAGE-CAPACITY-OWNER: the capacity council's rows (kit/stage-capacity/council-node) — `tc:stage-capacity:stage:<id>@…` →
  // stage-<id> · `tc:stage-capacity:organ:<ACTOR>:<kpi>@…` → <kpi> · `tc:stage-capacity:request:<kind>:<stage>@…` → request-<kind>
  const cs = /^[a-z0-9-]+:stage-capacity:(?:stage:([a-z]+)|organ:[A-Z][A-Z0-9-]*:([a-z_]+)|request:([a-z]+):[a-z]+)@/u.exec(id);
  if (cs) return { family: 'stage-capacity', cause: cs[1] ? `stage-${cs[1]}` : cs[2] ?? `request-${cs[3]}` };
  const direct = /^[a-z0-9-]+:stage-capacity:([a-z_-]+)@/u.exec(id);
  return direct ? { family: 'stage-capacity', cause: direct[1]! } : null;
}

/** A lever the sub's body registers: pull it once for this row · ok = done (the row's verify decides «verified» later). */
export type Lever = (rx: OwedRx, now: Date) => { readonly ok: boolean; readonly why: string };
export interface SubRxResult {
  readonly actor: string;
  readonly carded?: readonly string[];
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
  const actor = organId(o.actor);
  const pol = o.policy ?? loadRxLeverPolicy();
  const table = pol.levers[actor];
  const ledger = o.ledger ?? loadElanLedgerPolicy();
  let demand: ReturnType<typeof judgeDemand> | undefined;
  const auth = o.authority ?? loadAuthority;
  const read = owedRx(o.stateRoot, actor, o.organIds, { includeEscalated: true });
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
  // TC owns conductor succession. Never replace its terminal verdict with a late owner receipt.
  const receipt = (r: OwedRx, outcome: 'done' | 'failed', why: string) => {
    if (!r.id.startsWith('tc:conductor:')) {
      closeRx(o.stateRoot, 'organ', { organ: r.organ }, { rx: r.id, by: actor, outcome: outcome === 'done' ? 'done' : 'no-effect', why }, o.now, ledger);
      return;
    }
    const file = rxPath(o.stateRoot, 'organ', { organ: r.organ }, ledger);
    withFileLockSync(`${file}.lock`, () => {
      const current = readRx(file).find(x => x.id === r.id);
      if (current?.status === 'open' && current.actor === actor) appendReceipt(file, { ...r, at, status: outcome, why });
    }, { breakDeadHolder: true });
  };
  const handUp = (r: OwedRx, why: string): void => {
    if (r.id.startsWith('tc:conductor:')) {
      receipt(r, 'failed', why);
      handedUp.push({ rx: r.id, to: 'TC', why });
      return;
    }
    // the ledger's convention (kit/elan-ledger sweepRx): the chain stays whole · `step` = the index of the next owner after this one
    let i = r.step; while (i < r.succession.length && organId(r.succession[i]!) === actor) i += 1;
    const next = r.succession[i] ?? null;
    const row: RxRow = next
      ? { ...r, actor: next, step: i + 1, status: 'handoff', due: new Date(o.now.getTime() + ledger.rx.handoffDueMin * MIN_MS).toISOString(), at, why: `${actor}: ${why} → ${next}` }
      : { ...r, status: 'escalated', at, why: `${actor}: ${why} · succession spent` };
    const { organ, ...plain } = row as OwedRx;
    appendRx(rxPath(o.stateRoot, 'organ', { organ: r.organ }, ledger), [plain], () => ({ organ, owner: next ?? actor }));
    appendLine(log, { at, rx: r.id, result: 'handed-up', to: next, why });
    handedUp.push({ rx: r.id, to: next, why });
  };
  const carded: string[] = [];
  const noDoor = (r: OwedRx, { family, cause }: { family: string; cause: string }, why: string): void => {
    const to = pol.noActDoorTo ?? ledger.rx.successionTail[0]!;
    const key = `no-act-door:${family}:${cause}`;
    try {
      // No originating mail id. Reserve zero for Rx and namespace the pair independently of row and actor.
      // Commit mail first. A retry after a crash can finish cardRx without sending another alert.
      const { openMsgStore, defaultMsgStorePath } = require('../../msg/msg-store.js') as typeof import('../../msg/msg-store.js');
      const store = openMsgStore(defaultMsgStorePath(o.stateRoot));
      try {
        store.postSlaAlertOnce({ messageId: 0, recipient: `rx:${family}`, stage: cause, target: to },
          { from: actor, to, kind: 'alert', intent: 'alert', refs: [`rx:${r.id}`, `cause:${cause}`], body: `no-act-door: ${family}:${cause} — ${why}` });
      } finally { store.close(); }
      const closed = cardRx(o.stateRoot, 'organ', { organ: r.organ },
        { rx: r.id, by: actor, card: key, to, why, no_act_door: why, seen: r }, o.now, ledger);
      if (closed) {
        carded.push(r.id);
        appendLine(log, { at, rx: r.id, result: 'carded', to, why, card: key });
      }
    } catch (e) {
      incidents.push({ organ: r.organ, why: `${r.id}: structural card failed: ${String(e)}` });
    }
  };
  for (const r of read.rows) {
    if (r.id.startsWith('tc:conductor:') && (r.status === 'escalated' || Date.parse(r.due) <= o.now.getTime())) continue;
    const c = rxCauseOf(r.id);
    if (!c || !pol.families.includes(c.family) || !r.id.startsWith(`${pol.organ}:`)) continue; // not this hook's row
    const rule = table?.[c.cause];
    if (r.id.startsWith('tc:conductor:') && rule?.lever !== r.door) { handUp(r, 'ordered door changed'); continue; }
    if (!rule) { noDoor(r, c, `no lever for ${c.cause} in rx-levers.yaml`); continue; }
    if (rule.none !== undefined) { noDoor(r, c, `no lever by design for ${c.cause}: ${rule.none}`); continue; }
    const a = auth(pol.organ, rule.authority);
    if (!a?.owner.trim()) { noDoor(r, c, `no authority owner for ${pol.organ}.${rule.authority}`); continue; }
    // A spent chain is eligible only for the structural card above. Never retry a pull or handoff.
    if (r.status === 'escalated') continue;
    if (organId(a.owner) !== actor) { handUp(r, `no authority for ${rule.lever} (coordinator-authority ${pol.organ}.${rule.authority} owner ${a?.owner ?? 'undeclared'})`); continue; }
    const fn = o.levers[rule.lever];
    if (!fn) { handUp(r, `lever ${rule.lever} not wired in ${actor}'s body`); continue; }
    const before = leverHistory(o.stateRoot, actor, 'rx-levers')
      .map(path => lastLeverResult(path, r.id)).find(result => result !== null);
    if (before === 'pulled') { receipt(r, 'done', `${rule.lever}: pulled on an earlier tick (closed now)`); pulled.push({ rx: r.id, lever: rule.lever, why: 'pulled on an earlier tick' }); continue; }
    if (before === 'intent') { handUp(r, `lever ${rule.lever} began on an earlier tick with no result logged (died mid-pull) — not pulled twice`); continue; }
    // #47378 r1 m1: one count over both doors (this hook ⊕ the own-breach door) — the authority's per_hour_max is the lever's, not the door's
    const used = leverPullsInHour(o.stateRoot, actor, rule.lever, o.now.getTime());
    const budget = a.guards && (demand ??= judgeDemand(o.stateRoot))(rule.authority, a.guards, used.rx + used.self);
    const cap = budget?.cap ?? a.perHourMax;
    if (cap !== null && used.rx + used.self >= cap) {
      held.push({ rx: r.id, why: `${rule.lever} ${cap}/h reached — next tick` });
      appendLine(log, { at, rx: r.id, lever: rule.lever, budget, result: 'held', why: 'per_hour_max reached' });
      continue;
    }
    appendLine(log, { at, rx: r.id, lever: rule.lever, budget, result: 'intent' });
    let res: { ok: boolean; why: string };
    try { res = fn(r, o.now); } catch (e) { res = { ok: false, why: `lever threw: ${(e instanceof Error ? e.message : String(e)).slice(0, 200)}` }; }
    if (!res.ok) { appendLine(log, { at, rx: r.id, lever: rule.lever, budget, result: 'failed', why: res.why }); handUp(r, `lever ${rule.lever} failed: ${res.why}`); continue; }
    appendLine(log, { at, rx: r.id, lever: rule.lever, budget, result: 'pulled', why: res.why });
    receipt(r, 'done', `${rule.lever}: ${res.why}`);
    pulled.push({ rx: r.id, lever: rule.lever, why: res.why });
  }
  return { actor, pulled, handedUp, held, incidents, ...(carded.length ? { carded } : {}) };
}
