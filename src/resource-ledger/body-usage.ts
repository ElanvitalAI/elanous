import { bodyCostPolicy } from './body-cost.js';
import { readdirSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import type { BodyUsage } from './body-cost-recorder.js';
let ticks: number | undefined;
/** Lifecycle snapshots only. PSS includes descendants; reaped child CPU is counted in its parent's cutime/cstime. */
export function treeBodyUsage(pid: number): BodyUsage | null {
  if (process.platform !== 'linux' || !Number.isSafeInteger(pid) || pid <= 1) return null;
  try {
    ticks ??= Number(execFileSync('getconf', ['CLK_TCK'], { encoding: 'utf8', env: process.env, timeout: bodyCostPolicy().probe_timeout_ms }).trim());
    if (!Number.isFinite(ticks) || ticks <= 0) return null;
    const seen = new Set<number>(); let bytes = 0, cpuSeconds = 0;
    const visit = (id: number) => {
      if (seen.has(id)) return; seen.add(id);
      const base = `/proc/${id}`, stat = readFileSync(`${base}/stat`, 'utf8');
      const fields = stat.slice(stat.lastIndexOf(')') + 2).split(/\s+/);
      const pss = /^Pss:\s+(\d+)\s+kB$/m.exec(readFileSync(`${base}/smaps_rollup`, 'utf8'));
      if (!pss) throw Error('PSS unavailable');
      bytes += Number(pss[1]) * 1024;
      cpuSeconds += [11, 12, 13, 14].reduce((n, i) => n + Number(fields[i]), 0) / ticks!;
      for (const thread of readdirSync(`${base}/task`))
        for (const child of readFileSync(`${base}/task/${thread}/children`, 'utf8').trim().split(/\s+/).filter(Boolean)) visit(Number(child));
    };
    visit(pid);
    return { gib: bytes / 1024 ** 3, cpuSeconds, scratchGib: null };
  } catch { return null; } // A vanished descendant makes this snapshot incomplete, never a measured zero.
}
/** Caller supplies an exclusive body cgroup, so the kernel's lifetime peak and CPU cover exited descendants too. */
export function cgroupBodyUsage(path: string): BodyUsage | null {
  try {
    const read = (name: string) => readFileSync(`${path}/${name}`, 'utf8');
    const cpu = /^usage_usec (\d+)$/m.exec(read('cpu.stat'));
    if (!cpu) return null;
    return { gib: Number(read('memory.current')) / 1024 ** 3, peakGib: Number(read('memory.peak')) / 1024 ** 3,
      cpuSeconds: Number(cpu[1]) / 1e6, scratchGib: null };
  } catch { return null; }
}
/** One completion-time disk measurement; paths and filenames never enter the ledger. */
export function scratchBodyGib(path: string | undefined): number | null {
  if (!path) return null;
  try {
    const kb = Number(execFileSync('du', ['-sk', path], { encoding: 'utf8', env: process.env, timeout: bodyCostPolicy().probe_timeout_ms }).split(/\s+/)[0]);
    return Number.isFinite(kb) && kb >= 0 ? kb / 1024 ** 2 : null;
  } catch { return null; }
}
