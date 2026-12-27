// JUDGE-BUTLER-V3-LISTED (LOOP-AGENTS-AS-PLUGINS · 대표 11-28 15:3x «감독자들이 다 도는지 · 기존 것 통합 및 플러그인화»).
//
// S: `eln loop agent list` listed only v2 cards (goal.yaml `runtime: v2`). The agents whose body is one bespoke node kind —
//    judge-butler (judge-butler.tick) · land-steward (land-graph.tick) · guardian (guardian.pulse) — were a «(bespoke)» line
//    with no L0, level, last tick or KPI, and `eln loop agent <id> status` said «KPI ?».
// C: agent.yaml already names the body (body.entry_node → its kind), the L0 (supervisor.duty), the KPIs and the trigger; only
//    the KPI value had no address — each body writes it under its own field names in its tick file.
// A: one generic reader for every agent.yaml that has no v2 card. A KPI's value is `kpis[].from` (a dotted path into the tick
//    file · an array counts its length) — the numbers stay in agent.yaml, the reader keeps none. The body runs through the
//    shared door `eln loop agent <id> tick`: the entry node kind's runner (kind-runners.ts) — the bespoke CLI doors stay aliases.
// GUARDIAN-KPI-FROM: a body whose snapshot is another file of its home (guardian = last-pulse.json · its sub KPI rows) names it
//    in YAML — `from: { file, path, where }` · `where` counts the array rows whose fields match (e.g. sub rows with ok false).
//    The last tick falls back to the `at` of the first KPI source file when last-tick.json has none.
//
// 세 얼굴: 관측 = agent.yaml (lint) ⊕ <stateRoot>/loop-agents/<id>/{last-tick.json · level.json} / 판단 근거 = kpis (target ·
//   from) · supervisor duty → seat (org map) / 수복과 인계 = a refused agent.yaml is a row with its first error (never hidden) ·
//   an unreadable tick file = value «?» (모름 — never a false 0).
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { kpiLine, type KpiSpec } from '../card.js';
import { agentHome, fileAgentMemory } from '../memory.js';
import { kpiOk } from '../../kit/kpi/index.js';
import { lintAgentDir, supervisorSeat, type AgentKpi, type CompiledAgent, type KpiWhere } from './agent-yaml.js';
import { unobservable, valueReading, type ContractKpi } from '../../kit/elan-resident/contract.js';

export interface KpiReading { readonly name: string; readonly value: number | null; readonly ok: boolean | null; readonly line: string }
export interface ListedAgent {
  readonly id: string; readonly name: string; readonly address: string; readonly supervisor: string; readonly level: string;
  readonly lastTickAt: string | null; readonly kpis: readonly KpiReading[]; readonly kpi: string; readonly kpiOk: boolean | null;
  /** the body's node kind (agent.yaml body.entry_node) */
  readonly body: string; readonly runtime: 'v3';
}

/** The value at a dotted path: a finite number, or an array's length (with `where`: the rows whose fields all match) · anything
 *  else = null (모름). */
