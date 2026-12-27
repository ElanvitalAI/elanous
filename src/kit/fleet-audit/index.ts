// kit/fleet-audit — audit a fleet of loop agents from their own homes (SUPERVISOR-AUDITOR-LOOP · 0.3.39 · 대표 11-28 16:5x
// «자동으로 돌아가도록 조치를 계속 · 스스로 돌아가도록»).
//
// S: a Claude session cron did two supervision jobs by hand — the hourly supervisor audit (tick age · KPI · breach length ·
//    acts tried/ok/refused · lessons · six-axis score ⊕ trend · «보기만 함» · «거짓 초록» → a ledger table) and the 15-min
//    live check (seat-state/OP/tools/loop-agent-live-check.sh: tick stale > 45 min · KPI missing · watch-only). Both shelled
//    out to `eln loop agent <id>` per agent and parsed its text; when the session stopped, nobody audited the auditors.
// C: the facts already live in every agent's home (`<stateRoot>/loop-agents/<id>/{state.json, last-tick.json, cases.jsonl,
//    lessons.jsonl, journal/}`) behind existing readers (memory.ts fileAgentMemory · journal.ts readJournal); the judgment is
//    a few rules whose numbers belong in YAML; the hand-off is a short ladder (refire → owner card → ✋ L0).
// Q: what is the smallest shared piece that any auditor instance (HQ today · a kingdom's own fleet tomorrow) can run from
//    its agent.yaml policies alone?
// A: this kit — pure judgment (`judgeFleet` · `healPlan` · `redStep` · `ledgerTable` · `summaryLines`) over readings
//    (`readFleetReading` · `fleetMembers`), every number from the caller's policy record (`fleetPolicy(pn)`), no clock, no
//    mail, no CLI. The executor kind `fleet-audit.observe` (src/loop-agent/v3/fleet-audit-kind.ts) wires it to the runtime.
//
// 세 얼굴: 관측 = the agents' own homes through memory.ts / journal.ts (a reader that fails is «?», never 0) ⊕ the trigger
//          registry rows (which trigger refires whom) / 판단 근거 = agent.yaml policies (stale_tick_min · watch_only_breach_min ·
//          false_green_unacted_min · rung_wait_min · red_* · w_*) / 수복과 인계 = the ladder each flagged agent climbs once per
//          episode (refire when its tick stopped → card to its L0 with the top refusal → ✋ to the auditor's L0) ⊕ red → one
//          notice per red episode. The executor owns the doors; this module only decides.
import { capOutcome, type Outcome, type Finding } from './outcomes.js';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { MINUTE_MS, ageMin } from '../kpi/index.js';
import { readPeer } from '../kpi/rollup.js';
import { agentHome, fileAgentMemory } from '../../loop-agent/memory.js';
import { readJournal } from '../../loop-agent/journal.js';
import { leverLogPath, selfBreachLogPath } from '../elan-organ/lever-pulls.js';
import { acctFlags, factKo, type AccountabilityFacts, type AcctFact, type AcctFlag, type AcctPolicy, type Health } from './accountability.js';

// ── policy (every number from the agent.yaml policies: block) ───────────────────────────────────────────────────────
export interface FleetPolicy {
  readonly windowMin: number; readonly staleTickMin: number; readonly staleCadenceX: number; readonly watchOnlyBreachMin: number; readonly falseGreenUnactedMin: number;
  readonly rungWaitMin: number; readonly healMaxPerTick: number; readonly redWatchOnlyMin: number; readonly redAfterMin: number;
  readonly partial: number; readonly summaryLinesMax: number;
  readonly weights: { readonly outcome: number; readonly response: number; readonly proactive: number; readonly robust: number; readonly judgment: number; readonly sustain: number };
  /** SUP-AUDIT-KPI-REPLACE: graphs/policies/sup-audit-kpi.yaml · absent/null = the old activity verdict (two flags · lesson/act points). */
  readonly acct?: AcctPolicy | null;
}
export { FLEET_POLICY_NAMES } from './policy-names.js';

/** `pn` = the runtime's policy reader (throws on a missing name — no default here). */
export function fleetPolicy(pn: (name: string) => number): FleetPolicy {
  return {
    windowMin: pn('window_min'), staleTickMin: pn('stale_tick_min'), staleCadenceX: pn('stale_cadence_x'), watchOnlyBreachMin: pn('watch_only_breach_min'), falseGreenUnactedMin: pn('false_green_unacted_min'),
    rungWaitMin: pn('rung_wait_min'), healMaxPerTick: pn('heal_max_per_tick'), redWatchOnlyMin: pn('red_watch_only_min'), redAfterMin: pn('red_after_min'),
    partial: pn('score_partial_pct') / 100, summaryLinesMax: pn('summary_lines_max'),
    weights: { outcome: pn('w_outcome'), response: pn('w_response'), proactive: pn('w_proactive'), robust: pn('w_robust'), judgment: pn('w_judgment'), sustain: pn('w_sustain') },
  };
}

