import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { cardsRoot } from '../card.js';
import { agentHome } from '../memory.js';
import { resolveOrganAlias } from '../organ-id.js';
import { lintAgentDir, type AgentKpi } from './agent-yaml.js';
import { valueAt } from './listed.js';
import { loadLiaisonMap, SITUATION_FILE } from '../../kit/liaison/index.js';
import { livePipelineBoard } from '../../kit/pipeline/live.js';
import { organTargetInForce } from '../../kit/op-phase/live.js';

const OWN_KPI_FRESH_MS = 3_600_000; // not-policy: an hour-old file is of an earlier tick

export function tickKpiLine(kpi: AgentKpi, value: number | null): string {
  const goal = kpi.dir === 'at_least' ? '≥' : '≤';
  return `${kpi.name} ${value ?? 'unknown'}${kpi.unit ? ` ${kpi.unit}` : ''} (target ${goal} ${kpi.target})`;
}

const readJson = (file: string): unknown => {
  try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return null; }
};

export function ownTickKpiLine(kpi: AgentKpi | undefined, home: string, tick?: unknown): string | undefined {
  if (!kpi) return undefined;
  const source = kpi.fromFile ? readJson(join(home, kpi.fromFile)) : tick;
  return tickKpiLine(kpi, kpi.from ? valueAt(source, kpi.from, kpi.fromWhere) : null);
}

export function compiledFirstKpi(id: string): AgentKpi | undefined {
  const root = cardsRoot();
  return lintAgentDir(join(root, id), { triggersDir: join(root, '..', 'triggers') }).compiled?.kpis[0];
}

/** Select the agent's primary KPIs (tier: primary in agent.yaml). When no KPI declares a tier, fall back to kpis[0] for
 *  legacy definitions; when tiers are declared and none is primary, return [] (control KPIs are informational only). */
export function primaryKpisOf(compiled: { readonly kpis: readonly AgentKpi[] } | null | undefined): readonly AgentKpi[] {
  if (!compiled?.kpis.length) return [];
  const primaries = compiled.kpis.filter(k => k.tier === 'primary');
  if (primaries.length) return primaries;
  return compiled.kpis.some(k => k.tier !== undefined) ? [] : [compiled.kpis[0]!];
}

function evalCoordinatorKpi(
  id: string,
  address: string,
  owner: string,
  yamlKpi: AgentKpi,
  policies: Readonly<Record<string, number>>,
  map: ReturnType<typeof loadLiaisonMap>,
  stateRoot: string,
  now: Date,
): { line: string; ok: boolean | null; target: number; name: string; value: number | null } {
  const measure = map?.kpiTree.stages.find(stage => stage.owner === owner && stage.kpi === yamlKpi.name)?.measure;
  const inForce = yamlKpi.ref ? organTargetInForce(address, yamlKpi.ref, policies, stateRoot, now.getTime()) : null;
  const kpi: AgentKpi = inForce === null ? yamlKpi : { ...yamlKpi, target: inForce };
  const verdict = (value: number | null) => ({
    name: kpi.name,
    value,
    line: tickKpiLine(kpi, value),
    target: kpi.target,
    ok: typeof value !== 'number' || !Number.isFinite(value) ? null : kpi.dir === 'at_least' ? value >= kpi.target : value <= kpi.target,
  });
  if (!measure && yamlKpi.fromFile && yamlKpi.from) {   // the organ measured it itself, in this tick
    const own = readJson(join(agentHome(stateRoot, id), yamlKpi.fromFile)), v = valueAt(own, yamlKpi.from, yamlKpi.fromWhere);
    const age = now.getTime() - Date.parse(String((own as { at?: unknown } | null)?.at));
    return verdict(typeof v === 'number' && age < OWN_KPI_FRESH_MS ? v : null);
  }
  if (!measure) return verdict(null);
  if (measure === 'pipelineBalanceBreaches') {
    try { return verdict(livePipelineBoard(stateRoot, now.getTime())?.balanceBreaches.length ?? null); }
    catch { return verdict(null); }
  }
  const { situationDir } = require('../../kit/liaison/live.js') as typeof import('../../kit/liaison/live.js');
  const snapshot = readJson(join(situationDir(stateRoot), SITUATION_FILE));
  const v = valueAt(snapshot, measure);
  return verdict(typeof v === 'number' && Number.isFinite(v) ? v : null);
}

