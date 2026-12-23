import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { appendLoopLog } from './loop-log.js';
import { withOpsValues } from '../kit/ops-values/reader.js';

/** CAPACITY-OPS-VALUES: the YAML default with the ledger overlay on top (`eln ops-value set tick-spawn.yaml#max_children …`) —
 *  max_children · max_children_ceiling · stage_shares.<s>.max_children move by one audited row, not a PR. */
export function tickLoadPolicy(read = () => readFileSync(join(import.meta.dir, '../../graphs/policies/tick-spawn.yaml'), 'utf8'), opts: { stateRoot?: string } = {}) {
  let raw: Record<string, unknown> = {};
  try { raw = (withOpsValues('tick-spawn.yaml', parse(read()), opts) as Record<string, unknown> | null) ?? {}; } catch { /* unreadable policy admits one child */ }
  function bounded(key: string, low: number, high: number, source = raw) {
    const n = source[key];
    return typeof n === 'number' && Number.isFinite(n) ? Math.min(high, Math.max(low, Math.floor(n))) : low;
  }
  const windowSec = bounded('idle_window_sec', 60, 86400);
  const max = bounded('max_children', 1, 64);
  let own = 0; // slots taken out of max_children by `from_ordinary` shares: the total of both never exceeds max_children
  // All graphs in a share point to the same reservation counter in tickRoom.
  const stages = new Map<string, { name: string; max: number; dedicated?: boolean; first?: string; ownCpuGroup?: boolean }>();
  const council = { graphs: new Set<string>(), missed: 2, cardTo: '' };
  const shares = raw.stage_shares;
  if (shares && typeof shares === 'object' && !Array.isArray(shares)) {
    for (const [name, spec] of Object.entries(shares)) {
      if (!/^[a-z][a-z0-9_]*$/.test(name) || !Array.isArray(spec?.graphs)) continue;
      const graphs = new Set<string>();
      for (const id of spec.graphs)
        if (typeof id === 'string' && id.trim() && !stages.has(id)) graphs.add(id);
      // Disabling the slot must leave recovery and alarms active.
      if (name === 'council') {
        council.graphs = graphs;
        if (Number.isFinite(spec.missed_windows)) council.missed = bounded('missed_windows', 1, 24, spec);
        if (typeof spec.card_to === 'string') council.cardTo = spec.card_to.trim();
      }
      // Single flight per graph. Invalid shares fall back to ordinary admission. CAPACITY-OPS-VALUES r3: an explicit 0 (YAML or a
      // ledger row) is a real cap — the share is kept and admits no child (it never widens the share to ordinary admission).
      const explicit = spec?.max_children === 0;   // a negative or non-number stays invalid (no share)
      const limit = bounded('max_children', 0, spec.dedicated === true ? graphs.size : Math.min(max, graphs.size), spec);
      if (!limit && (!explicit || name === 'council')) continue; // a zero council slot = ordinary admission · monitoring stays (COUNCIL-RESERVED-SLOT)
      if (!graphs.size) continue;
      // The last ordinary slot is never taken: a share that would take it is not made, and its graphs wait with the ordinary ones.
      if (spec.from_ordinary === true && own + limit >= max) continue;
      const share = { name, max: limit, ...(spec.dedicated === true ? { dedicated: true } : {}),
        ...(typeof spec.first === 'string' && graphs.has(spec.first) ? { first: spec.first } : {}),
        ...(spec.own_cpu_group === true ? { ownCpuGroup: true } : {}) };
      for (const id of graphs) stages.set(id, share);
      if (spec.from_ordinary === true) own += limit;
    }
  }
  const saturation = typeof raw.saturation_card_to === 'string' && raw.saturation_card_to.trim()
    ? { cardTo: raw.saturation_card_to.trim(), windowMin: bounded('saturation_window_min', 1, 1440) } : undefined;
  const s = raw.short_runs && typeof raw.short_runs === 'object' ? raw.short_runs as Record<string, unknown> : null;
  const short = s && bounded('max_children', 0, 64, s) ? { max: bounded('max_children', 0, 64, s), busyMax: Math.min(bounded('busy_max_children', 1, 64, s), bounded('max_children', 0, 64, s)),
    busyLoad1: bounded('busy_load1', 1, 10_000, s), limitMs: Math.max(1, Number(s.limit_min) || 0) * 60_000, lastRuns: bounded('last_runs', 1, 50, s) } : undefined;
  return { max: max - own, saturation, ceiling: Math.max(max - own, bounded('max_children_ceiling', max, 64) - own), stages, council, short, cpu: bounded('idle_cpu_percent', 1, 100),
    refill: { untilSec: bounded('refill_until_sec', 0, 110), pollSec: bounded('refill_poll_sec', 1, 60) },
    windowSec, sampleSec: bounded('sample_sec', 5, windowSec / 2) };
}

export function thinkBudget(floor: number, ceiling: number, waiting: number, load: { load1: number | null; ncpu: number }) {
  const { load1, ncpu } = load;
  const headroom = load1 !== null && Number.isFinite(load1) && load1 >= 0 && Number.isInteger(ncpu) && ncpu > 0
    ? Math.max(0, 1 - load1 / ncpu) : null;
  const room = Math.floor((ceiling - floor) * (headroom ?? 0));
  const cap = floor + Math.min(waiting, room);
  const reason = headroom === null ? 'load-unreadable' : !waiting ? 'no-demand'
    : cap === ceiling ? 'ceiling' : waiting > room ? 'load-limited' : 'demand';
  return { floor, ceiling, waiting, load1, ncpu, headroom, cap, reason };
}

// Compare CPU deltas, not lifetime %CPU. An attached interval breaks the episode.
export function idleCpuObserver(kind: 'side' | 'loop view', policy: ReturnType<typeof tickLoadPolicy>,
  report: (row: object) => void) {
  let last: { age: number; micros: number; attached: boolean } | undefined;
  let hot = 0, reported = false;
  return (age: number, micros: number, attached: boolean) => {
    const prev = last;
    last = { age, micros, attached };
    if (!prev) return;
    const elapsed = age - prev.age;
    const cpu = (micros - prev.micros) / (elapsed * 10000);
    if (attached || prev.attached || elapsed <= 0 || cpu <= policy.cpu) {
      hot = 0; reported = false; return;
    }
    hot += elapsed;
    if (!reported && hot >= policy.windowSec) {
      report({ at: new Date().toISOString(), owner: 'guardian', event: 'idle-high-cpu', kind, pid: process.pid,
        ageSec: Math.floor(age), cpuPercent: cpu, windowSec: hot });
      reported = true;
    }
  };
}

export function watchIdleCpu(kind: 'side' | 'loop view', root: string, attached: () => boolean) {
  const policy = tickLoadPolicy();
  const observe = idleCpuObserver(kind, policy, row => appendLoopLog('guardian', JSON.stringify(row) + '\n', root));
  function sample() {
    const { user, system } = process.cpuUsage();
    try { observe(process.uptime(), user + system, attached()); }
    catch (error) { console.warn('Idle CPU observation failed', error); }
  }
  sample();
  const timer = setInterval(sample, policy.sampleSec * 1000);
  timer.unref();
  return () => clearInterval(timer);
}
