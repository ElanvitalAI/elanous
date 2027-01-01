// kit/elan-organ/self-breach-act — COORD-ACT-BODY-COMMON (대표 12-17 15:5x «몸이 없는 조율자 케이스 — 트레인? 판정 부분은? 몸을
// 만들어주세요» · 내부 문서 `TC-SUPER-ELAN` §3 B1 «슈퍼 등급 = 행동 문 관문» · §4.4).
// S: 12-17 TRAIN-MANAGER read «lands 14/h (≥30)» and «decide budget spent» 61× and acted 0 — its kpiOk was a control KPI (hot-file
//    churn) · JUDGE-BUTLER read greens 1–2/h (≥10) and only re-judged. Their levers (#47344 land-repair-lane · #47330 judge evidence
//    re-request) fire only when a TC row arrives — and TC itself had no act body, so the Claude OP pulled them by hand.
// C: a breached flow KPI must turn into a pull of the coordinator's OWN lever on its own tick, under the act-door contract (#47088 ·
//    #47280): undo written before the act · an hourly cap · a machine verify · refusal memory — and a breach with no lever left must
//    climb (TC → COS → OP) with the reason, never stay a report line.
// A: one deterministic step at the shared tick door (rx-levers-live subRxAtDoor · fail-open — every door v3 / v2 runs it):
//    flow breach (liaison primary KPI by name · target in force = phase ledger over agent.yaml) → verify the pulls whose settle window passed →
//    the lever table (graphs/policies/self-breach-levers.yaml · rx-levers shape) in order: authority owner = this actor · wired ·
//    no crash-intent · not settling · not refused this hour · under per_hour_max → undo file (snapshot) → intent row → pull → result row.
//    One successful pull per tick · a failed pull = the next lever in the same tick · nothing pulled → one Rx row up the escalate chain
//    per (actor · kpi · hour) with every skip reason. A torn self ledger = one incident, act 0. Unmeasured KPI = act 0 (never act blind).
// 세 얼굴: 관측 = <state>/elan/self-breach/<ACTOR>.jsonl (intent · pulled · failed · skipped · verified · unverified · escalated) ⊕
//   undo/<lever>-<at>.json / 판단 근거 = self-breach-levers.yaml ⊕ coordinator-authority.yaml (owner · per_hour_max · undo) ⊕ the
//   flow KPI against its target in force / 수복과 인계 = the undo file (the lever's snapshot before the act) · an unverified pull frees
//   the next lever after its settle window · no lever → Rx row (tc organ ledger) TC → COS → OP.
import { loopDirectoryId, organId } from '../../loop-agent/organ-id.js';
import { judgeGuards, judgeDemand, type judgeCap } from './judge-caps.js';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { dirname, join } from 'node:path';
import { appendRxOnce, loadElanLedgerPolicy, rxPath, rxRow, type ElanLedgerPolicy } from '../elan-ledger/index.js';
import type { Authority } from './rx-sub-hook.js';
import type { OwedRx } from './rx-actor.js';
import { leverPullsInHour, selfBreachLogPath } from './lever-pulls.js';

const MIN_MS = 60_000; // not-policy: unit conversion
const HOUR_MS = 60 * MIN_MS; // not-policy: «per hour» = 60 min
export const SELF_BREACH_POLICY_PATH = join(import.meta.dir, '../../../graphs/policies/self-breach-levers.yaml');
const AUTHORITY_ORGAN = 'tc'; // the coordinator decisions live under organs.tc (TC's sub-coordinators · coordinator-authority.yaml)
const AUTHORITY_PATH = join(import.meta.dir, '../../../graphs/policies/coordinator-authority.yaml');

/** An authority decision ⊕ its declared undo (what the undo file names) · null = not declared. */
export type SelfAuthority = Authority & { readonly undo: string | null };
export function loadSelfAuthority(organ: string, id: string, path = AUTHORITY_PATH): SelfAuthority | null {
  const { parse } = require('yaml') as typeof import('yaml');
  const doc = parse(readFileSync(path, 'utf8')) as { organs?: Record<string, { decisions?: Record<string, { owner?: unknown; per_hour_max?: unknown; undo?: unknown }> }> };
  const d = doc.organs?.[organ]?.decisions?.[id];
  if (!d || typeof d.owner !== 'string') return null;
  const cap = typeof d.per_hour_max === 'number' && Number.isFinite(d.per_hour_max) && d.per_hour_max >= 0 ? d.per_hour_max : null;
  const guards = judgeGuards(d);
  return { owner: organId(d.owner), guards, perHourMax: guards?.floor ?? cap, undo: typeof d.undo === 'string' ? d.undo : null };
}

export interface SelfLeverRule { readonly lever: string; readonly authority: string; readonly settleMin: number }
export interface SelfActorRule { readonly kpi: string; readonly roundsKpi?: string | null; readonly levers: readonly SelfLeverRule[]; readonly escalate: readonly string[] }
/** heldEveryMin (QW-3 · SELF-BREACH-HELD-ROW): a tick that cannot judge its flow KPI (suppressed behind an earlier front red · unmeasured)
 *  writes one `held` row with the reason at most this often — 12-18 06:27~08:08Z TRAIN-MANAGER was suppressed and its ledger stayed silent
 *  (no row = no observation). null = the key is absent (no held rows). */
