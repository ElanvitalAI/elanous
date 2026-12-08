import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { listCards } from '../loop-agent/card.js';
import { liveStateRoot } from '../loop-agent/live.js';
import { agentHome } from '../loop-agent/memory.js';
import type { KpiObservation } from './self-timer-watch.js';

/** Read the primary metric from its loop agent's tick receipt, using goal.yaml to resolve the producer. */
export function readKpiObservation(metric: string, stateRoot = liveStateRoot()): KpiObservation | null {
  const owners = listCards().cards.filter(card => card.kpi.name === metric);
  if (owners.length !== 1) return null;
  const id = owners[0]!.id;
  const path = join(agentHome(stateRoot, id), 'last-tick.json');
  try {
    const tick = JSON.parse(readFileSync(path, 'utf8')) as { id?: string; at?: string; kpi?: number; error?: string; level?: string };
    if (tick.id !== id || tick.error || tick.level === 'off' || tick.level === 'shadow' ||
        typeof tick.kpi !== 'number' || !Number.isFinite(tick.kpi) || typeof tick.at !== 'string') return null;
    return { value: tick.kpi, observedAt: tick.at, source: `loop:${id}/last-tick.json` };
  } catch {
    return null;
  }
}
