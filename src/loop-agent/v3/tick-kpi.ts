import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { cardsRoot } from '../card.js';
import { agentHome } from '../memory.js';
import { resolveOrganAlias } from '../organ-id.js';
import { lintAgentDir, type AgentKpi } from './agent-yaml.js';
import { valueAt } from './listed.js';
import { loadLiaisonMap, SITUATION_FILE } from '../../kit/liaison/index.js';
import { situationDir } from '../../kit/liaison/live.js';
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

/** The coordinator's primary flow KPI (liaison-map primary_kpi = agent.yaml kpis[0]) against its target IN FORCE.
 *  ORGAN-TARGET-FROM-PHASE-LEDGER: the target is read through organTargetInForce (the OP phase ledger over the YAML base), and the
 *  verdict `ok` is the line's own verdict — so a tick that prints «lands_per_hour 8 /h (target ≥ 30)» can no longer say kpiOk true
 *  because a separate control KPI (hot_file_churn_refusals 0) held. ok = null when the value is not measured. */
export function coordinatorKpi(id: string, address: string, stateRoot: string, now: Date): { line: string; ok: boolean | null; target: number } | undefined {
  const map = loadLiaisonMap();
  if (!map) return undefined;
  // A merged lead owns the board stage. Its installed worker still owns the phase subscription.
  const owner = resolveOrganAlias(address);
  const primary = map.actors.get(owner)?.primaryKpi;
  if (!primary && owner === address) return undefined;
  const root = cardsRoot();
  const compiled = lintAgentDir(join(root, id), { triggersDir: join(root, '..', 'triggers') }).compiled;
  const yamlKpi = compiled?.kpis[0];
  if (!yamlKpi || (primary && yamlKpi.name !== primary)) return undefined;
  const measure = map.kpiTree.stages.find(stage => stage.owner === owner && stage.kpi === yamlKpi.name)?.measure;
  if (!primary && !measure) return undefined;
  const inForce = yamlKpi.ref ? organTargetInForce(address, yamlKpi.ref, compiled?.policies ?? {}, stateRoot, now.getTime()) : null;
  const kpi: AgentKpi = inForce === null ? yamlKpi : { ...yamlKpi, target: inForce };
  const verdict = (value: number | null) => ({ line: tickKpiLine(kpi, value), target: kpi.target,
    ok: typeof value !== 'number' ? null : kpi.dir === 'at_least' ? value >= kpi.target : value <= kpi.target });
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
  const snapshot = readJson(join(situationDir(stateRoot), SITUATION_FILE));
  const v = valueAt(snapshot, measure);
  return verdict(typeof v === 'number' && Number.isFinite(v) ? v : null);
}

/** The tick record the coordinator writes (cli.ts → runLockedTick → last-tick.json): the printed flow line and kpiOk tell the same
 *  story. A measured flow KPI is kpiOk — missed → false even when the body's control KPI held, met → true even when it did not
 *  (controlKpiOk keeps the body's verdict) · an
 *  unmeasured flow KPI is marked «flow unmeasured» with flowKpiOk null — never counted as met by the rollup (kit/kpi/rollup) · it
 *  blocks nothing (no restart · no ladder: the body's breach state is untouched). */
export function withFlowVerdict<T extends { readonly kpiLine?: string | null; readonly kpiOk?: boolean | null }>(r: T, flow: { line: string; ok: boolean | null } | undefined): T {
  if (!flow) return r;
  return { ...r, kpiLine: flow.ok === null ? `${flow.line} · flow unmeasured` : flow.line, controlKpiLine: r.kpiLine, controlKpiOk: r.kpiOk, flowKpiOk: flow.ok,
    // TC-SUBKPI-MISJUDGE-DSP (12-18 TC sub watch): a MET flow line kept the body's control verdict — DSP's tick printed
    // «hand_switch_p50_min 0.4 분 (target ≤ 3)» with kpiOk false (its control KPI idle_hands_with_ready_cells breached) and TC filed a
    // misjudge. One verdict source: a measured flow line IS kpiOk (met → true · missed → false) · the body's own verdict stays in
    // controlKpiOk · unmeasured (null) keeps the body's kpiOk (the line says «flow unmeasured» and is never read as met).
    ...(flow.ok !== null ? { kpiOk: flow.ok } : {}) };
}

/** Sample on first judgement so the breach ladder and last-tick.json use the same phase and
 *  measurement even when the board changes during escalation. A skipped judgement still
 *  samples at record time. Cache absence too, and never carry a sample across ticks. */
export async function coordinatorTickRecord<T extends { readonly kpiLine?: string | null; readonly kpiOk?: boolean | null }>(
  id: string, address: string, stateRoot: string, now: Date,
  body: (flowKpi: () => ReturnType<typeof coordinatorKpi>) => Promise<T>,
): Promise<T> {
  let sample: ReturnType<typeof coordinatorKpi> | null = null;
  const flowKpi = () => {
    if (sample === null) sample = coordinatorKpi(id, address, stateRoot, now);
    return sample;
  };
  const report = await body(flowKpi);
  return withFlowVerdict(report, flowKpi());
}

/** The reporting KPI line (target in force · see coordinatorKpi). */
export function coordinatorKpiLine(id: string, address: string, stateRoot: string, now: Date): string | undefined {
  return coordinatorKpi(id, address, stateRoot, now)?.line;
}