export interface SelfBreachPolicy { readonly actors: Readonly<Record<string, SelfActorRule>>; readonly heldEveryMin?: number | null;
  /** SELF-BREACH-SILENCE-AND-RETRY: the same failure reason this many times in a row on one lever → one `unfit` hypothesis row
   *  («지렛대 부적합» · 12-18: one reason 54× and never a pattern) · null = the key is absent (no hypothesis rows). */
  readonly unfitAfterFailures?: number | null }

/** Parse the lever table (refused with every reason). */
export function parseSelfBreachPolicy(raw: unknown): { policy: SelfBreachPolicy | null; errors: string[] } {
  const errors: string[] = [];
  const doc = raw as { schema?: unknown; actors?: unknown; held_every_min?: unknown } | null;
  if (!doc || doc.schema !== 'self-breach-levers@1') return { policy: null, errors: ['schema must be self-breach-levers@1'] };
  if (!doc.actors || typeof doc.actors !== 'object') return { policy: null, errors: ['actors required'] };
  const actors: Record<string, SelfActorRule> = {};
  for (const [actor, r] of Object.entries(doc.actors as Record<string, { kpi?: unknown; rounds_kpi?: unknown; levers?: unknown; escalate?: unknown }>)) {
    if (!/^[A-Z][A-Z0-9-]*$/u.test(actor)) { errors.push(`actors.${actor}: an actor address (upper case)`); continue; }
    if (typeof r?.kpi !== 'string' || !/^[a-z][a-z0-9_]*$/u.test(r.kpi)) { errors.push(`actors.${actor}.kpi: a KPI name`); continue; }
    if (r.rounds_kpi !== undefined && (typeof r.rounds_kpi !== 'string' || !/^[a-z][a-z0-9_]*$/u.test(r.rounds_kpi))) { errors.push(`actors.${actor}.rounds_kpi: a KPI name`); continue; }
    const levers: SelfLeverRule[] = [];
    for (const [i, l] of (Array.isArray(r.levers) ? r.levers : []).entries()) {
      const x = l as { lever?: unknown; authority?: unknown; settle_min?: unknown };
      if (typeof x?.lever !== 'string' || !x.lever || typeof x.authority !== 'string' || !x.authority || typeof x.settle_min !== 'number' || !(x.settle_min > 0)) {
        errors.push(`actors.${actor}.levers[${i}]: lever ⊕ authority ⊕ settle_min > 0`); continue;
      }
      levers.push({ lever: x.lever, authority: x.authority, settleMin: x.settle_min });
    }
    if (!levers.length) errors.push(`actors.${actor}.levers: at least one lever`);
    const escalate = Array.isArray(r.escalate) ? r.escalate.filter((a): a is string => typeof a === 'string' && /^[A-Z][A-Z0-9-]*$/u.test(a)) : [];
    if (!escalate.length) errors.push(`actors.${actor}.escalate: at least one address`);
    actors[actor] = { kpi: r.kpi, ...(typeof r.rounds_kpi === 'string' ? { roundsKpi: r.rounds_kpi } : {}), levers, escalate };
  }
  const held = doc.held_every_min;
  if (held !== undefined && (typeof held !== 'number' || !Number.isFinite(held) || !(held > 0))) errors.push('held_every_min: a number > 0 (minutes)');
  const unfit = (doc as { unfit_after_failures?: unknown }).unfit_after_failures;
  if (unfit !== undefined && (typeof unfit !== 'number' || !Number.isInteger(unfit) || unfit < 2)) errors.push('unfit_after_failures: an integer ≥ 2');
  return errors.length ? { policy: null, errors } : { policy: { actors, heldEveryMin: typeof held === 'number' ? held : null, unfitAfterFailures: typeof unfit === 'number' ? unfit : null }, errors };
}
export function loadSelfBreachPolicy(path = SELF_BREACH_POLICY_PATH): SelfBreachPolicy {
  const { parse } = require('yaml') as typeof import('yaml');
  const r = parseSelfBreachPolicy(parse(readFileSync(path, 'utf8')));
  if (!r.policy) throw new Error(`self-breach-levers.yaml refused: ${r.errors.join(' · ')}`);
  return r.policy;
}

/** The flow KPI read (value null = unmeasured). */
export interface FlowRead { readonly kpi: string; readonly dir: 'at_least' | 'at_most'; readonly value: number | null; readonly target: number;
  /** why the value is null (QW-3): `upstream:<stage>` · `starved:<stages>` · `unmeasured` — the held row carries it */
  readonly held?: string; readonly front?: 'land'; readonly frontHeld?: true }
export const breached = (f: FlowRead): boolean | null => (f.value === null ? null : f.dir === 'at_least' ? f.value < f.target : f.value > f.target);
/** toward the target (or past it) since `before` */
const improved = (f: FlowRead, before: number): boolean => f.value !== null && (breached(f) === false || (f.dir === 'at_least' ? f.value > before : f.value < before));

/** A lever the actor's body wires. `snapshot` = what the undo needs (read BEFORE the act · written to the undo file first). */
export interface SelfLever {
  snapshot?(): unknown;
  pull(ctx: { readonly refusalCode?: string; readonly trainHistory?: readonly Record<string, unknown>[]; readonly prIds?: readonly number[]; readonly now: Date; readonly flow: FlowRead; readonly actor: string }): { readonly ok: boolean; readonly why: string };
  /** TRAIN-MANAGER-STACK-REBIND-LEVER (#47532 r1 m4): the lever's own machine check of a settled pull (its pulled row) — ANDed with the
   *  KPI verify · absent = the KPI alone. */
  verify?(pulled: { readonly at: string; readonly why: string }, now: Date): { readonly ok: boolean; readonly why: string };
  /** SELF-BREACH-SILENCE-AND-RETRY: the lever's own inputs as a short key (e.g. the order-pin limit in force) — a refusal this hour
   *  holds only while the inputs are the same; changed inputs (with the flow target in force) = pulled again. Absent = the target alone. */
  inputKey?(now: Date): string;
  /** An explicit no-candidates refusal remains in force until this lever's measured inputs change. */
  holdEmptyWhileUnchanged?: boolean;
}