/** The coordinator's primary flow KPI (agent.yaml tier: primary) against its target IN FORCE.
 *  ORGAN-TARGET-FROM-PHASE-LEDGER: the target is read through organTargetInForce (the OP phase ledger over the YAML base), and the
 *  verdict `ok` is the line's own verdict — so a tick that prints «lands_per_hour 8 /h (target ≥ 30)» can no longer say kpiOk true
 *  because a separate control KPI (hot_file_churn_refusals 0) held. ok = null when the value is not measured. */
export function coordinatorKpi(id: string, address: string, stateRoot: string, now: Date, root = cardsRoot()): { line: string; ok: boolean | null; target: number; name?: string; value?: number | null } | undefined {
  const map = loadLiaisonMap();
  const owner = resolveOrganAlias(address);
  const compiled = lintAgentDir(join(root, id), { triggersDir: join(root, '..', 'triggers') }).compiled;
  const primaries = primaryKpisOf(compiled);
  if (!primaries.length) return undefined;
  const hasExplicitPrimary = compiled?.kpis.some(k => k.tier === 'primary') ?? false;
  if (!hasExplicitPrimary) {
    if (!map) return undefined;
    const primary = map.actors.get(owner)?.primaryKpi;
    if (!primary && owner === address) return undefined;
    const yamlKpi = primaries[0]!;
    const measure = map.kpiTree.stages.find(stage => stage.owner === owner && stage.kpi === yamlKpi.name)?.measure;
    if (primary && yamlKpi.name !== primary && !(yamlKpi.ref && measure)) return undefined;
    if (!primary && !measure) return undefined;
  }
  const evaluated = primaries.map(k => evalCoordinatorKpi(id, address, owner, k, compiled?.policies ?? {}, map, stateRoot, now));
  // A miss is decisive; otherwise every primary must be measured before reporting success.
  return evaluated.find(e => e.ok === false) ?? evaluated.find(e => e.ok === null) ?? evaluated[0];
}

/** The tick record the coordinator writes (cli.ts → runLockedTick → last-tick.json): the printed flow line and kpiOk tell the same
 *  story. A measured flow KPI is kpiOk — missed → false even when the body's control KPI held, met → true even when it did not
 *  (controlKpiOk keeps the body's verdict) · an
 *  unmeasured flow KPI is marked «flow unmeasured» with flowKpiOk null — never counted as met by the rollup (kit/kpi/rollup) · it
 *  blocks nothing (no restart · no ladder: the body's breach state is untouched). */
export function withFlowVerdict<T extends { readonly kpiLine?: string | null; readonly kpiOk?: boolean | null }>(r: T, flow: { line: string; ok: boolean | null } | undefined): T {
  if (!flow) return r;
  return { ...r, kpiLine: flow.ok === null ? `${flow.line} · flow unmeasured` : flow.line, controlKpiLine: r.kpiLine, controlKpiOk: r.kpiOk, flowKpiOk: flow.ok,
    // Control is informational: neither a pass nor a failure measures the primary.
    kpiOk: flow.ok };
}

/** Sample on first judgement so the breach ladder and last-tick.json use the same phase and
 *  measurement even when the board changes during escalation. A skipped judgement still
 *  samples at record time. Cache absence too, and never carry a sample across ticks. */
export async function coordinatorTickRecord<T extends { readonly kpiLine?: string | null; readonly kpiOk?: boolean | null }>(
  id: string, address: string, stateRoot: string, now: Date,
  body: (flowKpi: () => ReturnType<typeof coordinatorKpi>) => Promise<T>,
  root = cardsRoot(),
): Promise<T> {
  let sample: ReturnType<typeof coordinatorKpi> | null = null;
  const flowKpi = () => {
    if (sample === null) sample = coordinatorKpi(id, address, stateRoot, now, root);
    return sample;
  };
  const report = await body(flowKpi);
  return withFlowVerdict(report, flowKpi());
}

/** The reporting KPI line (target in force · see coordinatorKpi). */
export function coordinatorKpiLine(id: string, address: string, stateRoot: string, now: Date): string | undefined {
  return coordinatorKpi(id, address, stateRoot, now)?.line;
}
