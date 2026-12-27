// Cross-check a control KPI against the owner's declared primary KPI and the situation board.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadLiaisonMap, SITUATION_FILE, type LiaisonMap } from '../liaison/index.js';
import { situationDir } from '../liaison/live.js';
import type { FleetReading } from './index.js';

export function crosscheckWorldKpi(r: FleetReading, address: string, map: LiaisonMap | null, board: unknown, history: readonly unknown[]): FleetReading {
  if (!map) return { ...r, kpiState: 'unknown', breachSince: null };
  const primary = map.actors.get(address)?.primaryKpi;
  if (!primary) return r;
  const stage = map?.kpiTree.stages.find(s => s.owner === address && s.kpi === primary);
  if (!stage?.measure || !stage.want) return { ...r, kpiState: 'unknown', breachSince: null };
  const b = board && typeof board === 'object' ? board as Record<string, unknown> : {};
  const want = 'at_least' in stage.want ? stage.want.at_least : stage.want.at_most;
  const targets = b.targets && typeof b.targets === 'object' ? b.targets as Record<string, unknown> : {};
  const target = typeof want === 'number' ? want : want.startsWith('$targets.') ? targets[want.slice(9)] : null;
  const value = b[stage.measure];
  if (typeof value !== 'number' || !Number.isFinite(value) || typeof target !== 'number' || !Number.isFinite(target)) return { ...r, kpiState: 'unknown', breachSince: null };
  const breached = (v: number) => 'at_least' in stage.want! ? v < target : v > target;
  if (!breached(value)) return r.kpiState === 'breach' ? r : { ...r, kpiState: 'ok', kpi: value, breachSince: null };
  // Throughput history is the only historical source with these measurements. Unknown/broken rows stop the clock.
  const historyKey = stage.measure === 'landsPerH' ? 'lands' : stage.measure === 'greensPerH' ? 'greens' : null;
  let since: string | null = null;
  if (historyKey) for (const entry of [...history].reverse()) {
    if (!entry || typeof entry !== 'object') break;
    const row = entry as Record<string, unknown>, v = row[historyKey], at = row.at;
    if (typeof at !== 'string' || !Number.isFinite(Date.parse(at)) || typeof v !== 'number' || !Number.isFinite(v) || !breached(v)) break;
    since = at;
  }
  return { ...r, kpiState: 'breach', kpi: value, breachSince: since, controlKpiFalseGreen: r.kpiState === 'ok' };
}

export function liveWorldKpi(r: FleetReading, address: string, stateRoot: string): FleetReading {
  const map = loadLiaisonMap();
  let board: unknown = null;
  try { board = JSON.parse(readFileSync(join(situationDir(stateRoot), SITUATION_FILE), 'utf8')); } catch { /* unknown */ }
  let history: unknown[] = [];
  try { history = readFileSync(join(stateRoot, 'loops', 'throughput-controller.jsonl'), 'utf8').split('\n').filter(Boolean).map(line => { try { return JSON.parse(line); } catch { return null; } }); } catch { /* no known breach start */ }
  return crosscheckWorldKpi(r, address, map, board, history);
}