// ── readings (one per agent · from its own home) ────────────────────────────────────────────────────────────────────
export interface FleetMember {
  readonly id: string;
  /** The seat that owns this agent's KPI (its L0). */
  readonly l0: string;
  /** The live trigger that runs it (null = not registered here → no refire door). */
  readonly trigger: string | null;
  /** Its own beat cadence (agent.yaml heartbeat_every_min) — a daily agent is not «stopped» after 45 min · null = unknown. */
  readonly cadenceMin: number | null;
}
export type KpiState = 'ok' | 'breach' | 'unknown' | 'missing';
export interface ElanSimPassRate { readonly passed: number; readonly total: number }
export interface FleetReading {
  readonly controlKpiFalseGreen?: boolean;
  readonly auditOutcome?: Outcome;
  readonly ineffectiveRepeat?: number;
  readonly id: string; readonly l0: string; readonly trigger: string | null; readonly cadenceMin: number | null;
  /** The level its L0 set (`off` = switched off on purpose → listed, never flagged). */
  readonly level: string;
  readonly tickAt: string | null; readonly tickError: string | null;
  readonly kpiState: KpiState; readonly kpi: number | null; readonly breachSince: string | null;
  /** Journal rows in the window (`acted` · `failed` · `refused`). */
  readonly acted: number; readonly failed: number; readonly refused: number;
  /** The most frequent refusal / failure line in the window (what the owner should look at first). */
  readonly topRefusal: string | null;
  /** The agent carded its own L0 for this breach (a `kind: escalate` case at/after breachSince). */
  readonly escalated: boolean;
  /** Active lessons (what it learned and keeps) — shown, no longer scored when `acct` is on. */
  readonly lessons: number;
  /** SUP-AUDIT-KPI-REPLACE: the five accountability facts (absent = not read · each null = «모름»). */
  readonly acct?: AccountabilityFacts;
  /** AGENT-LINT-REFUSED-SILENT: the open `agent-yaml-refused:<id>` incident's detail — its declared body is not running (= «틱 정지»). */
  readonly lintRefused?: string | null;
  /** ELAN-SIM-AUDIT-AXIS: per-ELAN pass rate against the HQ behavioral expectations table (null / absent = unmeasured, never 0). */
  readonly simPassRate?: ElanSimPassRate | null;
  /** AUD-FALSE-GREEN-WORLD-CROSSCHECK: card-control KPI claimed ok while world primary_kpi (liaison-map ⊕ situation) is in breach. */
  readonly controlKpiMismatch?: boolean;
}

const readJson = <T>(p: string): T | null => { try { return JSON.parse(readFileSync(p, 'utf8')) as T; } catch { return null; } };

/** AUD-COUNTS-LEVER-PULLS (대표 12-18 «슈퍼 조율자 서브 끝까지»): an organ's lever doors log outside its journal — the own-breach door
 *  (<state>/elan/self-breach/<ACTOR>.jsonl) and the TC prescription door (<state>/elan/rx-levers/<ACTOR>.jsonl). 12-18 01:20:14Z
 *  TRAIN-MANAGER pulled land-stack-rebind and the 01:22Z audit still read «0/0/0 · 보기만 함». Rows in the window count by result:
 *  pulled → acted · failed → failed · refused → refused (intent · escalated · handed-up · verify/cover rows are not acts). The
 *  address = the agent id upper-cased (the doors' own file name) · a row another address signed (by · actor) or a super's cover row
 *  (rx cover:…) is that writer's act, not this agent's. A torn line or an unreadable log adds nothing (read-only). */
export function leverRows(stateRoot: string, id: string, sinceMs: number, untilMs: number): Array<{ status: 'acted' | 'failed' | 'refused'; what: string; why: string; action: string }> {
  const out: Array<{ status: 'acted' | 'failed' | 'refused'; what: string; why: string; action: string }> = [];
  const map: Readonly<Record<string, 'acted' | 'failed' | 'refused'>> = { pulled: 'acted', failed: 'failed', refused: 'refused' };
  const addr = id.toUpperCase();
  for (const p of [selfBreachLogPath(stateRoot, id), leverLogPath(stateRoot, id)]) {
    let text: string; try { text = readFileSync(p, 'utf8'); } catch { continue; }
    for (const l of text.split('\n')) {
      if (!l.trim()) continue;
      let r: { at?: unknown; lever?: unknown; result?: unknown; why?: unknown; by?: unknown; actor?: unknown; rx?: unknown };
      try { r = JSON.parse(l) as typeof r; } catch { continue; }
      // #47832 r1 must 1: a super's cover pull is written on the SUB's rx-levers log (super-cover liveNotePull · by = the super ·
      // rx = cover:<SUPER>:…) — the super's act, never the sub's · any row signed by another address is not this agent's act
      if (typeof r.rx === 'string' && r.rx.startsWith('cover:')) continue;
      if (typeof r.by === 'string' && r.by.toUpperCase() !== addr) continue;
      if (typeof r.actor === 'string' && r.actor.toUpperCase() !== addr) continue;
      const status = typeof r.result === 'string' ? map[r.result] : undefined;
      const t = typeof r.at === 'string' ? Date.parse(r.at) : NaN;
      if (!status || !Number.isFinite(t) || t < sinceMs || t > untilMs) continue;
      const lever = typeof r.lever === 'string' ? r.lever : 'lever';
      out.push({ status, action: `lever:${lever}`, what: `lever ${lever} ${r.result as string}`, why: typeof r.why === 'string' ? r.why : '' });
    }
  }
  return out;
}

