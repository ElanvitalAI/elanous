// kit/elan-organ/subcoord-watch — TC-SUBCOORD-WATCH (내부 문서 `TC-SUPER-ELAN` §4.7 · §4.9 · 대표 12-17 13:5x «TC 는 서브 조율자를
// 거느리므로 설계가 잘되어야 합니다 · 시뮬레이션 월드에서 엣지 시나리오까지»).
// S: since #47064 TRAIN-MANAGER · REVIEW-LOOP · GATE-DESK · JUDGE-BUTLER report up to TC — but TC read none of their ticks.
// C: 12-17 14:2x live: train-manager last-tick `kpi 0 · kpiOk true · kpiLine «lands_per_hour 12 /h (target ≥ 50)»` — the sub says green
//    at 12/50 (its own line says red) AND its target 50 is not the phase target in force (30). Nobody caught either.
// A: one pure check per sub on its own last tick (the facts it publishes · no second measurement): stalled → deputy Rx · misjudge (its
//    kpiOk vs its own line) → one defect cell · off-phase target → one defect cell ⊕ Rx to the sub · breached with nothing acted for
//    idle_ticks TC ticks → Rx to the sub. Every Rx verify reads a number this module computes again on the next tick.
// 세 얼굴: 관측 = organ-observe.json `subcoords` ⊕ <state>/elan/organs/tc/subcoord-watch.json / 판단 근거 = the sub's own last tick ⊕
//   the phase targets ⊕ tc-stage-jam.yaml subcoords / 수복과 인계 = Rx rows (sub · deputy · ladder COS → OP) ⊕ defect cells (cell door).
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { appendRxOnce, rxRow, type ElanLedgerPolicy } from '../elan-ledger/index.js';
import type { OrganMailPort } from './coordinator-observe.js';
import type { OrganSpec } from './spec.js';
import type { StageJamPolicy, StageTargets } from './stage-jam.js';
import { superFirstSuccession } from './super-cover.js';

const MIN_MS = 60_000; // not-policy: unit conversion

/** A sub-coordinator's own last tick (the fields TC reads) · null = no tick file. */
export interface SubTick { readonly ageMin: number | null; readonly kpiOk: boolean | null; readonly kpiLine: string | null;
  /** r1b m-b: the acts of its last tick · null = absent / not a count or a list (unmeasured — never read as «acted 0») */
  readonly acted: number | null;
  /** the shared loop-liveness verdict (kit/mail-door/loop-liveness · liaison-map sla × policy) — live reads it · absent = the table bound */
  readonly live?: boolean;
  /** the sub's declared beat (agent.yaml wake): `event` = a state-changed trigger (it ticks only when an input changes — e.g. RAIL-CANARY on
   *  install.json) · `clock` / absent = a time beat. An event sub is silent only when an input event is unanswered (OP 12-17 13:3x). */
  readonly cadence?: 'event' | 'clock';
  /** event subs: minutes since the newest input event that came AFTER its last tick · null = no unanswered event */
  readonly unansweredEventAgeMin?: number | null;
  /** event subs: the sub's own promise — its trigger fires within cooldown_min + max_wait_min of an input change */
  readonly answerByMin?: number;
  /** r1 m4: the tick file is absent / unreadable — the KPI fields are unmeasured, the liveness evidence (input events · loop-liveness)
   *  is still read and judged (a missing tick is no excuse for a missed event) */
  readonly tick?: 'absent' | 'unreadable' }
export interface KpiLineParse { readonly name: string; readonly value: number; readonly op: '>=' | '<=' | '>' | '<' | '=='; readonly target: number }

