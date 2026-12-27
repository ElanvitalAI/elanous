// COUNCIL-NAMES-THE-LAUNCHER-JAM: why no new hands start, when the launcher itself is what is busy. On 12-23 two meetings in a row ordered
// «unblock the hands» while the fleet conductor had put out 0 and 4 goals in half an hour, with more than 200 waiting: each round of it
// took 25 to 35 minutes, and reading, collecting and writing took most of that. A goal cannot start faster than the round that starts it.
import { readGraphFile } from '../../graph-v2/graph-document.js';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { StageRow } from '../stage-capacity/index.js';

const MIN = 60_000; // not-policy: unit conversion
export const LAUNCHER_WINDOW_MIN = 30; // not-policy: one meeting's half hour, as long as one slow round
const FULL = 2 / 3; // not-policy: rounds start some minutes apart, so a launcher that works two thirds of the window has no time to give
export interface LauncherFacts { readonly placed: number; readonly left: number; readonly busyMin: number; readonly now: string | null; readonly steps: readonly { readonly step: string; readonly min: number }[] }
interface Node { nodeId: string; startedAt?: string; endedAt?: string; output?: unknown }

/** What the conductor did in the last half hour, from its own run records. null = its records were not readable or say nothing about it. */
export function launcherFacts(root: string, nowMs: number): LauncherFacts | null {
  const dir = join(root, 'graph-runs/fleet-conductor'), from = nowMs - LAUNCHER_WINDOW_MIN * MIN;
  try {
    const graph = readGraphFile(resolve(import.meta.dir, '../../../graphs/triggers/fleet-conductor.yaml')) as { nodes?: { node_id?: string; recipe?: string }[] };
    const place = graph.nodes?.find(n => n.recipe === 'cmd:fleet-conductor-place')?.node_id;
    if (!place) return null;
    // A round may be an hour long and one more may still be open: the runs touched within two windows hold everything that counts.
    const runs = readdirSync(dir).filter(f => f.endsWith('.json')).map(f => join(dir, f)).filter(f => statSync(f).mtimeMs >= from - LAUNCHER_WINDOW_MIN * MIN)
      .flatMap(f => { try { return [JSON.parse(readFileSync(f, 'utf8')) as { status?: string; startedAt?: string; nodes?: Node[] }]; } catch { return []; } })
      .sort((a, b) => String(a.startedAt).localeCompare(String(b.startedAt)));
    const spent = new Map<string, number>(); let placed = 0, left: number | null = null, now: string | null = null;
    for (const [i, run] of runs.entries()) for (const n of run.nodes ?? []) {
      const start = Date.parse(n.startedAt ?? ''), open = !n.endedAt && run.status === 'running' && i === runs.length - 1, end = n.endedAt ? Date.parse(n.endedAt) : open ? nowMs : start;
      if (!(start <= nowMs)) continue;
      const ms = Math.min(end, nowMs) - Math.max(start, from);
      if (ms > 0) spent.set(n.nodeId, (spent.get(n.nodeId) ?? 0) + ms);
      if (end >= nowMs) now = n.nodeId;
      if (n.nodeId !== place || !n.endedAt || end > nowMs) continue;
      const out = (typeof n.output === 'string' ? JSON.parse(n.output) : n.output ?? {}) as { goals?: number; left?: number };
      if (!Number.isFinite(out.left) || out.left! < 0 || !Number.isFinite(out.goals) || out.goals! < 0) return null;
      left = out.left!;
      if (end > from) placed += out.goals!;
    }
    if (!spent.size || left === null) return null;
    const steps = [...spent].map(([step, ms]) => ({ step, min: Math.round(ms / MIN) })).sort((a, b) => b.min - a.min);
    return { placed, left, busyMin: Math.round([...spent.values()].reduce((a, b) => a + b, 0) / MIN), now, steps: steps.slice(0, 3) };
  } catch { return null; }
}

/** The jam is the launcher's own round: it worked all the time, goals were waiting, and it still put out less than the hands stage needs. Pure. */
export function launcherJam(s: Pick<StageRow, 'id' | 'target'>, f: LauncherFacts | null): string | null {
  if (s.id !== 'hands' || !f || s.target === null) return null;
  if (f.placed >= s.target * LAUNCHER_WINDOW_MIN / 60 || f.left <= f.placed || f.busyMin < LAUNCHER_WINDOW_MIN * FULL) return null;
  return `the launcher put out ${f.placed} goals in ${LAUNCHER_WINDOW_MIN} min with ${f.left} waiting and was busy ${f.busyMin} of them: ${f.steps.map(x => `${x.step} ${x.min} min`).join(', ')}${f.now ? ` · now in ${f.now}` : ''}`;
}