/** One agent's reading from its home. Null = the home could not be read at all (the caller shows «?»). */
export function readFleetReading(stateRoot: string, m: FleetMember, now: Date, windowMin: number): FleetReading | null {
  try {
    const mem = fileAgentMemory(stateRoot, m.id, m.l0);
    const st = mem.readState();
    // the peer's own tick file ⊕ its escalation since the breach start: the ONE peer reader (kit/kpi/rollup readPeer · P1 #40684)
    const peer = readPeer(stateRoot, { id: m.id, trigger: m.trigger ?? m.id, label: null, show: 'none', tick: null }, [], now);
    const tickAt = st.lastTickAt ?? peer.tick?.at ?? null;
    const everKpi = st.kpiHistory.some(h => h.v !== null) || st.lastKpi !== null;
    const kpiState: KpiState = st.lastKpi === null ? (everKpi || st.kpiHistory.length ? 'unknown' : 'missing') : st.kpiOk === true ? 'ok' : st.kpiOk === false ? 'breach' : 'unknown';
    const nowMs = now.getTime();
    const rows: Array<{ readonly status: string; readonly what: string; readonly why: string; readonly action: string }> =
      [...readJournal(agentHome(stateRoot, m.id), nowMs - windowMin * MINUTE_MS, nowMs), ...leverRows(stateRoot, m.id, nowMs - windowMin * MINUTE_MS, nowMs)];
    const repeats = new Map<string, number>();
    for (const row of rows) if (row.status === 'failed' || row.status === 'refused') repeats.set(row.action, (repeats.get(row.action) ?? 0) + 1);
    const count = (s: string) => rows.filter(r => r.status === s).length;
    const why = new Map<string, number>();
    for (const r of rows) if (r.status !== 'acted') { const k = (r.what || r.why || r.action).slice(0, 140); why.set(k, (why.get(k) ?? 0) + 1); }
    const top = [...why.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0];
    const since = st.kpiOk === false ? st.breachSince : null;
    const escalated = peer.escalatedRef !== null;
    return {
      id: m.id, l0: m.l0, trigger: m.trigger, cadenceMin: m.cadenceMin, level: mem.level().level, tickAt, tickError: peer.tick?.error ? peer.tick.error.slice(0, 160) : null,
      kpiState, kpi: st.lastKpi, breachSince: since, acted: count('acted'), failed: count('failed'), refused: count('refused'),
      ineffectiveRepeat: Math.max(0, ...repeats.values()),
      topRefusal: top ? `${top[0]} ×${top[1]}` : null, escalated, lessons: mem.lessons().filter(l => l.status === 'active').length,
    };
  } catch { return null; }
}

/** An agent with no v2 card (judge-butler · land-steward · guardian — JUDGE-BUTLER-V3-LISTED) keeps its tick and KPI in its own
 *  tick file (agent.yaml kpis[].from · src/loop-agent/v3/listed.ts listedRow): fill what the shell state does not carry. Its breach
 *  start is not recorded anywhere → breachSince stays null (breach minutes «0» · never «보기만 함» on a guess). GUARDIAN-KPI-FROM: a
 *  shell state with history but no verdict («모름» — guardian's state.json) takes the tick file's verdict too. */
export function withListed(r: FleetReading, l: { readonly lastTickAt: string | null; readonly kpiOk: boolean | null; readonly kpisRead: number }): FleetReading {
  const listed: KpiState | null = l.kpiOk === true ? 'ok' : l.kpiOk === false ? 'breach' : null;
  const kpiState: KpiState = r.kpiState === 'unknown' ? listed ?? 'unknown' : r.kpiState !== 'missing' ? r.kpiState : listed ?? (l.kpisRead > 0 ? 'unknown' : 'missing');
  return { ...r, tickAt: r.tickAt ?? l.lastTickAt, kpiState };
}

/** Reassess kpiState against the world's primary_kpi (liaison-map ⊕ dashboard figures).
 *  Unmeasured (`null` or `ok === null`) leaves the reading untouched. A world breach overrides a card-control `ok`
 *  and marks `controlKpiMismatch` so the audit flags false-green instead of accepting the card's green claim. */
export function reassessKpiState(r: FleetReading, worldPrimary: { readonly ok: boolean | null; readonly breachSince?: string | null } | null): FleetReading {
  if (!worldPrimary || worldPrimary.ok === null) return r;
  if (worldPrimary.ok === false) {
    const mismatch = r.kpiState === 'ok';
    const breachSince = r.breachSince ?? worldPrimary.breachSince ?? null;
    return { ...r, kpiState: 'breach', breachSince, ...(mismatch ? { controlKpiMismatch: true } : {}) };
  }
  return r;
}

/** The fleet: every agent definition dir (agent.yaml / goal.yaml), minus `self`, minus agents whose trigger is retired here (an
 *  uninstalled plugin is history) and minus agents that are neither registered here nor ever ran here (not installed on this
 *  host). A home without a definition is history too (a removed agent). `l0Of` / `triggerOf` / `cadenceOf` read the definition. */
export function fleetMembers(opts: {
  readonly defsRoot: string; readonly stateRoot: string; readonly self: string; readonly fallbackL0: string;
  readonly l0Of: (id: string) => string | null; readonly triggerOf: (id: string) => string | null; readonly cadenceOf: (id: string) => number | null;
  readonly liveTriggers: ReadonlySet<string> | null; readonly retiredTriggers: ReadonlySet<string> | null;
}): FleetMember[] {
  const ID = /^[a-z][a-z0-9-]{0,62}$/u;
  const ids = new Set<string>();
  const add = (dir: string, has: (d: string) => boolean) => { try { for (const n of readdirSync(dir)) if (ID.test(n) && has(join(dir, n))) ids.add(n); } catch { /* absent root */ } };
  add(opts.defsRoot, d => existsSync(join(d, 'agent.yaml')) || existsSync(join(d, 'goal.yaml')));
  ids.delete(opts.self);
  const out: FleetMember[] = [];
  for (const id of [...ids].sort()) {
    const declared = opts.triggerOf(id) ?? id;
    if (opts.retiredTriggers?.has(declared)) continue;
    const trigger = opts.liveTriggers?.has(declared) ? declared : null;
    if (opts.liveTriggers && !trigger && !existsSync(join(agentHome(opts.stateRoot, id), 'state.json'))) continue;
    out.push({ id, l0: opts.l0Of(id) ?? opts.fallbackL0, trigger, cadenceMin: opts.cadenceOf(id) });
  }
  return out;
}