export type SelfRowResult = 'intent' | 'pulled' | 'failed' | 'skipped' | 'verified' | 'unverified' | 'escalated' | 'held' | 'unfit';
export interface SelfRow { readonly budget?: ReturnType<typeof judgeCap>; readonly at: string; readonly actor: string; readonly kpi: string; readonly result: SelfRowResult; readonly lever?: string; readonly value?: number | null; readonly target?: number; readonly why?: string; readonly undo?: string; readonly ref?: string;
  /** the inputs a pull or refusal ran on (flow target in force | the lever inputKey) — a changed input lifts «refused this hour» */
  readonly input?: string }
export interface SelfBreachResult {
  readonly actor: string; readonly flow: FlowRead | null; readonly breached: boolean | null;
  readonly pulled: ReadonlyArray<{ readonly lever: string; readonly why: string; readonly undo: string | null }>;
  readonly failed: ReadonlyArray<{ readonly lever: string; readonly why: string }>;
  readonly skipped: ReadonlyArray<{ readonly lever: string; readonly why: string }>;
  readonly verified: ReadonlyArray<{ readonly lever: string; readonly ok: boolean; readonly why: string }>;
  readonly escalated: { readonly rx: string; readonly to: string; readonly why: string } | null;
  readonly incident: string | null;
  /** SELF-BREACH-SILENCE-AND-RETRY: hypothesis rows written this tick («지렛대 부적합» — the same failure reason N× in a row) */
  readonly unfit?: ReadonlyArray<{ readonly lever: string; readonly count: number; readonly why: string }>;
}

/** A failure reason without its moving parts (times · counts · PR numbers) — «the same reason» across ticks. */
export const failureKey = (why: string | undefined): string => (why ?? '').replace(/\d+/gu, '#').replace(/\s+/gu, ' ').trim().slice(0, 160);

export { selfBreachLogPath } from './lever-pulls.js';
/** absent = none · a torn line = throw (an unreadable ledger never frees a cap or a settle window — fail closed) */
function readRows(p: string): SelfRow[] {
  if (!existsSync(p)) return [];
  return readFileSync(p, 'utf8').split('\n').filter(l => l.trim()).map((l, i) => {
    try { return JSON.parse(l) as SelfRow; } catch { throw new Error(`${p} line ${i + 1} is torn`); }
  });
}
const append = (p: string, row: SelfRow): void => { mkdirSync(dirname(p), { recursive: true }); appendFileSync(p, `${JSON.stringify(row)}\n`); };

/** JUDGE-SELF-BREACH-ALIAS (12-21 19:4x KST · judge 0/h): #49137 made JUDGE-BUTLER an alias of REVIEW-LOOP, so organId() turned the
 *  butler's own door into REVIEW-LOOP's row (kpi review_oldest_queued_min ≠ greens_per_hour → flow null → «held» every tick) and the
 *  judge levers (landed core review · scene job · scene author · rerequest) were never pulled after 05:48Z. The lever table row of the
 *  address itself wins; an address with no row of its own still resolves through the alias. Pure. */
export function selfBreachActor(address: string, policy: SelfBreachPolicy): string {
  const raw = address.trim().toUpperCase();
  return Object.hasOwn(policy.actors, raw) ? raw : organId(raw);
}