const OP_OF: Readonly<Record<string, KpiLineParse['op']>> = { '≥': '>=', '>=': '>=', '≤': '<=', '<=': '<=', '>': '>', '<': '<', '=': '==' };
/** `lands_per_hour 12 /h (target ≥ 50)` · `review_waiting 0 건 (목표 ≤ 0) 충족` → name · value · op · target (null = not a KPI line). */
export function parseKpiLine(line: string | null | undefined): KpiLineParse | null {
  const m = /^([A-Za-z_][\w:.-]*)\s+(-?\d+(?:\.\d+)?)\b[^(]*\((?:target|목표)\s*(≥|≤|>=|<=|>|<|=)\s*(-?\d+(?:\.\d+)?)\)/u.exec((line ?? '').trim());
  return m ? { name: m[1]!, value: Number(m[2]), op: OP_OF[m[3]!]!, target: Number(m[4]) } : null;
}
export const lineHolds = (k: KpiLineParse): boolean =>
  k.op === '>=' ? k.value >= k.target : k.op === '<=' ? k.value <= k.target : k.op === '>' ? k.value > k.target : k.op === '<' ? k.value < k.target : k.value === k.target;

export type SubFinding =
  | { readonly kind: 'stalled'; readonly sub: string; readonly ageMin: number; readonly beat: 'event' | 'clock' }
  | { readonly kind: 'misjudge'; readonly sub: string; readonly said: boolean; readonly line: string }
  | { readonly kind: 'off-phase'; readonly sub: string; readonly kpi: string; readonly subTarget: number; readonly phaseTarget: number }
  | { readonly kind: 'idle'; readonly sub: string; readonly line: string; readonly idleTicks: number };

/** Pure: one sub's tick → its findings ⊕ the facts the Rx verify reads next tick. `idle` = TC ticks in a row breached ∧ acted 0. */
export function judgeSub(sub: string, t: SubTick | null, targets: StageTargets, stalledMaxMin: number, idleRun: number, idleTicks: number, eventGraceMin = 0):
  { findings: SubFinding[]; facts: Record<string, number>; breachedIdle: boolean; unmeasured: string[] } {
  const findings: SubFinding[] = []; const facts: Record<string, number> = {}; const unmeasured: string[] = [];
  if (!t) return { findings, facts, breachedIdle: false, unmeasured };
  // r1 m1: organ_stalled:<SUB> is THIS rule's verdict (silent → minutes silent, at least the bound · answered → 0), so the stage owner
  // reroute (stage-jam liveOnFacts) and the stalled row's verify read the same liveness fact — never the doctor's separate number
  if (t.cadence === 'event') {
    // an event-beat sub (state-changed trigger) is silent only when an input event waits unanswered past the bound — a quiet input
    // is not a stall, however old the last tick (RAIL-CANARY ticks per new install, not per hour)
    // the bound = the sub's own trigger promise (cooldown + max_wait) ⊕ the table grace — a missed event, not an old tick
    const age = t.unansweredEventAgeMin ?? null;
    if (age !== null && age >= (t.answerByMin ?? stalledMaxMin) + eventGraceMin) findings.push({ kind: 'stalled', sub, ageMin: Math.round(age), beat: 'event' });
  } else if (t.ageMin !== null || t.live === false) {
    // one liveness rule: the shared loop-liveness verdict when the reader has it (per-sub SLA), else the table bound
    if (t.live === false || (t.live === undefined && t.ageMin! >= stalledMaxMin)) findings.push({ kind: 'stalled', sub, ageMin: Math.round(t.ageMin ?? stalledMaxMin), beat: 'clock' });
  }
  const silent = findings.find(f => f.kind === 'stalled');
  if (silent || t.cadence === 'event' || t.ageMin !== null) facts[`organ_stalled:${sub}`] = silent ? Math.max(silent.ageMin, stalledMaxMin) : 0;
  // the stalled row's verify reads this (1 = silent by the same rule that raised it · 0 = answered) — never a second threshold
  facts[`subcoord_silent:${sub}`] = findings.some(f => f.kind === 'stalled') ? 1 : 0;
  const k = parseKpiLine(t.kpiLine);
  if (!k) return { findings, facts, breachedIdle: false, unmeasured };
  const truth = lineHolds(k);
  // r1 m5 ⊕ r1b m-d: a tick that lost its trust (stalled · unknown age · a clock tick past the bound) is unmeasured for EVERY KPI
  // judgement — misjudge · off-phase · idle — and gives no verify fact (its kpiOk, its line and its acts may be from another moment;
  // an absent fact = unmeasured, never «verified»)
  const fresh = !silent && t.ageMin !== null && (t.cadence === 'event' || t.ageMin < stalledMaxMin);
  if (!fresh) { unmeasured.push(`kpi:${sub}`); return { findings, facts, breachedIdle: false, unmeasured }; }
  // r1b m-c: kpiOk null = the sub said nothing — the misjudge fact is left out (a 0 would verify a misjudge row on no evidence)
  if (t.kpiOk !== null) facts[`subcoord_kpi_misjudge:${sub}`] = t.kpiOk !== truth ? 1 : 0;
  else unmeasured.push(`kpiOk:${sub}`);
  if (t.kpiOk !== null && t.kpiOk !== truth) findings.push({ kind: 'misjudge', sub, said: t.kpiOk, line: t.kpiLine! });
  const phase = targets[k.name];
  if (typeof phase === 'number' && Number.isFinite(phase)) {
    facts[`subcoord_target_gap:${sub}`] = Math.abs(k.target - phase);
    if (k.target !== phase) findings.push({ kind: 'off-phase', sub, kpi: k.name, subTarget: k.target, phaseTarget: phase });
  }
  // the sub's KPI re-judged on its own line (never its kpiOk) — breached with nothing acted
  facts[`subcoord_breached:${sub}`] = truth ? 0 : 1;
  // r1b m-b: acts unknown = idle unmeasured (no idle count, no idle Rx) — «행동 0» is written only on a counted 0
  if (t.acted === null) unmeasured.push(`acted:${sub}`);
  const breachedIdle = !truth && t.acted === 0;
  if (breachedIdle && idleRun + 1 >= idleTicks) findings.push({ kind: 'idle', sub, line: t.kpiLine!, idleTicks: idleRun + 1 });
  return { findings, facts, breachedIdle, unmeasured };
}

/** r1 m3: the first unanswered input event since the sub's last tick is kept (not the newest mtime) — an input that keeps changing
 *  faster than the promise never resets the clock. prev = the kept record · null result = no unanswered event (answered / no input). */
export interface UnansweredMark { readonly lastTickMs: number | null; readonly firstMs: number }
export function firstUnanswered(prev: UnansweredMark | undefined, lastTickMs: number | null, newestMs: number | null): UnansweredMark | null {
  if (newestMs === null || (lastTickMs !== null && newestMs <= lastTickMs)) return null;
  return prev && prev.lastTickMs === lastTickMs ? { lastTickMs, firstMs: Math.min(prev.firstMs, newestMs) } : { lastTickMs, firstMs: newestMs };
}

/** Live: the sub's last-tick.json (the loop runtime's own record) — age from `at` · kpiOk · kpiLine · acted count. r1 m4: an absent or
 *  unreadable tick file still reads the liveness evidence (input events · loop-liveness) · null = no evidence at all.
 *  `marks` = the file keeping each sub's first unanswered event (r1 m3 · beside the organ ledger) · absent = not kept. */
export function liveSubTick(stateRoot: string, address: string, now: Date, live?: (address: string) => boolean, o: { readonly marks?: string; readonly repoRoot?: string } = {}): SubTick | null {
  const { loopAgentIdOf } = require('../../loops/msg-wake.js') as typeof import('../../loops/msg-wake.js');
  const id = loopAgentIdOf(address) ?? address.toLowerCase();
  const path = join(stateRoot, 'loop-agents', id, 'last-tick.json');
  type TickFile = { at?: unknown; kpiOk?: unknown; kpiLine?: unknown; acted?: unknown };
  const read = (): { d: TickFile | null; tick?: 'absent' | 'unreadable' } => {
    if (!existsSync(path)) return { d: null, tick: 'absent' };
    try { const v = JSON.parse(readFileSync(path, 'utf8')) as unknown; return v && typeof v === 'object' ? { d: v as TickFile } : { d: null, tick: 'unreadable' }; }
    catch { return { d: null, tick: 'unreadable' }; }
  };
  const { d, tick } = read();
  const at = typeof d?.at === 'string' ? Date.parse(d.at) : NaN;
  const lastTickMs = Number.isFinite(at) ? at : null;
  const cad = subCadence(id, stateRoot, lastTickMs, now, o.repoRoot);
  let unanswered = cad.unansweredEventAgeMin;
  if (cad.cadence === 'event' && o.marks) {
    let all: Record<string, UnansweredMark> = {};
    let readable = true;
    // no file yet, or one that is not JSON = start over · a file that is there but could not be read is not ours to empty
    try { all = JSON.parse(readFileSync(o.marks, 'utf8')) as Record<string, UnansweredMark>; }
    catch (e) { readable = e instanceof SyntaxError || (e as NodeJS.ErrnoException).code === 'ENOENT'; }
    const m = firstUnanswered(all[id], lastTickMs, cad.newestInputMs ?? null);
    if (m) all[id] = m; else delete all[id];
    unanswered = m ? Math.max(0, (now.getTime() - m.firstMs) / MIN_MS) : null;
    if (readable) try { mkdirSync(dirname(o.marks), { recursive: true }); const tmp = `${o.marks}.${process.pid}.tmp`; writeFileSync(tmp, JSON.stringify(all)); renameSync(tmp, o.marks); } catch { /* the next read starts from the newest mtime */ }
  }
  const lv = live ? live(address) : undefined;
  // no tick file: an event sub is judged on its unanswered input (r1 m4) · a clock sub has no tick of its own to be late against (a body
  // never installed on this root is not «stalled» — the loop-liveness verdict without a tick is no evidence) = nothing to judge
  if (!d && (cad.cadence !== 'event' || unanswered === null || unanswered === undefined)) return null;
  const { newestInputMs: _n, ...cadence } = cad;
  return { ageMin: lastTickMs !== null ? Math.max(0, (now.getTime() - lastTickMs) / MIN_MS) : null, kpiOk: typeof d?.kpiOk === 'boolean' ? d.kpiOk : null,
    kpiLine: typeof d?.kpiLine === 'string' ? d.kpiLine : null, acted: Array.isArray(d?.acted) ? d.acted.length : typeof d?.acted === 'number' && Number.isInteger(d.acted) && d.acted >= 0 ? d.acted : null,
    ...(lv !== undefined ? { live: lv } : {}), ...cadence, ...(cad.cadence === 'event' ? { unansweredEventAgeMin: unanswered ?? null } : {}), ...(tick ? { tick } : {}) };
}

/** The sub's declared beat from its own agent.yaml wake trigger: a `state-changed` predicate = event beat (its input files' newest
 *  mtime after the last tick = an unanswered event) · anything else (cron · threshold · any) = clock beat (loop-liveness decides). */
export function subCadence(id: string, stateRoot: string, lastTickMs: number | null, now: Date, repoRoot = join(import.meta.dir, '../../..')):
  { cadence: 'event' | 'clock'; unansweredEventAgeMin?: number | null; answerByMin?: number; newestInputMs?: number | null } {
  try {
    const { parse } = require('yaml') as typeof import('yaml');
    const doc = parse(readFileSync(join(repoRoot, 'graphs', 'loop-agents', id, 'agent.yaml'), 'utf8')) as { wake?: { trigger?: { condition?: { predicate?: { kind?: unknown; parts?: unknown }; cooldown_min?: unknown; max_wait_min?: unknown } } } };
    const cond = doc.wake?.trigger?.condition;
    const pred = cond?.predicate;
    const minOf = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0);
    if (!pred || pred.kind !== 'state-changed' || !Array.isArray(pred.parts)) return { cadence: 'clock' };
    const { expandTemplate } = require('../../loops/trigger-registry.js') as typeof import('../../loops/trigger-registry.js');
    const { seatStateRoot } = require('../../loop-agent/bodies/run-lifecycle-shared.js') as typeof import('../../loop-agent/bodies/run-lifecycle-shared.js');
    const { statSync } = require('node:fs') as typeof import('node:fs');
    let newest: number | null = null;
    for (const part of pred.parts as Array<{ file?: unknown }>) {
      if (typeof part?.file !== 'string') continue;
      try { const m = statSync(expandTemplate(part.file, { stateRoot, seatState: seatStateRoot() }, '')).mtimeMs; if (newest === null || m > newest) newest = m; } catch { /* an absent input is no event */ }
    }
    const unanswered = newest !== null && (lastTickMs === null || newest > lastTickMs) ? Math.max(0, (now.getTime() - newest) / MIN_MS) : null;
    return { cadence: 'event', unansweredEventAgeMin: unanswered, answerByMin: minOf(cond?.cooldown_min) + minOf(cond?.max_wait_min), newestInputMs: newest };
  } catch { return { cadence: 'clock' }; }
}