// ── judgment ────────────────────────────────────────────────────────────────────────────────────────────────────────
export type FleetFlag = 'outcome-failed' | 'tick-stale' | 'kpi-missing' | 'watch-only' | 'false-green' | AcctFlag;
export interface AxisScores { readonly outcome: number; readonly response: number; readonly proactive: number; readonly robust: number; readonly judgment: number; readonly sustain: number; readonly total: number }
export interface FleetVerdict extends FleetReading {
  readonly tickAgeMin: number | null; readonly breachMin: number | null;
  readonly flags: readonly FleetFlag[]; readonly score: AxisScores;
  /** SUP-AUDIT-KPI-REPLACE: «아픔» (watch-only · breach past sick_after_min · OP proxy ≥ sick_at) · «저하» (any other flag) · «정상». */
  readonly health: Health;
  /** True when the outcome verdict (acct policy) judged it — the ledger and summary then show «아픔 · 저하». */
  readonly outcomeJudged?: boolean;
  /** The accountability facts that could not be read this tick («모름» — shown in the ledger · never a pass). */
  readonly unmeasured?: readonly AcctFact[];
}

/** Read per-ELAN expectation-table pass rates from `<root>/elan-sim/hq-regression.json` (absent / unreadable = empty map). */
export function readElanSimPassRates(root: string): ReadonlyMap<string, ElanSimPassRate> {
  const out = new Map<string, { passed: number; total: number }>();
  try {
    const raw = JSON.parse(readFileSync(join(root, 'elan-sim', 'hq-regression.json'), 'utf8')) as unknown;
    if (!Array.isArray(raw)) return out;
    for (const r of raw) {
      if (!r || typeof r !== 'object') continue;
      const rec = r as { schema?: unknown; agent?: unknown; verdict?: unknown };
      if (rec.schema !== 'elan-sim-receipt@1' || typeof rec.agent !== 'string' || !rec.agent.trim()) continue;
      if (rec.verdict !== 'pass' && rec.verdict !== 'fail' && rec.verdict !== 'known-defect') continue;
      const id = rec.agent.trim();
      const cur = out.get(id) ?? { passed: 0, total: 0 };
      cur.total++;
      if (rec.verdict === 'pass') cur.passed++;
      out.set(id, cur);
    }
  } catch { /* missing or unreadable receipt file → unmeasured */ }
  return out;
}

/** Six axes (성과 · 반응책임 · 능동 · 견고 · 판단 · 지속) — each a 0..1 fraction × its YAML weight. */
export function scoreReading(r: FleetReading, flags: readonly FleetFlag[], breachMin: number | null, p: FleetPolicy): AxisScores {
  const part = p.partial; const tries = r.acted + r.failed + r.refused;
  const simRate = r.simPassRate && r.simPassRate.total > 0 ? r.simPassRate.passed / r.simPassRate.total : null;
  const outcome = r.kpiState === 'ok' ? 1 : r.kpiState === 'breach' ? Math.max(0, 1 - (breachMin ?? 0) / (2 * p.watchOnlyBreachMin)) : part;
  const response = r.kpiState !== 'breach' ? 1 : r.acted > 0 ? 1 : r.escalated ? part : (breachMin ?? 0) < p.watchOnlyBreachMin ? part : 0;
  const proactive = r.acted > 0 ? 1 : tries > 0 ? 0 : part;
  const robustBase = flags.includes('tick-stale') ? 0 : r.tickError ? part : 1;
  const judgmentBase = tries === 0 ? 1 : r.acted / tries;
  const robust = simRate === null ? robustBase : Math.min(robustBase, simRate);
  const judgment = simRate === null ? judgmentBase : Math.min(judgmentBase, simRate);
  const sustain = r.lessons > 0 ? 1 : part;
  const w = p.weights;
  if (p.acct) return scoreAccountable(r, flags, breachMin, p, p.acct);
  const s = { outcome: outcome * w.outcome, response: response * w.response, proactive: proactive * w.proactive, robust: robust * w.robust, judgment: judgment * w.judgment, sustain: sustain * w.sustain };
  return { ...s, total: Math.round(s.outcome + s.response + s.proactive + s.robust + s.judgment + s.sustain) };
}

/** SUP-AUDIT-KPI-REPLACE — the same six weights, scored on outcome only: 성과 = KPI (a breach decays to 0 at sick_after_min) ·
 *  반응책임 = OP did not have to proxy it and its prescriptions are answered · 능동 = effect ratio (acts that changed something — an
 *  act count earns nothing) · 견고 = tick alive · 판단 = acted ÷ tried · 지속 = tick run ratio (lessons earn nothing). Unknown = partial. */
