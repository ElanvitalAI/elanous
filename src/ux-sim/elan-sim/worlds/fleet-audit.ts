// ELAN-SIM-SCENE-SUP-AUDIT-FALSE-NORMAL (OP 12-12 15:2x · 대표 «엘란 시뮬 고도화» · 정본 내부 문서 `ELAN-SIM` §8).
// S: the supervisor audit (supervisor-auditor-agent · kit/fleet-audit judgeFleet ⊕ accountability acctFlags) is how the HQ learns an
//    Elan is sick. 12-12: TC's ticks ran (fresh), 58 mails sat unanswered, its prescriptions had no consumer — the audit line said
//    «틱 정지 0» and listed TC «정상».
// C: no scene pinned «what the audit must call sick»; a policy edit (graphs/policies/sup-audit-kpi.yaml) or a verdict change could
//    turn a silent Elan back into «정상» with no test seeing it.
// Q: can a scene hand the audit one fleet of world facts and say which agents it must flag?
// A: the world = one FleetReading per agent built from the scene's facts (tick age · KPI state ⊕ breach minutes · journal counts in the
//    window · the accountability facts) → the REAL judgeFleet under the checkout's OWN numbers: the auditor instance's policies
//    block (<repoRoot>/graphs/triggers/supervisor-auditor-agent.yaml · fleetPolicy) ⊕ <repoRoot>/graphs/policies/sup-audit-kpi.yaml.
// Events (one audit pass · tick 1):
//   incident row=<agent>  health sick | degraded («아픔» · «저하» — the audit raised it) · detail = health ⊕ flags
//   refused  row=<agent>  health unknown («모름» — a fact unread · never a pass)
//   acted    row=<agent>  health ok («정상»)
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { fleetPolicy, judgeFleet, reassessKpiState, type FleetReading, type KpiState } from '../../../kit/fleet-audit/index.js';
import { parseAcctPolicy } from '../../../kit/fleet-audit/accountability.js';
import { loadLiaisonMap } from '../../../kit/liaison/index.js';
import { crosscheckWorldKpi } from '../../../kit/fleet-audit/world-kpi.js';
import type { ElanSimScene } from '../scene.js';
import type { ElanSimEvent, ElanSimTickRow } from '../run.js';
import { isObj, nonNegInt, onlyKeys, posInt, WorldSpecError, type WorldContext, type WorldResult } from './index.js';

const MIN = 60_000;
const ID_RE = /^[a-z][a-z0-9-]{0,62}$/u;
const ADDR_RE = /^[A-Z][A-Z0-9_-]{0,63}$/u;
const KPI: readonly KpiState[] = ['ok', 'breach', 'unknown', 'missing'];
/** the auditor instance whose `body.policies:` block carries the fleet numbers (FLEET_POLICY_NAMES) */
export const AUDITOR_DECL = 'graphs/triggers/supervisor-auditor-agent.yaml';
export const ACCT_POLICY = 'graphs/policies/sup-audit-kpi.yaml';

interface AgentFacts {
  readonly id: string; readonly l0: string; readonly kpi: KpiState; readonly breachMin: number | null; readonly primaryBreachMin: number | null; readonly tickAgeMin: number;
  readonly cadenceMin: number | null; readonly acted: number; readonly failed: number; readonly refused: number;
  readonly opProxy: number | null; readonly effectRatio: number | null; readonly tickRun: number | null; readonly overdue: number | null;
  readonly unansweredMail: number | null; readonly prescriptionsUnconsumed: number | null;
}

const ratio = (v: unknown, at: string): number | null => {
  if (v === null) return null;
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > 1) throw new WorldSpecError(`${at} must be a ratio 0..1 or null («모름»)`);
  return v;
};
const countOrNull = (v: unknown, at: string): number | null => (v === null ? null : nonNegInt(v, at));