/** One tick of the «own breach → own lever» door. Never throws for a lever (a thrown lever = a failed pull with its reason). */
export function selfBreachTick(o: {
  readonly stateRoot: string; readonly actor: string; readonly now: Date; readonly flow: FlowRead | null;
  readonly levers: Readonly<Record<string, SelfLever>>;
  /** the same door pulled by another path this hour (the TC-row hook's rx-levers log) — shares the cap and the settle window */
  readonly otherPulls?: (lever: string, nowMs: number) => { readonly count: number; readonly lastAt: string | null };
  readonly policy?: SelfBreachPolicy; readonly authority?: (organ: string, id: string) => SelfAuthority | Authority | null; readonly ledger?: ElanLedgerPolicy;
}): SelfBreachResult {
  const pol = o.policy ?? loadSelfBreachPolicy();
  const actor = selfBreachActor(o.actor, pol);
  const at = o.now.toISOString(); const nowMs = o.now.getTime();
  const out = { actor, flow: o.flow, breached: o.flow ? breached(o.flow) : null, pulled: [] as Array<{ lever: string; why: string; undo: string | null }>, failed: [] as Array<{ lever: string; why: string }>,
    skipped: [] as Array<{ lever: string; why: string }>, verified: [] as Array<{ lever: string; ok: boolean; why: string }>, escalated: null as SelfBreachResult['escalated'], incident: null as string | null,
    unfit: [] as Array<{ lever: string; count: number; why: string }> };
  const rule = pol.actors[actor];
  if (!rule) return out; // not an actor this table governs
  const p = selfBreachLogPath(o.stateRoot, actor);
  let rows: SelfRow[];
  try { rows = readRows(p); } catch (e) {
    out.incident = `${(e instanceof Error ? e.message : String(e)).slice(0, 200)} — act 0 until the line is repaired`;
    return out;
  }
  const flow = o.flow && o.flow.kpi === rule.kpi ? o.flow : null;
  // A land-stage deficit gets the repair lane first; it is not proof that main itself is red.
  const mainRed = actor === 'TRAIN-MANAGER' && flow?.kpi === 'train_throughput' && flow.front === 'land' && breached(flow) === true;
  if (!flow || flow.value === null) { // unmeasured (or another KPI) → never act blind · but say so (QW-3 held row)
    const every = pol.heldEveryMin ?? null;
    const lastHeld = rows.filter(r => r.result === 'held' && r.kpi === rule.kpi).at(-1);
    if (every !== null && (!lastHeld || nowMs - Date.parse(lastHeld.at) >= every * MIN_MS)) {
      const why = flow ? `${rule.kpi} not judged — ${flow.held ?? 'unmeasured'} · act 0` : `${rule.kpi} unmeasured (no reading${o.flow ? ` · got ${o.flow.kpi}` : ''}) · act 0`;
      append(p, { at, actor, kpi: rule.kpi, result: 'held', value: null, ...(flow ? { target: flow.target } : {}), why });
    }
    return out;
  }
  const settleOf = new Map(rule.levers.map(l => [l.lever, l.settleMin]));
  // ① verify the pulls whose settle window passed (one verdict per pull · the machine read of the same KPI)
  const judged = new Set(rows.filter(r => r.result === 'verified' || r.result === 'unverified').map(r => r.ref));
  for (const r of [...rows]) {
    if (r.result !== 'pulled' || !r.lever || judged.has(r.at + r.lever)) continue;
    const settle = settleOf.get(r.lever) ?? 0;
    if (nowMs - Date.parse(r.at) < settle * MIN_MS) continue;
    const kpiOk = typeof r.value === 'number' ? improved(flow, r.value) : breached(flow) === false;
    let own: { ok: boolean; why: string } | null = null;
    try { own = o.levers[r.lever]?.verify?.({ at: r.at, why: r.why ?? '' }, o.now) ?? null; } catch (e) { own = { ok: false, why: `own verify failed: ${(e instanceof Error ? e.message : String(e)).slice(0, 120)}` }; }
    const ok = kpiOk && (own?.ok ?? true);
    const why = `${flow.kpi} ${r.value ?? '?'} → ${flow.value} (target ${flow.dir === 'at_least' ? '≥' : '≤'} ${flow.target}) after ${settle} min${own ? ` · ${own.why}` : ''}`;
    const row: SelfRow = { at, actor, kpi: flow.kpi, result: ok ? 'verified' : 'unverified', lever: r.lever, value: flow.value, target: flow.target, why, ref: r.at + r.lever };
    append(p, row); rows.push(row); judged.add(row.ref!); out.verified.push({ lever: r.lever, ok, why });
  }
  if (breached(flow) !== true) return out;
  // ② the levers in order
  let demand: ReturnType<typeof judgeDemand> | undefined;
  const auth = o.authority ?? loadSelfAuthority;
  const hour = rows.filter(r => nowMs - Date.parse(r.at) < HOUR_MS && Date.parse(r.at) <= nowMs);
  const skip = (lever: string, why: string) => { out.skipped.push({ lever, why }); };
  // A land-stage deficit is not itself proof that main is broken. Try the repair lane first;
  // only its explicit no-candidates answer permits the other authorized, self-checking levers.
  const ordered = mainRed ? [...rule.levers].sort((a, b) => Number(b.lever === 'land-repair-lane') - Number(a.lever === 'land-repair-lane')) : rule.levers;
  let repairEmpty = false;
  for (const l of ordered) {
    if (actor === 'TRAIN-MANAGER' && flow.frontHeld && l.lever === 'land-repair-lane') {
      skip(l.lever, 'stage front is held — repair lane not pulled'); continue;
    }
    if (mainRed && l.lever !== 'land-repair-lane' && !repairEmpty) {
      skip(l.lever, 'land is the front red — repair lane has not established that it has no candidates'); continue;
    }
    const a = auth(AUTHORITY_ORGAN, l.authority);
    if (!a || organId(a.owner) !== organId(actor)) { skip(l.lever, `no authority (coordinator-authority ${AUTHORITY_ORGAN}.${l.authority} owner ${a?.owner ?? 'undeclared'})`); continue; }
    const fn = o.levers[l.lever];
    if (!fn) { skip(l.lever, `not wired in ${actor}'s body`); continue; }
    const mine = rows.filter(r => r.lever === l.lever);
    const last = mine.filter(r => r.result === 'intent' || r.result === 'pulled' || r.result === 'failed').at(-1);
    if (last?.result === 'intent' && nowMs - Date.parse(last.at) < HOUR_MS) { skip(l.lever, `began at ${last.at.slice(11, 16)}Z with no result logged (died mid-pull) — not pulled twice this hour`); continue; }
    const other = o.otherPulls?.(l.lever, nowMs) ?? { count: 0, lastAt: null };
    const lastAt = [mine.filter(r => r.result === 'pulled').at(-1)?.at, other.lastAt].filter((x): x is string => !!x).sort().at(-1);
    if (lastAt && nowMs - Date.parse(lastAt) < l.settleMin * MIN_MS) { skip(l.lever, `settling — pulled ${lastAt.slice(11, 16)}Z · verify after ${l.settleMin} min`); continue; }
    // SELF-BREACH-SILENCE-AND-RETRY: a refusal holds for the hour only while the inputs are the same (flow target in force ⊕ the
    // lever's own inputKey) — 12-18 the order pin stayed «refused this hour» after the phase moved its limit 4 → 6
    let input: string;
    try { input = `${flow.target}|${fn.inputKey?.(o.now) ?? ''}`; } catch (e) {
      skip(l.lever, `input read failed — not pulled: ${(e instanceof Error ? e.message : String(e)).slice(0, 140)}`); continue;
    }
    const lastOutcome = mine.filter(r => r.result === 'failed' || r.result === 'pulled').at(-1);
    const refused = lastOutcome?.result === 'failed' ? lastOutcome : undefined;
    const holdEmpty = fn.holdEmptyWhileUnchanged && refused?.why?.startsWith('nothing for the repair lane — churn heads in the hour:') && refused.input === input;
    if (refused && (holdEmpty || (hour.includes(refused) && (refused.input === undefined || refused.input === input)))) {
      if (mainRed && l.lever === 'land-repair-lane' && refused.why?.startsWith('nothing for the repair lane — churn heads in the hour:')) repairEmpty = true;
      skip(l.lever, `${holdEmpty ? 'refused while inputs unchanged' : 'refused this hour'} (${refused.at.slice(11, 16)}Z: ${(refused.why ?? '').slice(0, 140)})`); continue;
    }
    const pulls = hour.filter(r => r.lever === l.lever && r.result === 'pulled').length + other.count;
    const budget = a.guards && (demand ??= judgeDemand(o.stateRoot))(l.authority, a.guards, pulls);
    const cap = budget?.cap ?? a.perHourMax;
    if (cap !== null && pulls >= cap) {
      if (budget) append(p, { at, actor, kpi: flow.kpi, result: 'skipped', lever: l.lever, budget });
      skip(l.lever, `cap ${cap}/h reached`); continue;
    }
    // the undo first: the lever's own snapshot of what it may change (written 'wx' — never overwrites) before any act
    let undo: string | null = null;
    try {
      const snap = fn.snapshot ? fn.snapshot() : null;
      undo = join(dirname(p), 'undo', `${actor}-${l.lever}-${at.replace(/[:.]/gu, '')}-${process.pid}-${randomBytes(3).toString('hex')}.json`);
      mkdirSync(dirname(undo), { recursive: true });
      writeFileSync(undo, JSON.stringify({ at, actor, lever: l.lever, authority: l.authority, undo: 'undo' in a ? a.undo : null, snapshot: snap }), { flag: 'wx' });
    } catch (e) {
      const why = `undo snapshot failed — not pulled: ${(e instanceof Error ? e.message : String(e)).slice(0, 160)}`;
      const row: SelfRow = { at, actor, kpi: flow.kpi, result: 'failed', lever: l.lever, value: flow.value, target: flow.target, why, input };
      append(p, row); rows.push(row); hour.push(row); out.failed.push({ lever: l.lever, why }); continue;
    }
    append(p, { at, actor, kpi: flow.kpi, result: 'intent', budget, lever: l.lever, value: flow.value, target: flow.target, undo });
    let res: { ok: boolean; why: string };
    try { res = fn.pull({ now: o.now, flow, actor }); } catch (e) { res = { ok: false, why: `lever threw: ${(e instanceof Error ? e.message : String(e)).slice(0, 200)}` }; }
    const row: SelfRow = { at, actor, kpi: flow.kpi, budget, result: res.ok ? 'pulled' : 'failed', lever: l.lever, value: flow.value, target: flow.target, why: res.why, undo, input };
    append(p, row); rows.push(row); hour.push(row);
    if (res.ok) {
      out.pulled.push({ lever: l.lever, why: res.why, undo });
      if (mainRed && l.lever === 'land-repair-lane') for (const held of ordered) {
        if (held.lever !== l.lever) skip(held.lever, 'land is the front red — repair lane pulled first');
      }
      break;
    }
    out.failed.push({ lever: l.lever, why: res.why });
    if (mainRed && l.lever === 'land-repair-lane' && res.why.startsWith('nothing for the repair lane — churn heads in the hour:')) repairEmpty = true;
    // SELF-BREACH-SILENCE-AND-RETRY: the same reason N× in a row (since the lever last succeeded) → one hypothesis row per reason
    const n = pol.unfitAfterFailures ?? null;
    if (n !== null) {
      const since = mine.concat(row).filter(r => r.result === 'pulled' || r.result === 'failed' || r.result === 'unfit');
      const key = failureKey(res.why);
      let streak = 0;
      for (let i = since.length - 1; i >= 0 && since[i]!.result !== 'pulled'; i--) if (since[i]!.result === 'failed') { if (failureKey(since[i]!.why) === key) streak++; else break; }
      const told = since.some((r, i) => r.result === 'unfit' && r.ref === key && !since.slice(i + 1).some(x => x.result === 'pulled'));
      if (streak >= n && !told) {
        const why = `lever unfit hypothesis — ${l.lever} failed ${streak}× in a row for the same reason: ${(res.why ?? '').slice(0, 200)} · not the lever for this breach (check its precondition or retire it)`;
        const u: SelfRow = { at, actor, kpi: flow.kpi, result: 'unfit', lever: l.lever, value: flow.value, target: flow.target, why, ref: key };
        append(p, u); rows.push(u); out.unfit.push({ lever: l.lever, count: streak, why });
      }
    }
  }
  if (out.pulled.length) return out;
  // ③ no lever left while breached → one Rx row up the chain per (actor · kpi · hour) with every reason
  const reasons = [...out.skipped, ...out.failed].map(x => `${x.lever}: ${x.why}`).join(' · ') || 'no lever declared';
  const hourKey = at.slice(0, 13);
  const id = `tc:self-breach:${actor.toLowerCase()}:${flow.kpi}@${hourKey}`;
  if (rows.some(r => r.result === 'escalated' && r.ref === id)) return out;
  try {
    const ledger = o.ledger ?? loadElanLedgerPolicy();
    const [to, ...rest] = rule.escalate;
    const op = flow.dir === 'at_least' ? '>=' : '<=';
    const rx = rxRow({ id, elan: actor.toLowerCase(), kpi: flow.kpi, symptom: `${actor} ${flow.kpi} ${flow.value} (target ${op} ${flow.target}) breached · no own lever left`, actor: to!,
      door: `the stage lever above ${actor} (tc-stage-jam) — ${actor} had none left: ${reasons}`.slice(0, 900), due: new Date(nowMs + ledger.rx.handoffDueMin * MIN_MS).toISOString(),
      verify: `${flow.kpi} ${op} ${flow.target}`, succession: rest }, o.now, ledger);
    appendRxOnce(rxPath(o.stateRoot, 'organ', { organ: AUTHORITY_ORGAN }, ledger), [rx], () => ({ organ: AUTHORITY_ORGAN, owner: to }));
    append(p, { at, actor, kpi: flow.kpi, result: 'escalated', value: flow.value, target: flow.target, why: reasons.slice(0, 900), ref: id });
    out.escalated = { rx: id, to: to!, why: reasons };
  } catch (e) { out.incident = `escalation write failed: ${(e instanceof Error ? e.message : String(e)).slice(0, 200)}`; }
  return out;
}

