import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { appendLoopLog } from './loop-log.js';

export function tickLoadPolicy(read = () => readFileSync(join(import.meta.dir, '../../graphs/policies/tick-spawn.yaml'), 'utf8')) {
  let raw: Record<string, unknown> = {};
  try { raw = parse(read()) ?? {}; } catch { /* unreadable policy admits one child */ }
  function bounded(key: string, low: number, high: number) {
    const n = raw[key];
    return typeof n === 'number' && Number.isFinite(n) ? Math.min(high, Math.max(low, Math.floor(n))) : low;
  }
  const windowSec = bounded('idle_window_sec', 60, 86400);
  return { max: bounded('max_children', 1, 64), cpu: bounded('idle_cpu_percent', 1, 100),
    windowSec, sampleSec: bounded('sample_sec', 5, windowSec / 2) };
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