export function parseFleetAuditWorld(w: Record<string, unknown>): AgentFacts[] {
  onlyKeys(w, ['agents', 'situation'], 'world');
  if (!Array.isArray(w.agents) || !w.agents.length) throw new WorldSpecError('world.agents must be a non-empty list');
  const out: AgentFacts[] = [];
  w.agents.forEach((a, i) => {
    const at = `world.agents[${i}]`;
    if (!isObj(a)) throw new WorldSpecError(`${at} must be a mapping`);
    onlyKeys(a, ['id', 'l0', 'kpi', 'breach_min', 'tick_age_min', 'cadence_min', 'acted', 'failed', 'refused', 'facts', 'unanswered_mail', 'prescriptions_unconsumed', 'primary_breach_min'], at);
    if (typeof a.id !== 'string' || !ID_RE.test(a.id)) throw new WorldSpecError(`${at}.id must match ${ID_RE}`);
    if (typeof a.l0 !== 'string' || !ADDR_RE.test(a.l0)) throw new WorldSpecError(`${at}.l0 must be an address`);
    if (!KPI.includes(a.kpi as KpiState)) throw new WorldSpecError(`${at}.kpi must be one of ${KPI.join(' | ')}`);
    const kpi = a.kpi as KpiState;
    if (kpi === 'breach' && a.breach_min === undefined) throw new WorldSpecError(`${at}.breach_min is required with kpi: breach`);
    if (kpi !== 'breach' && a.breach_min !== undefined) throw new WorldSpecError(`${at}.breach_min only with kpi: breach`);
    const f = a.facts ?? {};
    if (!isObj(f)) throw new WorldSpecError(`${at}.facts must be a mapping`);
    onlyKeys(f, ['op_proxy', 'effect_ratio', 'tick_run', 'overdue'], `${at}.facts`);
    // an absent fact = «모름» (null) — the same as the live port when a source cannot be read
    out.push({
      id: a.id, l0: a.l0, kpi, breachMin: kpi === 'breach' ? nonNegInt(a.breach_min, `${at}.breach_min`) : null,
      primaryBreachMin: a.primary_breach_min === undefined ? null : nonNegInt(a.primary_breach_min, `${at}.primary_breach_min`),
      tickAgeMin: nonNegInt(a.tick_age_min, `${at}.tick_age_min`), cadenceMin: a.cadence_min === undefined ? null : posInt(a.cadence_min, `${at}.cadence_min`),
      acted: a.acted === undefined ? 0 : nonNegInt(a.acted, `${at}.acted`), failed: a.failed === undefined ? 0 : nonNegInt(a.failed, `${at}.failed`),
      refused: a.refused === undefined ? 0 : nonNegInt(a.refused, `${at}.refused`),
      opProxy: f.op_proxy === undefined ? null : countOrNull(f.op_proxy, `${at}.facts.op_proxy`),
      effectRatio: f.effect_ratio === undefined ? null : ratio(f.effect_ratio, `${at}.facts.effect_ratio`),
      tickRun: f.tick_run === undefined ? null : ratio(f.tick_run, `${at}.facts.tick_run`),
      overdue: f.overdue === undefined ? null : countOrNull(f.overdue, `${at}.facts.overdue`),
      unansweredMail: a.unanswered_mail === undefined ? null : countOrNull(a.unanswered_mail, `${at}.unanswered_mail`),
      prescriptionsUnconsumed: a.prescriptions_unconsumed === undefined ? null : countOrNull(a.prescriptions_unconsumed, `${at}.prescriptions_unconsumed`),
    });
  });
  const seen = new Set<string>();
  for (const a of out) { if (seen.has(a.id)) throw new WorldSpecError(`world.agents: duplicate id ${a.id}`); seen.add(a.id); }
  return out;
}

/** The fleet numbers from the auditor instance's `policies:` block in that checkout (a missing name throws — no default). */
export function checkoutFleetPolicy(repoRoot: string) {
  const decl = parseYaml(readFileSync(join(repoRoot, AUDITOR_DECL), 'utf8')) as { body?: { policies?: Record<string, unknown> } } | null;
  const block = decl?.body?.policies ?? null;
  if (!isObj(block)) throw new Error(`${AUDITOR_DECL}: policies block not found`);
  const pn = (name: string): number => {
    const v = block[name];
    if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error(`${AUDITOR_DECL}: policies.${name} missing`);
    return v;
  };
  return { ...fleetPolicy(pn), acct: parseAcctPolicy(parseYaml(readFileSync(join(repoRoot, ACCT_POLICY), 'utf8'))) };
}