function scoreAccountable(r: FleetReading, flags: readonly FleetFlag[], breachMin: number | null, p: FleetPolicy, a: AcctPolicy): AxisScores {
  const part = p.partial; const f = r.acct; const tries = r.acted + r.failed + r.refused;
  const simRate = r.simPassRate && r.simPassRate.total > 0 ? r.simPassRate.passed / r.simPassRate.total : null;
  const outcome = r.kpiState === 'ok' ? 1 : r.kpiState === 'breach' ? Math.max(0, 1 - (breachMin ?? 0) / a.primaryBreach.sickAfterMin) : part;
  // each half on its own: an unread half scores partial, never as «0 proxies / 0 overdue» (Terra #45351 r2)
  const proxy = f?.opProxy ?? null; const overdue = f?.overdue ?? null;
  const proxyScore = proxy === null ? part : Math.max(0, 1 - proxy / a.opProxy.sickAt);
  const overdueScore = overdue === null ? part : overdue >= a.prescriptionOverdue.degradedAt ? part : 1;
  const response = Math.min(proxyScore, overdueScore);
  const proactive = f?.effectRatio ?? part;
  const robustBase = flags.includes('tick-stale') ? 0 : r.tickError ? part : 1;
  const judgmentBase = tries === 0 ? 1 : r.acted / tries;
  const robust = simRate === null ? robustBase : Math.min(robustBase, simRate);
  const judgment = simRate === null ? judgmentBase : Math.min(judgmentBase, simRate);
  const sustain = f?.tickRun ?? part;
  const w = p.weights;
  const s = { outcome: outcome * w.outcome, response: response * w.response, proactive: proactive * w.proactive, robust: robust * w.robust, judgment: judgment * w.judgment, sustain: sustain * w.sustain };
  return { ...s, total: Math.round(s.outcome + s.response + s.proactive + s.robust + s.judgment + s.sustain) };
}

/** Flags ⊕ scores for each reading («틱 정지» = older than max(stale_tick_min, stale_cadence_x × its own cadence) · a level
 *  `off` agent is listed with no flag). «보기만 함» = KPI breach ≥ watch_only_breach_min ∧ 0 acts in the window (only refusals /
 *  failures or nothing) · «거짓 초록» = KPI ok but the tick that judged it is stale or errored, or ≥ false_green_unacted_min
 *  refusals/failures with 0 acts in the window. */
export function judgeFleet(readings: readonly FleetReading[], p: FleetPolicy, now: Date): FleetVerdict[] {
  const nowMs = now.getTime();
  return readings.map(r => {
    const tickAgeMin = ageMin(r.tickAt, nowMs);
    const breachMin = r.kpiState === 'breach' ? ageMin(r.breachSince, nowMs) ?? 0 : null;
    const flags: FleetFlag[] = [];
    const staleAfter = Math.max(p.staleTickMin, p.staleCadenceX * (r.cadenceMin ?? 0));
    const stale = tickAgeMin === null || tickAgeMin > staleAfter;
    if (r.level === 'off') return { ...r, tickAgeMin, breachMin, flags, score: scoreReading(r, flags, breachMin, p), health: 'ok' as Health };
    if (stale || r.lintRefused) flags.push('tick-stale'); // AGENT-LINT-REFUSED-SILENT: a refused definition ticks nothing it declared
    if (r.kpiState === 'missing') flags.push('kpi-missing');
    if (r.kpiState === 'breach' && (breachMin ?? 0) >= p.watchOnlyBreachMin && r.acted === 0) flags.push('watch-only');
    if (r.controlKpiFalseGreen || r.controlKpiMismatch || (r.kpiState === 'ok' && (stale || r.tickError !== null || (r.acted === 0 && r.failed + r.refused >= p.falseGreenUnactedMin)))) flags.push('false-green');
    let health: Health = flags.includes('watch-only') ? 'sick' : flags.length ? 'degraded' : 'ok';
    if (p.acct) {
      // SUP-AUDIT-KPI-REPLACE: outcome verdicts beside the activity ones — a busy agent with a long red KPI is «아픔» too
      // the breach clock for the outcome verdict: 0 = KPI ok · minutes = breach with a known start · null = «모름» (state unknown or
      // missing · a breach whose start could not be read) — an unread breach is never read as «not in breach» (Terra #45351 r2)
      const breachClock = r.kpiState === 'ok' ? 0 : r.kpiState === 'breach' && r.breachSince !== null ? breachMin : null;
      const a = acctFlags(r.acct ?? { opProxy: null, effectRatio: null, tickRun: null, overdue: null }, breachClock, p.acct);
      for (const f of a.flags) if (!(f === 'breach-long' && flags.includes('watch-only'))) flags.push(f);
      if (a.health === 'sick') health = 'sick'; else if (health === 'ok' && flags.length) health = 'degraded'; else if (health === 'ok' && a.health === 'unknown') health = 'unknown';
      return { ...r, tickAgeMin, breachMin, flags, score: scoreReading(r, flags, breachMin, p), health, outcomeJudged: true, unmeasured: a.unmeasured };
    }
    return { ...r, tickAgeMin, breachMin, flags, score: scoreReading(r, flags, breachMin, p), health };
  }).map(capOutcome);
}

export const trendOf = (prev: number | null | undefined, cur: number): string => (prev === null || prev === undefined ? '·' : cur > prev ? `↑${cur - prev}` : cur < prev ? `↓${prev - cur}` : '→');

