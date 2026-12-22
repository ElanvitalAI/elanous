// The judge's own tick as a dependency-free read (bundled readers cannot require ./live.ts — it runs a CLI at top level).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/** JUDGE-GREEN-ZERO-1209: the judge stage read from the judge butler's own tick (kpi) — the throughput-controller row the doctor
 *  read greens from went stale at 07:06Z and its last row carries no `greens`, so greens_per_hour was null and the doctor said
 *  «clear» at greens 0/h · queue 772 min. Null = no fresh judge tick. */
export function judgeStageKpi(root: string, now: number, maxAgeMin: number): { greens: number | null; queueWaitMin: number | null } {
  const tick = read<{ at?: string; kpi?: { greensLastHour?: unknown; judgeQueueMedianWaitMin?: unknown } }>(
    join(root, 'loop-agents', 'judge-butler', 'last-tick.json'));
  const at = tick?.at ? Date.parse(tick.at) : NaN;
  if (!Number.isFinite(at) || now < at || now - at > maxAgeMin * 60_000) return { greens: null, queueWaitMin: null };
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  return { greens: num(tick?.kpi?.greensLastHour), queueWaitMin: num(tick?.kpi?.judgeQueueMedianWaitMin) };
}
function read<T>(p: string): T | null { try { return JSON.parse(readFileSync(p, 'utf8')) as T; } catch { return null; } }