export async function runFleetAuditWorld(scene: ElanSimScene, ctx: WorldContext): Promise<WorldResult> {
  const agents = parseFleetAuditWorld(scene.world ?? {});
  // the checkout's own numbers (pregate: the PR head) — a broken policy throws → the scene is an error, never a pass
  const policy = checkoutFleetPolicy(ctx.repoRoot);
  const now = new Date(Date.parse(scene.start));
  const iso = (min: number) => new Date(now.getTime() - min * MIN).toISOString();
  const readings: FleetReading[] = agents.map(a => {
    const base: FleetReading = {
      id: a.id, l0: a.l0, trigger: `${a.id}-agent`, cadenceMin: a.cadenceMin, level: 'act', tickAt: iso(a.tickAgeMin), tickError: null,
      kpiState: a.kpi, kpi: a.kpi === 'missing' ? null : a.kpi === 'ok' ? 1 : 0, breachSince: a.breachMin === null ? null : iso(a.breachMin),
      acted: a.acted, failed: a.failed, refused: a.refused, topRefusal: null, escalated: false, lessons: 0,
      acct: { opProxy: a.opProxy, effectRatio: a.effectRatio, tickRun: a.tickRun, overdue: a.overdue, unansweredMail: a.unansweredMail, prescriptionsUnconsumed: a.prescriptionsUnconsumed },
    };
    return scene.world?.situation || a.primaryBreachMin === null
      ? base
      : reassessKpiState(base, a.primaryBreachMin > 0 ? { ok: false, breachSince: iso(a.primaryBreachMin) } : { ok: true, breachSince: null });
  });
  const map = scene.world?.situation ? loadLiaisonMap(join(ctx.repoRoot, 'graphs/policies/liaison-map.yaml')) : null;
  const checked = scene.world?.situation ? readings.map((r, i) => {
    const a = agents[i]!;
    const board = scene.world!.situation as Record<string, unknown>;
    const history = a.primaryBreachMin === null || a.primaryBreachMin === 0 ? [] : [{ at: iso(a.primaryBreachMin), lands: board.landsPerH, greens: board.greensPerH }];
    return crosscheckWorldKpi(r, r.id.toUpperCase(), map, board, history);
  }) : readings;
  const verdicts = judgeFleet(checked, policy, now);
  const events: ElanSimEvent[] = [];
  for (const v of verdicts) {
    const a = agents.find(x => x.id === v.id)!;
    const detail = `${v.id} ${v.health} · 깃발 ${v.flags.join(',') || '—'} · 틱 ${v.tickAgeMin}분 전 · 행동 ${v.acted}${v.unmeasured?.length ? ` · 모름 ${v.unmeasured.join(',')}` : ''} · 미답 우편 ${a.unansweredMail ?? '?'} · 소비자 없는 처방 ${a.prescriptionsUnconsumed ?? '?'}`;
    if (v.health === 'sick' || v.health === 'degraded') events.push({ tick: 1, kind: 'incident', row: v.id, detail });
    else if (v.health === 'unknown') events.push({ tick: 1, kind: 'refused', row: v.id, detail });
    else events.push({ tick: 1, kind: 'acted', row: v.id, detail });
  }
  const row: ElanSimTickRow = {
    tick: 1, at: now.toISOString(), woke: true,
    kpi: { name: 'sick_or_degraded', value: verdicts.filter(v => v.health === 'sick' || v.health === 'degraded').length, ok: null },
    judgement: verdicts.map(v => `${v.id}=${v.health}`).join(' · '),
    actions: [], refused: [], events: [], resources: { brainCalls: 0, costUsd: 0 },
  };
  return { kind: 'world:fleet-audit', events, ticks: [row], warnings: [] };
}