// ── the auditor's own memory (one JSON in its home) ─────────────────────────────────────────────────────────────────
export interface LadderStep { readonly episode: string; readonly rung: number; readonly at: string }
export interface AuditMemory {
  findings?: Record<string, Finding>;
  /** last full audit (the report action) — audit_age_min reads it */
  lastAuditAt: string | null;
  /** scores at the start of the current hour (trend baseline) · the hour they belong to */
  baseHour: string | null; baseScores: Record<string, number>; curHour: string | null; curScores: Record<string, number>;
  /** agent → the ladder it climbs for its current episode */
  ladder: Record<string, LadderStep>;
  redSince: string | null; redNotified: string | null; lastSummaryHour: string | null;
  /** AUD-SUP-REPRESENTATIVE: the last «SUP 한 장» slot written (kit/fleet-audit/sup-report · one page ⊕ one card per slot) */
  lastSupSlot: string | null;
  /** AUD-FALSE-GREEN-WORLD-CROSSCHECK: first observed world primary_kpi breach timestamp per agent id. */
  primaryBreachSince?: Record<string, string>;
}
export const emptyAuditMemory = (): AuditMemory => ({ lastAuditAt: null, baseHour: null, baseScores: {}, curHour: null, curScores: {}, ladder: {}, redSince: null, redNotified: null, lastSummaryHour: null, lastSupSlot: null });
const memPath = (home: string) => join(home, 'fleet-audit.json');
export function readAuditMemory(home: string): AuditMemory { return { ...emptyAuditMemory(), ...(readJson<Partial<AuditMemory>>(memPath(home)) ?? {}) }; }
export function writeAuditMemory(home: string, m: AuditMemory): void {
  mkdirSync(home, { recursive: true });
  const tmp = `${memPath(home)}.${process.pid}.tmp`; writeFileSync(tmp, JSON.stringify(m, null, 1)); renameSync(tmp, memPath(home));
}
/** The hour key of a time (UTC `YYYY-MM-DDTHH`). */
export const hourKey = (now: Date): string => now.toISOString().slice(0, 13);

/** Fold this tick's scores into the hour baseline: a new hour makes the last hour's scores the baseline. Mutates `m`. */
export function rollScores(m: AuditMemory, verdicts: readonly FleetVerdict[], now: Date): void {
  const h = hourKey(now);
  if (m.curHour !== h) { if (m.curHour) { m.baseHour = m.curHour; m.baseScores = m.curScores; } m.curHour = h; }
  m.curScores = Object.fromEntries(verdicts.map(v => [v.id, v.score.total]));
}

// ── the ladder (one rung per agent per tick · each rung once per episode) ───────────────────────────────────────────
export type HealAction = 'refire' | 'owner-card' | 'l0-hand';
export interface HealStep { readonly action: HealAction; readonly target: string; readonly why: string; readonly episode: string; readonly rung: number }

/** The episode a flagged agent is in: a stopped tick is keyed by its last tick · a watch-only by its breach start. */
export function episodeOf(v: FleetVerdict): string | null {
  if (v.flags.includes('tick-stale')) return v.lintRefused ? `refused@${v.id}` : `stale@${v.tickAt ?? 'never'}`;
  if (v.flags.includes('watch-only')) return `watch@${v.breachSince ?? '?'}`;
  if (v.flags.includes('breach-long')) return `breach@${v.breachSince ?? '?'}`; // SUP-AUDIT-KPI-REPLACE: busy but red → the owner ladder too
  if (v.flags.includes('op-proxy')) return `proxy@${v.l0}`;
  if (v.flags.includes('unanswered-mail')) return `unanswered-mail@${v.id}`;
  if (v.flags.includes('prescriptions-unconsumed')) return `prescriptions-unconsumed@${v.id}`;
  if (v.flags.includes('prescription-overdue')) return `prescription@${v.id}`;
  return null;
}

/** Rungs for an episode: a stopped tick starts with a refire (when a trigger can be fired) · then the owner card · then ✋ L0. */
export function rungsOf(v: FleetVerdict): HealAction[] {
  // a refused definition does not come back on a refire — straight to the owner card
  return v.flags.includes('tick-stale') && v.trigger && !v.lintRefused ? ['refire', 'owner-card', 'l0-hand'] : ['owner-card', 'l0-hand'];
}

/** What to do this tick: per flagged agent the next rung of its episode (rung_wait_min after the last one) · ≤ heal_max_per_tick
 *  in fleet order (watch-only first, then stopped ticks). Episodes that ended are dropped from `m.ladder` (mutates `m`). */
export function healPlan(verdicts: readonly FleetVerdict[], m: AuditMemory, p: FleetPolicy, now: Date): HealStep[] {
  const live = new Set<string>(); const out: HealStep[] = [];
  const order = [...verdicts].sort((a, b) => Number(b.flags.includes('watch-only')) - Number(a.flags.includes('watch-only')) || Number(b.health === 'sick') - Number(a.health === 'sick') || a.id.localeCompare(b.id));
  for (const v of order) {
    const ep = episodeOf(v); if (!ep) continue;
    live.add(v.id);
    const step = m.ladder[v.id]?.episode === ep ? m.ladder[v.id]! : null;
    const rungs = rungsOf(v); const next = step ? step.rung + 1 : 0;
    if (next >= rungs.length) continue;
    if (step && now.getTime() - Date.parse(step.at) < p.rungWaitMin * MINUTE_MS) continue;
    if (out.length >= p.healMaxPerTick) continue;
    out.push({ action: rungs[next]!, target: v.id, why: whyLine(v), episode: ep, rung: next });
  }
  for (const id of Object.keys(m.ladder)) if (!live.has(id)) delete m.ladder[id];
  return out;
}