/** The live flow read of a coordinator: its liaison primary KPI (= agent.yaml kpis[0]) measured on the situation snapshot · target in
 *  force = the OP phase ledger over the agent.yaml base (phasePolicies · the ORGAN-TARGET-FROM-PHASE-LEDGER read) · null = not a
 *  coordinator with a measured flow KPI. Never throws. */
export function liveFlowRead(agentId: string, address: string, stateRoot: string, now: Date, want?: string): FlowRead | null {
  try {
    const { loadLiaisonMap, SITUATION_FILE } = require('../liaison/index.js') as typeof import('../liaison/index.js');
    const { situationDir } = require('../liaison/live.js') as typeof import('../liaison/live.js');
    const { lintAgentDir } = require('../../loop-agent/v3/agent-yaml.js') as typeof import('../../loop-agent/v3/agent-yaml.js');
    const { cardsRoot } = require('../../loop-agent/card.js') as typeof import('../../loop-agent/card.js');
    const { valueAt } = require('../../loop-agent/v3/listed.js') as typeof import('../../loop-agent/v3/listed.js');
    const { phasePolicies } = require('../op-phase/live.js') as typeof import('../op-phase/live.js');
    const map = loadLiaisonMap();
    // JUDGE-SELF-BREACH-ALIAS (12-21 20:00 KST after #49258: the butler's row is back but «greens_per_hour unmeasured»): #49137 folded
    // JUDGE-BUTLER into REVIEW-LOOP, whose liaison row has no primary_kpi — the lever-table row's KPI stands in when the actor lists it.
    const row = map?.actors.get(organId(address));
    const primary = (want && row?.kpis[want] ? want : undefined) ?? row?.primaryKpi;
    if (!primary) return null;
    const compiled = lintAgentDir(join(cardsRoot(), agentId), { triggersDir: join(cardsRoot(), '..', 'triggers') }).compiled;
    const kpi = compiled?.kpis.find(k => k.name === primary); // #47378 r1 should: the primary by name, not by position
    if (!kpi) return null;
    const inForce = kpi.ref ? phasePolicies(organId(address), compiled?.policies ?? {}, stateRoot, now.getTime())[kpi.ref] : undefined;
    const target = typeof inForce === 'number' && Number.isFinite(inForce) ? inForce : kpi.target;
    const measure = map?.kpiTree.stages.find(s => s.owner === organId(address) && s.kpi === primary)?.measure
      ?? map?.kpiTree.stages.find(s => s.kpi === primary)?.measure;
    if (!measure) return { kpi: primary, dir: kpi.dir, value: null, target };
    const snap = JSON.parse(readFileSync(join(situationDir(stateRoot), SITUATION_FILE), 'utf8')) as unknown;
    const v = valueAt(snap, measure);
    return { kpi: primary, dir: kpi.dir, value: typeof v === 'number' && Number.isFinite(v) ? v : null, target };
  } catch { return null; }
}