/** r1 m2: work the per-tick cap held back is KEPT and published first on the next tick (lost 0 — even when the finding cleared meanwhile:
 *  a defect seen is a defect to fix · a carried Rx whose verify already holds is verified by the same tick's sweep). */
export type SubCarry =
  | { readonly key: string; readonly what: 'rx'; readonly actor: string; readonly kpi: string; readonly symptom: string; readonly door: string; readonly verify: string }
  | { readonly key: string; readonly what: 'cell'; readonly cellId: string; readonly title: string; readonly body: string };
/** r1b m-f: a wake line the mail port did not take (false · threw) — kept and re-sent every tick until the port takes it (the port's
 *  dedupe key makes a retry after a lost «true» a no-op · duplicates 0). */
export interface SubUnsent { readonly to: string; readonly body: string; readonly key: string }
export interface SubWatchState { idle: Record<string, number>; heads: Record<string, string>; cells: Record<string, string>; carry: SubCarry[]; unsent: SubUnsent[] }
export interface SubWatchObservation { readonly findings: readonly SubFinding[]; readonly rows: readonly string[]; readonly cells: readonly string[]; readonly deferred: number;
  /** r1b m-b · m-c · m-d: what this tick could not judge (`kpi:<SUB>` stale/unknown-age tick · `acted:<SUB>` · `kpiOk:<SUB>`) */
  readonly unmeasured?: readonly string[];
  /** r1b m-f: wake lines still waiting for the mail port */
  readonly unsent?: number }