/** Record that a rung ran (the executor calls it after the door answered ok). Mutates `m`. */
export function noteRung(m: AuditMemory, s: HealStep, now: Date): void { m.ladder[s.target] = { episode: s.episode, rung: s.rung, at: now.toISOString() }; }

const h1 = (min: number | null) => (min === null ? '?' : min >= 60 ? `${Math.floor(min / 60)}h${Math.round(min % 60) ? `${Math.round(min % 60)}m` : ''}` : `${Math.round(min)}분`);
export function whyLine(v: FleetVerdict): string {
  const parts: string[] = [...(v.auditOutcome?.reasons ?? [])];
  if (v.flags.includes('tick-stale')) parts.push(v.lintRefused ? `틱 정지 (lint REFUSED) — ${v.lintRefused.slice(0, 160)}` : `틱 정지 ${v.tickAgeMin === null ? '(틱 없음)' : h1(v.tickAgeMin)}`);
  if (v.flags.includes('watch-only')) parts.push(`보기만 함 — KPI 위반 ${h1(v.breachMin)} · 행동 0 (거절 ${v.refused} · 실패 ${v.failed})`);
  if (v.flags.includes('breach-long')) parts.push(`KPI 위반 ${h1(v.breachMin)} 지속 — 행동 ${v.acted} 이 KPI 를 못 돌림`);
  const f = v.acct;
  if (f && v.flags.includes('op-proxy')) parts.push(`OP 대행 ${f.opProxy}회`);
  if (f && v.flags.includes('low-effect') && f.effectRatio !== null) parts.push(`행동 효과 ${Math.round(f.effectRatio * 100)}% (같은 대상 반복)`);
  if (f && v.flags.includes('tick-starved') && f.tickRun !== null) parts.push(`틱 실행 ${Math.round(f.tickRun * 100)}%`);
  if (f && v.flags.includes('unanswered-mail')) parts.push(`미답 우편 ${f.unansweredMail}`);
  if (f && v.flags.includes('prescriptions-unconsumed')) parts.push(`소비자 없는 처방 ${f.prescriptionsUnconsumed}`);
  if (f && v.flags.includes('prescription-overdue')) parts.push(`기한 지난 처방 ${f.overdue}`);
  if (v.topRefusal) parts.push(`가장 많은 거절: ${v.topRefusal}`);
  return parts.join(' · ');
}

// ── red (≥ red_watch_only_min watch-only agents for ≥ red_after_min) ────────────────────────────────────────────────
/** Advance the red episode with this tick's count. `due` = red now and not yet notified for this episode. Mutates `m`. */
export function redStep(m: AuditMemory, watchOnly: number, p: FleetPolicy, now: Date): { red: boolean; due: boolean; sinceMin: number | null } {
  if (watchOnly < p.redWatchOnlyMin) { m.redSince = null; return { red: false, due: false, sinceMin: null }; }
  m.redSince ??= now.toISOString();
  const sinceMin = (now.getTime() - Date.parse(m.redSince)) / MINUTE_MS;
  const red = sinceMin >= p.redAfterMin;
  return { red, due: red && m.redNotified !== m.redSince, sinceMin };
}

// ── output ──────────────────────────────────────────────────────────────────────────────────────────────────────────
const KPI_KO: Readonly<Record<KpiState, string>> = { ok: '충족', breach: '위반', unknown: '모름', missing: 'KPI 없음' };
const FLAG_KO: Readonly<Record<FleetFlag, string>> = { 'outcome-failed': 'OUTCOME-FAIL', 'tick-stale': '틱 정지', 'kpi-missing': 'KPI 없음', 'watch-only': '보기만 함', 'false-green': '거짓 초록',
  'breach-long': 'KPI 위반 지속', 'op-proxy': 'OP 대행', 'low-effect': '행동 효과 없음', 'tick-starved': '틱 굶음', 'prescription-overdue': '처방 기한 지남 · 미회신',
  'unanswered-mail': '미답 우편', 'prescriptions-unconsumed': '소비자 없는 처방' };
const HEALTH_KO: Readonly<Record<Health, string>> = { ok: '정상', unknown: '모름', degraded: '저하', sick: '아픔' };
export const healthKo = (h: Health): string => HEALTH_KO[h];
export const flagKo = (f: FleetFlag): string => FLAG_KO[f];

/** The 판정 cell: flags (with «아픔/저하» when the outcome verdict judged it) · no flag = «정상», or «모름» when every
 *  accountability fact was unreadable · a partly unread agent carries «(모름: …)» — an unread fact is never shown as a pass. */
export function verdictCell(v: FleetVerdict): string {
  const detail = v.auditOutcome?.reasons.length && v.level !== 'off' ? `; ${v.auditOutcome.mismatch ? 'FALSE-GREEN' : 'OUTCOME-FAIL'}: ${v.auditOutcome.reasons.join('; ')}` : '';
  const un = v.outcomeJudged ? v.unmeasured ?? [] : [];
  const unLine = un.length ? `(모름: ${un.map(factKo).join('·')})` : '';
  if (!v.flags.length) return un.length ? `모름 ${unLine}` : '정상';
  const head = v.health === 'ok' || !v.outcomeJudged ? '' : `${HEALTH_KO[v.health]} — `;
  return `${head}${v.flags.map(flagKo).join(' · ')}${unLine ? ` ${unLine}` : ''}${detail}`;
}