/** One text line for the tick door (empty = nothing to say). */
export function selfBreachLine(r: SelfBreachResult | { error: string } | undefined): string {
  if (!r) return '';
  if ('error' in r) return `  자기 위반 문 오류: ${r.error}`;
  if (!r.pulled.length && !r.failed.length && !r.verified.length && !r.escalated && !r.incident) return '';
  return `  자기 위반 → 행동: ${r.flow?.kpi ?? '?'} ${r.flow?.value ?? '?'}/${r.flow?.target ?? '?'} · 당김 ${r.pulled.map(p => p.lever).join(', ') || 0} · 실패 ${r.failed.length} · 건너뜀 ${r.skipped.length} · 검증 ${r.verified.map(v => `${v.lever}:${v.ok ? 'ok' : 'miss'}`).join(', ') || 0}${r.escalated ? ` · 상향 ${r.escalated.to}` : ''}${r.incident ? ` · 사건 ${r.incident}` : ''}`;
}

/** A TC-row lever (rx-sub-hook Lever · the sub's own door) pulled on the actor's OWN breach: the row it reads is synthesized from the
 *  flow read (id self:<ACTOR>:<kpi>@<at> · verify = the KPI against its target in force) — the same door, no second body. */
export function fromRxLever(lever: (rx: OwedRx, now: Date) => { ok: boolean; why: string }, snapshot?: () => unknown): SelfLever {
  return {
    ...(snapshot ? { snapshot } : {}),
    pull: ({ now, flow, actor }) => {
      const op = flow.dir === 'at_least' ? '>=' : '<=';
      const at = now.toISOString();
      const rx = { kind: 'rx', id: `self:${actor}:${flow.kpi}@${at}`, elan: actor.toLowerCase(), kpi: flow.kpi, symptom: `${flow.kpi} ${flow.value} breached`, actor,
        door: 'self-breach', due: at, verify: `${flow.kpi} ${op} ${flow.target}`, succession: [], step: 0, status: 'open', at, organ: AUTHORITY_ORGAN } as OwedRx;
      return lever(rx, now);
    },
  };
}