export function valueAt(obj: unknown, path: string, where?: KpiWhere): number | null {
  let v: unknown = obj;
  for (const k of path.split('.')) { if (!v || typeof v !== 'object' || Array.isArray(v)) return null; v = (v as Record<string, unknown>)[k]; }
  if (Array.isArray(v) && where) return v.filter(r => !!r && typeof r === 'object' && Object.entries(where).every(([f, w]) => (r as Record<string, unknown>)[f] === w)).length;
  if (Array.isArray(v)) return v.length;
  if (where) return null;
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

const spec = (k: AgentKpi): KpiSpec => ({ name: k.name, target: k.target, dir: k.dir, unit: k.unit });
const shown = (n: number | null): number | null => (n === null ? null : Number.isInteger(n) ? n : Math.round(n * 100) / 100);

export const TICK_FILE = 'last-tick.json';

/** Every KPI with a `from:` read from its source file (`file(name)` → parsed JSON · null = every value there «?»). KPIs without
 *  `from` are not read here. */
export function kpiReadings(c: Pick<CompiledAgent, 'kpis'>, file: (name: string) => unknown): KpiReading[] {
  return c.kpis.filter(k => !!k.from).map(k => {
    const src = file(k.fromFile ?? TICK_FILE);
    const value = src === null ? null : valueAt(src, k.from!, k.fromWhere);
    return { name: k.name, value, ok: kpiOk(k, value), line: kpiLine(spec(k), shown(value)) };
  });
}

/** ELAN-INTELLIGENCE-CONTRACT: every agent.yaml KPI as a typed reading — a value, or why it cannot be read (no `from:` ·
 *  the file is missing / not JSON · the path is absent or null · the file's `at` is older than `maxAgeMin`). Never `?` without a
 *  reason. `known` = values the body measured itself this tick (a KPI without `from:` it can compute) — they win over the file. */
export function contractKpiReadings(kpis: readonly AgentKpi[], home: string, nowMs: number, maxAgeMin: number,
  known: Readonly<Record<string, number | { readonly unobservable: string }>> = {}): ContractKpi[] {
  const files = new Map<string, { json: unknown } | { why: string }>();
  const load = (name: string): { json: unknown } | { why: string } => {
    if (!files.has(name)) {
      const p = join(home, name);
      if (!existsSync(p)) files.set(name, { why: `${name} 없음` });
      else { try { files.set(name, { json: JSON.parse(readFileSync(p, 'utf8')) as unknown }); } catch { files.set(name, { why: `${name} 읽기 실패(JSON 아님)` }); } }
    }
    return files.get(name)!;
  };
  return kpis.map(k => {
    const base = { name: k.name, dir: k.dir, target: k.target };
    const kn = known[k.name];
    if (typeof kn === 'number') return { ...base, reading: valueReading(kn) };
    if (kn) return { ...base, reading: unobservable(kn.unobservable) };
    if (!k.from) return { ...base, reading: unobservable(`agent.yaml kpis.${k.name} 에 from: 없음 — 읽을 파일 없음`) };
    const name = k.fromFile ?? TICK_FILE;
    const f = load(name);
    // The world guide is a required observation receipt. Preserve ordinary reasoned unknowns as non-defects;
    // only failures of this specific source are contract observation defects.
    const requiredGuide = name === 'world-guide.json' && k.name === 'world_guide_age_min';
    const unavailable = (why: string) => ({ ...base, reading: unobservable(why), ...(requiredGuide ? { observationDefect: true } : {}) });
    if ('why' in f) return unavailable(f.why);
    const error = f.json && typeof f.json === 'object' ? (f.json as { error?: unknown }).error : undefined;
    if (requiredGuide && typeof error === 'string') return unavailable(`${name}: refresh failed: ${error.trim() || 'unknown error'}`);
    const at = f.json && typeof f.json === 'object' && typeof (f.json as { at?: unknown }).at === 'string' ? Date.parse((f.json as { at: string }).at) : NaN;
    if (requiredGuide && !Number.isFinite(at)) return unavailable(`${name}: observation time 없음 또는 유효하지 않음`);
    if (Number.isFinite(at) && (nowMs - at) / 60_000 > maxAgeMin) return unavailable(`stale: ${name} ${Math.round((nowMs - at) / 60_000)}m old > ${maxAgeMin}m`);
    const v = valueAt(f.json, k.from, k.fromWhere);
    if (requiredGuide && v === 1_000_000) return unavailable(`${name}: sentinel ageMin 1000000 (마지막 정상 스냅샷 없음)`);
    return v === null ? unavailable(`${name}: ${k.from} 없음 또는 값 없음(null)`) : { ...base, reading: valueReading(v), ...(Number.isFinite(at) ? { observedAt: new Date(at).toISOString() } : {}) };
  });
}

/** One KPI line for a list row: every read KPI · ok = all met (null when one is unknown and none is breached). */
export function kpiSummary(readings: readonly KpiReading[]): { line: string; ok: boolean | null } {
  if (!readings.length) return { line: 'KPI ? (agent.yaml kpis 에 from: 없음)', ok: null };
  const ok = readings.some(r => r.ok === false) ? false : readings.every(r => r.ok === true) ? true : null;
  return { line: readings.map(r => r.line).join(' · '), ok };
}

const readJson = (p: string): unknown => { try { return JSON.parse(readFileSync(p, 'utf8')) as unknown; } catch { return null; } };

/** Resolve a compiled policy reference against the same snapshot the body uses. */
export function effectiveKpi(k: AgentKpi, policies: Readonly<Record<string, number>>): AgentKpi {
  const target = k.ref ? policies[k.ref] : undefined;
  return typeof target === 'number' && Number.isFinite(target) ? { ...k, target } : k;
}

/** The listed judge has no v2 supervisor card to apply the phase before the resident pass or status read. */
export function listedKpis(c: CompiledAgent, stateRoot: string, nowMs: number): readonly AgentKpi[] {
  if (c.id !== 'judge-butler' || process.env.ELANOUS_PHASE_OFF === '1') return c.kpis;
  const { phasePolicies } = require('../../kit/op-phase/live.js') as typeof import('../../kit/op-phase/live.js');
  const policies = phasePolicies(c.address, c.policies, stateRoot, nowMs);
  return c.kpis.map(k => effectiveKpi(k, policies));
}

/** The listed (v3) row of one compiled agent from its home. */
export function listedRow(c: CompiledAgent, stateRoot: string, fallbackSeat = 'OP', nowMs = Date.now()): ListedAgent {
  const home = agentHome(stateRoot, c.id);
  const files = new Map<string, unknown>();
  const file = (name: string): unknown => { if (!files.has(name)) files.set(name, readJson(join(home, name))); return files.get(name); };
  // LOOP-VIEW-EPOCH-TICK: an epoch-ms `at` (fleet-lead) is a tick too
  const atOf = (j: unknown): string | null => {
    const at = j && typeof j === 'object' ? (j as { at?: unknown }).at : undefined;
    return typeof at === 'string' ? at : typeof at === 'number' && Number.isFinite(at) && at > 0 ? new Date(at).toISOString() : null;
  };
  const firstSource = c.kpis.find(k => !!k.from)?.fromFile ?? TICK_FILE;
  const at = atOf(file(TICK_FILE)) ?? (firstSource !== TICK_FILE ? atOf(file(firstSource)) : null);
  const supervisor = supervisorSeat(c.supervisor, fallbackSeat, {}, c.address);
  const maxAgeMin = c.policies.elan_kpi_max_age_min ?? 60;
  const kpis = listedKpis(c, stateRoot, nowMs);
  const readings = kpiReadings({ kpis }, file).map(r => {
    const k = kpis.find(k => k.name === r.name)!;
    const source = file(k.fromFile ?? TICK_FILE);
    const at = source && typeof source === 'object' ? (source as { at?: unknown }).at : undefined;
    const timestamp = typeof at === 'string' ? Date.parse(at) : typeof at === 'number' ? at : NaN;
    const age = (nowMs - timestamp) / 60_000;
    return Number.isFinite(age) && age > maxAgeMin
      ? { ...r, value: null, ok: null, line: `${kpiLine(spec(k), null)} (stale ${Math.round(age)}m)` }
      : r;
  });
  const sum = kpiSummary(readings);
  const entry = c.body.nodes.find(n => n.node_id === c.body.entry);
  // TC-SUPER-AGENT-TICK: no level set yet → agent.yaml levels.start (a shadow agent read «live» · the same rule as loop-view)
  const lv = fileAgentMemory(stateRoot, c.id, supervisor).level();
  return { id: c.id, name: c.name, address: c.address, supervisor, level: lv.by === 'default' ? c.levels.start : lv.level,
    lastTickAt: at, kpis: readings, kpi: sum.line, kpiOk: sum.ok, body: entry?.kind ?? '?', runtime: 'v3' };
}

/** Every agent.yaml under `cardsRoot` that is not a v2 card (`skip` = the v2 card ids) — refused ones come back as errors. */
export function listedAgents(o: { cardsRoot: string; stateRoot: string; skip: ReadonlySet<string>; nowMs?: number }): { agents: ListedAgent[]; errors: string[] } {
  const agents: ListedAgent[] = []; const errors: string[] = [];
  let ids: string[] = [];
  try { ids = readdirSync(o.cardsRoot).filter(n => !o.skip.has(n) && existsSync(join(o.cardsRoot, n, 'agent.yaml'))).sort(); }
  catch (e) { return { agents, errors: [`${o.cardsRoot}: ${e instanceof Error ? e.message : String(e)}`] }; }
  for (const id of ids) {
    const r = lintAgentDir(join(o.cardsRoot, id), { triggersDir: join(o.cardsRoot, '..', 'triggers') });
    if (!r.ok || !r.compiled) { errors.push(`${id}/agent.yaml refused: ${r.errors[0] ?? 'no compiled agent'}`); continue; }
    agents.push(listedRow(r.compiled, o.stateRoot, undefined, o.nowMs));
  }
  return { agents, errors };
}