/** Format per-ELAN behavioral expectation pass rate for audit output; unmeasured when no receipts exist. */
export const simPassRateCell = (v: Pick<FleetReading, 'simPassRate'>): string =>
  (v.simPassRate && v.simPassRate.total > 0 ? `${v.simPassRate.passed}/${v.simPassRate.total}` : 'unmeasured');

/** The ledger table (markdown) — one row per agent: 틱 · KPI · 위반 · 행동/실패/거절 · 교훈 · 6축 ⊕ 추세 · 기대표 · 판정. */
export function ledgerTable(verdicts: readonly FleetVerdict[], base: Readonly<Record<string, number>>, at: string): string {
  const rows = verdicts.map(v => `| ${v.id}${v.level === 'off' ? ' (off)' : ''} | ${v.tickAgeMin === null ? '—' : `${Math.round(v.tickAgeMin)}분`}${v.tickError ? ' ⚠' : ''} | ${KPI_KO[v.kpiState]}${v.breachMin !== null ? ` ${h1(v.breachMin)}` : ''} | ${v.acted}/${v.failed}/${v.refused} | ${v.lessons} | ${v.score.total} ${trendOf(base[v.id], v.score.total)} | ${simPassRateCell(v)} | ${verdictCell(v)} |`);
  return [`# 감독 감사 ${at}`, '', '| 감독 | 틱 | KPI | 행동/실패/거절 (창) | 교훈 | 6축 (추세) | 기대표 | 판정 |', '|---|---|---|---|---|---|---|---|', ...rows, ''].join('\n');
}

/** The hourly summary (Korean · ≤ summary_lines_max lines). */
export function summaryLines(verdicts: readonly FleetVerdict[], base: Readonly<Record<string, number>>, ctx: { readonly hour: string; readonly red: boolean; readonly redSinceMin: number | null; readonly ledger: string; readonly actsLastHour: string; readonly bodyRoom?: string }, p: FleetPolicy): string[] {
  const n = (f: FleetFlag) => verdicts.filter(v => v.flags.includes(f));
  const avg = verdicts.length ? Math.round(verdicts.reduce((a, v) => a + v.score.total, 0) / verdicts.length) : null;
  const prevIds = verdicts.filter(v => typeof base[v.id] === 'number');
  const prevAvg = prevIds.length ? Math.round(prevIds.reduce((a, v) => a + base[v.id]!, 0) / prevIds.length) : null;
  const low = [...verdicts].sort((a, b) => a.score.total - b.score.total)[0];
  const watch = n('watch-only');
  const redLine = ctx.red ? `🔴 빨강 — 보기만 함 ${watch.length} 이 ${h1(ctx.redSinceMin)} 지속` : '빨강 아님';
  const actsLine = `조치(지난 창): ${ctx.actsLastHour}`;
  const ledgerLine = `원장: ${ctx.ledger}`;
  const cap = Math.max(1, p.summaryLinesMax);
  const unknown = verdicts.filter(v => v.kpiState === 'unknown' || v.kpiState === 'missing' || (v.unmeasured ?? []).length > 0).length;
  const hasOutcome = verdicts.some(v => v.outcomeJudged);
  const head = hasOutcome && !verdicts.some(v => v.kpiState === 'unknown' || v.kpiState === 'missing')
    ? `[감독 감사 ${ctx.hour.slice(11, 13)}시 UTC] 모름 ${unknown} · 루프 에이전트 ${verdicts.length} · 보기만 함 ${watch.length} · 거짓 초록 ${n('false-green').length} · 틱 정지 ${n('tick-stale').length} · KPI 없음 ${n('kpi-missing').length} · 아픔 ${verdicts.filter(v => v.health === 'sick').length} · 저하 ${verdicts.filter(v => v.health === 'degraded').length}`
    : `Unknown: ${unknown} agent(s) with unmeasured facts · [감독 감사 ${ctx.hour.slice(11, 13)}시 UTC] 루프 에이전트 ${verdicts.length} · 보기만 함 ${watch.length} · 거짓 초록 ${n('false-green').length} · 틱 정지 ${n('tick-stale').length} · KPI 없음 ${n('kpi-missing').length}${hasOutcome ? ` · 아픔 ${verdicts.filter(v => v.health === 'sick').length} · 저하 ${verdicts.filter(v => v.health === 'degraded').length}` : ''}`;
  const lines = [
    head,
    ...(ctx.bodyRoom ? [ctx.bodyRoom] : []),
    `6축 평균 ${avg ?? '?'}${avg !== null ? ` (${trendOf(prevAvg, avg)})` : ''}${low ? ` · 최저 ${low.id} ${low.score.total}` : ''}`,
    ...(watch.length ? [`보기만 함: ${watch.slice(0, 3).map(v => `${v.id} 위반 ${h1(v.breachMin)}${v.topRefusal ? ` («${v.topRefusal.slice(0, 60)}»)` : ''}`).join(' · ')}`] : []),
    actsLine,
    redLine,
    ledgerLine,
  ];
  if (lines.length <= cap) return lines;
  // Fold acts + red status onto one line so bodyRoom and the ledger path both fit inside summary_lines_max.
  const compact = [...lines.slice(0, -3), `${actsLine} · ${redLine}`, ledgerLine];
  return compact.length <= cap || cap < 2 ? compact.slice(0, cap) : [...compact.slice(0, cap - 1), ledgerLine];
}