const judgePorts = (stateRoot: string) => (require('./self-levers-judge.js') as typeof import('./self-levers-judge.js')).liveJudgePorts(stateRoot);
/** The outside readings of the review mix (accounts · quota) — absent = the live ones; a scene replaces them, never the decision. */
export type SelfLeverOutside = Parameters<typeof import('./rx-levers-bodies.js').liveReviewSwapPorts>[1];
const fromLiveRxLever = (leverId: string) => (stateRoot: string, actor: string, outside?: SelfLeverOutside): SelfLever | null => {
  const live = require('./rx-levers-live.js') as typeof import('./rx-levers-live.js');
  const l = live.liveLevers(actor, stateRoot, undefined, outside)[leverId];
  return l ? fromRxLever(l) : null;
};
/** #47378 r1 m2: the live lever bodies, by LEVER id (no actor address literal) — an actor gets the levers its self-breach-levers.yaml
 *  row names that have a body here (absent = «not wired» · the door hands the tick on with that reason). */
export const SELF_LEVER_BODIES: Readonly<Record<string, (stateRoot: string, actor: string, outside?: SelfLeverOutside) => SelfLever | null>> = {
  // TRAIN-MANAGER-ACT-BODY: the order pin (runtime lane pin) ⊕ the repair lane re-wake — a base≠main · draft · held PR is off both
  'land-order-pin': (stateRoot, actor) => {
    const t = require('./self-levers-train.js') as typeof import('./self-levers-train.js');
    return t.landOrderPinLever(t.liveOrderPinPorts(stateRoot), actor);
  },
  'land-repair-lane': (stateRoot, actor) => {
    const b = require('./rx-levers-bodies.js') as typeof import('./rx-levers-bodies.js');
    const t = require('./self-levers-train.js') as typeof import('./self-levers-train.js');
    return t.trainSelfLevers(t.liveOrderPinPorts(stateRoot), b.liveLandRepairPorts(stateRoot), actor)['land-repair-lane'] ?? null;
  },
  // JUDGE-BUTLER-ACT-BODY: core re-review (REVIEW-LOOP) · scene job (gate desk) · receipt re-request (DSP) · one defect row (TC)
  'landed-review-core-request': (stateRoot) => (require('./self-levers-judge.js') as typeof import('./self-levers-judge.js')).landedReviewCoreLever(judgePorts(stateRoot)),
  'judge-scene-request': (stateRoot) => (require('./self-levers-judge.js') as typeof import('./self-levers-judge.js')).judgeSceneRequestLever(judgePorts(stateRoot)),
  'judge-defect-bundle': (stateRoot) => (require('./self-levers-judge.js') as typeof import('./self-levers-judge.js')).judgeDefectBundleLever(judgePorts(stateRoot)),
  // TRAIN-MANAGER-STACK-REBIND-LEVER: a stacked PR over a merged-not-retargeted · closed · stalled base → own commits onto main
  'land-stack-rebind': (stateRoot) => {
    const t = require('./self-levers-train.js') as typeof import('./self-levers-train.js');
    return t.landStackRebindLever(t.liveStackRebindPorts(stateRoot));
  },
  // HAND-UTILIZATION-KPI-DSP-RUNDOCTOR: DSP claims ready cells for the idle-with-work seats · RUN-DOCTOR re-fires the hands stage owner's loop
  'idle-hand-claim-for': (stateRoot) => (require('../stage-capacity/levers.js') as typeof import('../stage-capacity/levers.js')).liveIdleHandClaimFor(stateRoot),
  'assigner-relaunch': (stateRoot) => (require('../stage-capacity/levers.js') as typeof import('../stage-capacity/levers.js')).liveAssignerRelaunch(stateRoot),
  // REVIEW-THROUGHPUT-KPI (대표 12-18 13:5x): the oldest queued review asks re-fired with another reviewer (stage-capacity table subjects)
  'review-queued-refire': (stateRoot, _actor, outside) => (require('../stage-capacity/levers.js') as typeof import('../stage-capacity/levers.js')).liveReviewQueuedRefire(stateRoot, outside),
  // REVIEW-THROUGHPUT-KPI: the review loop's own reviewer swap (rx-levers body) on its own throughput breach
  'reviewer-swap': fromLiveRxLever('reviewer-swap'),
  'judge-evidence-rerequest': fromLiveRxLever('judge-evidence-rerequest'),
  // BRD: the same roster refill used by the rights turn, followed by its predecessor re-judge.
  'brd-roster-pull': (stateRoot) => {
    const { releaseLedgerRoot, sameInstanceRoot } = require('../../instance/resolve.js') as typeof import('../../instance/resolve.js');
    const w = require('../../release-loop/working-version.js') as typeof import('../../release-loop/working-version.js');
    const { rosterRefill } = require('../work-pull/refill.js') as typeof import('../work-pull/refill.js');
    const { readRoster } = require('../work-pull/index.js') as typeof import('../work-pull/index.js');
    const { listChecklist } = require('../../release-loop/checklist.js') as typeof import('../../release-loop/checklist.js');
    const boards = () => {
      const current = w.workingBoardVersion();
      const next = w.nextScheduledVersion(current);
      const after = next ? w.nextScheduledVersion(next) : null;
      return { current, next, later: after ? [after] : [] };
    };
    return {
      snapshot: () => {
        if (!sameInstanceRoot(stateRoot, releaseLedgerRoot())) throw new Error('roster and release ledger differ');
        const b = boards();
        return { boards: b, roster: readRoster(stateRoot), checklists: [b.current, b.next, ...b.later].filter((v): v is string => !!v).map(v => ({ version: v, checklist: listChecklist(v) })) };
      },
      pull: ({ now }) => {
        const refill = rosterRefill(stateRoot, boards());
        if (!refill) return { ok: false, why: 'no eligible roster refill' };
        if (refill.review) return { ok: false, why: refill.why };
        const result = refill.apply(now);
        return { ok: result.ok, why: result.line };
      },
    };
  },
  'brd-ready-refill': fromLiveRxLever('brd-ready-refill'),
  // GATE-DESK-ACT-BODY: the gate desk's own room-request lever (rx-levers body) on its pregate_waiting breach
  'gate-room-request': fromLiveRxLever('gate-room-request'),
};
export function liveSelfLevers(address: string, stateRoot: string, policy: SelfBreachPolicy = loadSelfBreachPolicy(), outside?: SelfLeverOutside): Record<string, SelfLever> {
  const out: Record<string, SelfLever> = {};
  const actor = selfBreachActor(address, policy);
  for (const l of policy.actors[actor]?.levers ?? []) {
    const make = SELF_LEVER_BODIES[l.lever];
    const lever = make ? make(stateRoot, actor, outside) : null;
    if (lever) out[l.lever] = lever;
  }
  return out;
}

