import { execFileSync } from 'node:child_process';
import { cpus, loadavg } from 'node:os';
import type { HqLoadPolicy } from './load-policy.js';

export interface HqLoadSample {
  readonly host: string;
  readonly at: number;
  readonly load1: number;
  readonly ncpu: number;
  readonly processTable: string | null;
}

export interface HqLoadReceipt {
  readonly host: string;
  readonly at: number;
  readonly ratio: number | null;
  readonly anywhereProcesses: number | null;
  readonly workloads: readonly string[];
  readonly healthySince: number | null;
  readonly validUntil: number;
  readonly done: boolean;
}

/** One sample from the guardian pulse. A gap, failed observation, or HQ move restarts the window. */
export function recordHqLoad(policy: HqLoadPolicy, sample: HqLoadSample, previous?: HqLoadReceipt): HqLoadReceipt {
  const { host, at, load1, ncpu, processTable } = sample;
  const ratio = Number.isFinite(load1) && load1 >= 0 && Number.isInteger(ncpu) && ncpu > 0 ? load1 / ncpu : null;
  const workloads = new Set<string>();
  let anywhereProcesses: number | null = null;
  if (processTable?.trim()) {
    anywhereProcesses = 0;
    for (const command of processTable.split('\n')) {
      const matched = [...policy.processes].filter(([, pattern]) => pattern.test(command));
      if (!matched.length) continue;
      anywhereProcesses += 1;
      for (const [workload] of matched) workloads.add(workload);
    }
  }
  const continuous = previous?.host === host && previous.at < at && at - previous.at <= policy.maxGapMs;
  const healthy = ratio !== null && ratio <= policy.maxPerCpu && anywhereProcesses === 0;
  const healthySince = healthy ? (continuous ? previous.healthySince ?? at : at) : null;
  return {
    host, at, ratio, anywhereProcesses, workloads: [...workloads], healthySince,
    validUntil: at + policy.maxGapMs,
    done: healthySince !== null && at - healthySince >= policy.windowMs,
  };
}

export function localHqLoadSample(host: string, at: number): HqLoadSample {
  let processTable: string | null = null;
  try {
    processTable = execFileSync('ps', ['-axww', '-o', 'command='], {
      encoding: 'utf8', timeout: 2_000, maxBuffer: 16 * 1024 * 1024,
    });
  } catch { /* The receipt marks an unread census as unknown. */ }
  return { host, at, load1: loadavg()[0]!, ncpu: cpus().length, processTable };
}