/** The sub facts for this tick (the sweep reads them before the step writes) — one read per sub. */
export function subWatchInputs(p: StageJamPolicy, read: (sub: string) => SubTick | null): Record<string, SubTick | null> {
  return Object.fromEntries((p.subcoords?.watch ?? []).map(s => [s, read(s)]));
}
/** The verify facts of the sub rows (computed on this tick's sub ticks · no state). */
export function subWatchFacts(p: StageJamPolicy, ticks: Readonly<Record<string, SubTick | null>>, targets: StageTargets): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [s, t] of Object.entries(ticks)) Object.assign(out, judgeSub(s, t, targets, p.ownerStalledMaxMin, 0, Number.MAX_SAFE_INTEGER, p.subcoords?.eventGraceMin ?? 0).facts);
  return out;
}

export function subWatchStep(o: { spec: OrganSpec; now: Date; rxFile: string; policy: StageJamPolicy; ticks: Readonly<Record<string, SubTick | null>>; targets: StageTargets;
  ledger: ElanLedgerPolicy; mail?: OrganMailPort; link: (a: string) => { deputy: string | null; up: string | null } }): SubWatchObservation | null {
  const sc = o.policy.subcoords;
  if (!sc) return null;
  const sp = join(dirname(o.rxFile), 'subcoord-watch.json');
  let st: SubWatchState = { idle: {}, heads: {}, cells: {}, carry: [], unsent: [] };
  try { const r = JSON.parse(readFileSync(sp, 'utf8')) as Partial<SubWatchState>; st = { idle: r.idle ?? {}, heads: r.heads ?? {}, cells: r.cells ?? {}, carry: Array.isArray(r.carry) ? r.carry : [], unsent: Array.isArray(r.unsent) ? r.unsent : [] }; } catch { /* first tick */ }
  const at = o.now.toISOString(); const self = o.spec.id.toUpperCase();
  const findings: SubFinding[] = []; const live = new Set<string>(); const unmeasured: string[] = [];
  for (const sub of sc.watch) {
    const j = judgeSub(sub, o.ticks[sub] ?? null, o.targets, o.policy.ownerStalledMaxMin, st.idle[sub] ?? 0, sc.idleTicks, sc.eventGraceMin);
    unmeasured.push(...j.unmeasured);
    // r1c: an unmeasured tick (acts unknown · stale tick) breaks the run — «idle_ticks in a row» means confirmed ticks in a row, so
    // «breached·0 → unmeasured → breached·0» never prescribes (the run restarts after the gap)
    st.idle[sub] = j.breachedIdle ? (st.idle[sub] ?? 0) + 1 : 0;
    for (const f of j.findings) { findings.push(f); live.add(`${f.kind}:${f.sub}`); }
  }
  // a head lives while its finding repeats — a cleared finding re-opens a fresh head (and a fresh cell key) next time
  for (const k of Object.keys(st.heads)) if (!live.has(k)) delete st.heads[k];
  for (const k of Object.keys(st.cells)) if (!live.has(k)) delete st.cells[k];
  const rows: string[] = []; const cells: string[] = []; let budget = sc.perTickMax; let deferred = 0;
  const carried = st.carry.splice(0);
  const hold = (c: SubCarry) => { deferred += 1; if (!st.carry.some(x => x.what === c.what && x.key === c.key)) st.carry.push(c); };
  // r1b m-f: the wake line — a port that says false or throws keeps the line in `unsent` (re-sent first next tick · same key)
  const wake = (u: SubUnsent): void => {
    let ok = false;
    try { ok = o.mail?.notify ? o.mail.notify(u.to, self, u.body, u.key) !== false : false; } catch { ok = false; }
    if (!ok && !st.unsent.some(x => x.key === u.key)) st.unsent.push(u);
  };
  for (const u of st.unsent.splice(0)) wake(u);
  const rx = (key: string, actor: string, kpi: string, symptom: string, door: string, verify: string) => {
    if (st.heads[key]) return;
    if (budget <= 0) { hold({ key, what: 'rx', actor, kpi, symptom, door, verify }); return; }
    // SUPER-COORDINATOR-COVERS-SUBS: the silent / idle sub's super (liaison up — TC for its subs) is the first successor, then the policy
    // chain — a relaunch the reviver could not do comes back to the super that owns the sub, never straight past it to COS
    const subject = key.slice(key.indexOf(':') + 1);
    budget -= 1; st.heads[key] = at;
    const id = `${o.spec.id}:subcoord:${key}@${at}`;
    const row = rxRow({ id, elan: self, kpi, symptom, actor, door, due: new Date(o.now.getTime() + o.policy.dueMin * MIN_MS).toISOString(), verify,
      succession: superFirstSuccession(o.policy.succession, o.link(subject).up, actor) }, o.now, o.ledger);
    appendRxOnce(o.rxFile, [row], () => ({ organ: o.spec.id, unit: `subcoord:${key}`, since: at, owner: actor }));
    wake({ to: actor, body: `[${self} 처방 · 하위 조율자] ${symptom} · 문 ${door} · 기한 ${row.due} · 검증 ${verify} · 원장 ${id}`, key: `subcoord:${id}` });
    rows.push(id);
  };
  const cell = (key: string, cellId: string, title: string, body: string) => {
    if (st.cells[key]) return;
    if (budget <= 0) { hold({ key, what: 'cell', cellId, title, body }); return; }
    // r1b m-e: no cell door / a refusing door → the cell stays carried (next tick again) — it leaves the carry only when filed
    if (!o.mail?.fileGoal || o.mail.fileRoom?.() === false) { hold({ key, what: 'cell', cellId, title, body }); return; }
    budget -= 1;
    let got: string | null = null;
    try { got = o.mail.fileGoal(cellId, title, self, `ledger:${o.spec.id}:subcoord:${key}`, body, `${title} — the sub-coordinator reads its own line and the phase ledger (TC-SUBCOORD-WATCH)`); } catch { got = null; }
    if (got) { st.cells[key] = got; cells.push(got); } else hold({ key, what: 'cell', cellId, title, body });
  };
  // the carry goes first (oldest work first) — then this tick's findings
  for (const c of carried) { if (c.what === 'rx') rx(c.key, c.actor, c.kpi, c.symptom, c.door, c.verify); else cell(c.key, c.cellId, c.title, c.body); }
  const stalledNow = new Set(findings.filter(f => f.kind === 'stalled').map(f => f.sub.toUpperCase()));
  for (const f of findings) {
    const key = `${f.kind}:${f.sub}`;
    if (f.kind === 'stalled') {
      // the sub's body is silent: its deputy holds its STAGE until it ticks again (the stage rows already reroute · stage-jam-live) and
      // the reviver (subcoords.revive_by · RUN-DOCTOR) relaunches its loop — the row is the reviver's (TC-RX-LEVERS) · the reviver
      // itself silent (or none declared) → the deputy, then up
      const l = o.link(f.sub);
      // r1 m1: a reviver silent on this same tick is no owner — the row skips it (deputy → up)
      const reviver = sc.reviveBy && sc.reviveBy.toUpperCase() !== f.sub.toUpperCase() && !stalledNow.has(sc.reviveBy.toUpperCase()) ? sc.reviveBy : null;
      const to = [reviver, l.deputy, l.up, o.link(self).up].find((a): a is string => !!a && a.toUpperCase() !== self && a.toUpperCase() !== f.sub.toUpperCase())?.toUpperCase() ?? null;
      const holder = l.deputy && l.deputy.toUpperCase() !== self ? l.deputy.toUpperCase() : null;
      if (to) rx(key, to, `subcoord_silent:${f.sub}`, `[org] sub-coordinator ${f.sub} silent ${f.ageMin} min (${f.beat === 'event' ? 'an input event unanswered past its trigger promise' : 'loop-liveness silent'}) — ${to} relaunches its loop${holder && holder !== to ? ` · ${holder} holds its stage` : ''}`, `${to === reviver ? 'relaunch' : 'deputy hold ⊕ revive'} ${f.sub}`, `subcoord_silent:${f.sub} <= 0`);
    } else if (f.kind === 'misjudge') {
      cell(key, `TC-SUBKPI-MISJUDGE-${f.sub}`, `${f.sub} KPI 판정 오류 — kpiOk ${f.said} 인데 자기 줄 «${f.line.slice(0, 80)}» 은 ${f.said ? '위반' : '충족'}`,
        `TC 하위 조율자 감독(TC-SUBCOORD-WATCH): ${f.sub} last-tick kpiOk=${f.said} · kpiLine «${f.line}». 판정이 자기 숫자와 반대 — 위반인데 «충족» 이면 그 조율자는 행동하지 않는다. 판정 원천을 하나로(card kpiOk = line) · 검증 = subcoord_kpi_misjudge:${f.sub} <= 0.`);
    } else if (f.kind === 'off-phase') {
      rx(key, f.sub, `subcoord_target_gap:${f.sub}`, `[org] ${f.sub} judges ${f.kpi} against ${f.subTarget} — the phase ledger in force says ${f.phaseTarget} (eln phase) · align to the phase`, `read the target from the phase ledger (kit/op-phase liveTargetsInForce)`, `subcoord_target_gap:${f.sub} <= 0`);
      cell(key, `TC-SUBTARGET-PHASE-${f.sub}`, `${f.sub} ${f.kpi} 목표 ${f.subTarget} ≠ 국면 ${f.phaseTarget} — 목표 사본 제거`,
        `TC 하위 조율자 감독(TC-SUBCOORD-WATCH): ${f.sub} 는 ${f.kpi} 를 ${f.subTarget} 로 판정하지만 국면 원장(eln phase)은 ${f.phaseTarget}. 목표는 국면에서 파생(ORGAN-KPI-FROM-PHASE B7) · 숫자 사본 금지.`);
    } else {
      rx(key, f.sub, `subcoord_breached:${f.sub}`, `[stage-jammed] ${f.sub} breached on its own line «${f.line.slice(0, 120)}» with nothing acted for ${f.idleTicks} TC ticks`, `${f.sub} tick — act on its breach (its own doors)`, `subcoord_breached:${f.sub} <= 0`);
    }
  }
  mkdirSync(dirname(sp), { recursive: true });
  const tmp = `${sp}.${process.pid}.tmp`; writeFileSync(tmp, JSON.stringify(st)); renameSync(tmp, sp);
  return { findings, rows, cells, deferred, ...(unmeasured.length ? { unmeasured } : {}), ...(st.unsent.length ? { unsent: st.unsent.length } : {}) };
}