/** The shared tick door's call (fail-open · never throws): the flow read ⊕ the levers ⊕ the tick · null = not governed. */
export function liveSelfBreachTick(stateRoot: string, agentId: string, now = new Date(), makeLevers = liveSelfLevers): { result: SelfBreachResult | null; why: string | null } {
  try {
    agentId = loopDirectoryId(agentId);
    const policy = loadSelfBreachPolicy();
    const { readLoopAgentFacts } = require('../liaison/index.js') as typeof import('../liaison/index.js');
    const address = readLoopAgentFacts().find(x => x.id === agentId)?.address?.toUpperCase() ?? null;
    if (!address || !policy.actors[address]) return { result: null, why: null };
    // HAND-UTILIZATION-KPI-DSP-RUNDOCTOR · REVIEW-THROUGHPUT-KPI: a KPI the stage-capacity table carries for this actor (own stage throughput ≥
    // the back-solved target · idle-with-work · dead reviewers) is read from the table first — the liaison primary KPI otherwise
    const staged = (require('../stage-capacity/live.js') as typeof import('../stage-capacity/live.js')).stageFlowRead(stateRoot, address, policy.actors[address]!.kpi, now);
    const { withFileLockSync } = require('../../storage/file-lock.js') as typeof import('../../storage/file-lock.js');
    const log = selfBreachLogPath(stateRoot, address);
    mkdirSync(dirname(log), { recursive: true });
    return withFileLockSync(`${log}.lock`, () => ({ result: selfBreachTick({ stateRoot, actor: address, now, flow: staged ?? liveFlowRead(agentId, address, stateRoot, now, policy.actors[address]!.kpi), levers: makeLevers(address, stateRoot, policy), policy,
      otherPulls: rxLogPulls(stateRoot, address) }), why: null }), { breakDeadHolder: true, staleMs: Infinity });
  } catch (e) { return { result: null, why: `self-breach door failed: ${(e instanceof Error ? e.message : String(e)).slice(0, 200)}` }; }
}

/** The TC-row hook's pulls of a lever in the last hour (the shared count · lever-pulls.ts) — the own-breach door adds them to its own. */
export function rxLogPulls(stateRoot: string, actor: string): (lever: string, nowMs: number) => { count: number; lastAt: string | null } {
  return (lever, nowMs) => { const c = leverPullsInHour(stateRoot, actor, lever, nowMs); return { count: c.rx, lastAt: c.rxLastAt }; };
}
