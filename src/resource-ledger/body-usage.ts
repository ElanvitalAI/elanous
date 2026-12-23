import { bodyCostPolicy } from './body-cost.js';
import { existsSync, readdirSync, readFileSync, readlinkSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { isTypeCheck } from '../platform/process-tree-probe.js';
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
/** Memory of every process working inside a folder: the commands a body of a shared process started. Null = not known here, or one of
 *  those processes could not be read: a part of the sum would call a large body small. */
export const folderUsageGib = (folder: string, proc = '/proc'): number | null => folderUsage(folder, proc)?.gib ?? null;

/** The same, with the part type checks hold. */
export function folderUsage(folder: string, proc = '/proc'): { gib: number; checkGib: number } | null {
  if (proc === '/proc' && process.platform !== 'linux') return null;
  const gone = (error: unknown) => ['ENOENT', 'ESRCH'].includes((error as NodeJS.ErrnoException).code ?? '');
  let kib = 0, checkKib = 0;
  try {
    for (const id of readdirSync(proc)) if (/^\d+$/.test(id)) {
      let cwd: string;
      try { cwd = readlinkSync(`${proc}/${id}/cwd`); } catch { continue; } // gone, or another user's: not a command of this body
      if (cwd !== folder && !cwd.startsWith(`${folder}/`)) continue;
      try {
        const held = /^Pss:\s+(\d+)\s+kB$/m.exec(readFileSync(`${proc}/${id}/smaps_rollup`, 'utf8'));
        if (!held) return null;
        kib += Number(held[1]);
        let argv: string[] = [];
        try { argv = readFileSync(`${proc}/${id}/cmdline`, 'utf8').split('\0'); } catch { /* its memory still counts for the body */ }
        if (isTypeCheck(argv)) checkKib += Number(held[1]);
      } catch (error) { if (!gone(error) || existsSync(`${proc}/${id}`)) return null; } // counted out only when it really ended between the two reads
    }
    return { gib: kib / 1024 ** 2, checkGib: checkKib / 1024 ** 2 };
  } catch { return null; }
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
