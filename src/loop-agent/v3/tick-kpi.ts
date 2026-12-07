import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { cardsRoot } from '../card.js';
import { lintAgentDir, type AgentKpi } from './agent-yaml.js';
import { valueAt } from './listed.js';
import { loadLiaisonMap, SITUATION_FILE } from '../../kit/liaison/index.js';
import { situationDir } from '../../kit/liaison/live.js';
import { livePipelineBoard } from '../../kit/pipeline/live.js';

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

/** The reporting KPI is independent of the body's action and escalation thresholds. */
export function coordinatorKpiLine(id: string, address: string, stateRoot: string, now: Date): string | undefined {
  const map = loadLiaisonMap();
  const primary = map?.actors.get(address)?.primaryKpi;
  if (!primary) return undefined;
  const kpi = compiledFirstKpi(id);
  if (kpi?.name !== primary) return undefined;
  const measure = map?.kpiTree.stages.find(stage => stage.owner === address && stage.kpi === primary)?.measure;
  if (!measure) return tickKpiLine(kpi, null);
  if (measure === 'pipelineBalanceBreaches') {
    try { return tickKpiLine(kpi, livePipelineBoard(stateRoot, now.getTime())?.balanceBreaches.length ?? null); }
    catch { return tickKpiLine(kpi, null); }
  }
  const snapshot = readJson(join(situationDir(stateRoot), SITUATION_FILE));
  return tickKpiLine(kpi, valueAt(snapshot, measure));
}
