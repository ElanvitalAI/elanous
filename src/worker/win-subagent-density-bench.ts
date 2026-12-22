import { join } from 'node:path';
import { policiesDir } from '../kit/ops-values/reader.js';
// Observation: capsule KPI rows. Decision: live carrier samples + bounded policy.
// Recovery: stop every acquired lease before returning; adapter/cleanup failure is never GREEN.
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';

export type DensityLevel = 'L0' | 'L1' | 'L2';
export type DensityStorage = 'refs-block-clone' | 'ntfs-hardlink-farm';
export interface DensityPolicy { maxConcurrent: number; minFreeRatio: number }
export function densityPolicy(): DensityPolicy {
  const p = parse(readFileSync(join(policiesDir(), 'win-subagent-density-bench.yaml'), 'utf8'));
  if (!Number.isFinite(p?.maxConcurrent) || !Number.isFinite(p?.minFreeRatio)) throw Error('Invalid density policy');
  return { maxConcurrent: Math.trunc(Math.max(1, Math.min(64, p.maxConcurrent))),
    minFreeRatio: Math.max(0.05, Math.min(0.9, p.minFreeRatio)) };
}
export interface DensityRow {
  schema: 'capsule.density/1';
  evidence: 'carrier' | 'synthetic';
  level: DensityLevel;
  storage: DensityStorage;
  peakConcurrent: number;
  samples: number;
  stop: 'limit' | 'memory-pressure' | 'worker-lost' | 'adapter-failed';
  note: 'no-dev-drive' | null;
}
/** Stub port owned by CAPSULE-WORKSPACE-WINDOWS. Handles only; no commands, paths, or secrets.
 * acquire must return a READY lease and roll back on failure. sample counts only these live leases.
 * All calls must be deadline-bound by the carrier adapter. NTFS shares immutable base files only;
 * writable files must be private. stop releases the entire capsule process tree and workspace.
 * appendKpi must durably acknowledge the capsule KPI write, or reject. */
export interface WindowsDensityPort {
  evidence: DensityRow['evidence'];
  inspect(): Promise<{ platform: string; devDrive: boolean; ntfs: boolean; secureDesktop: boolean }>;
  acquire(level: DensityLevel, storage: DensityStorage): Promise<string>;
  sample(handles: readonly string[]): Promise<{ live: number; freeBytes: number; totalBytes: number }>;
  stop(handle: string): Promise<void>;
  appendKpi(row: DensityRow): Promise<void>;
}
export type DensityResult = { status: 'blocked'; reason: string } | { status: 'measured'; rows: DensityRow[] };

/** One controller per carrier adapter. Concurrent triggers cannot compete for the same budget. */
export function createDensityBench(port?: WindowsDensityPort) {
  let busy = false;
  return async (requested: number): Promise<DensityResult> => {
    if (!port) return { status: 'blocked', reason: 'needs CAPSULE-WORKSPACE-WINDOWS' };
    if (busy) return { status: 'blocked', reason: 'bench-busy' };
    if (!Number.isSafeInteger(requested) || requested < 1) return { status: 'blocked', reason: 'invalid-limit' };
    busy = true;
    try {
      const policy = densityPolicy();
      const limit = Math.min(requested, policy.maxConcurrent);
      const facts = await port.inspect();
      if (facts.platform !== 'win32') return { status: 'blocked', reason: 'needs-windows-carrier' };
      if (facts.secureDesktop) return { status: 'blocked', reason: 'needs-human' };
      const storage: DensityStorage[] = [];
      if (facts.devDrive) storage.push('refs-block-clone');
      if (facts.ntfs) storage.push('ntfs-hardlink-farm');
      if (!storage.length) return { status: 'blocked', reason: 'needs-supported-volume' };
      const rows: DensityRow[] = [];
      let pressure = false;
      for (const method of storage) for (const level of ['L0', 'L1', 'L2'] as const) {
        const handles: string[] = [];
        const row: DensityRow = { schema: 'capsule.density/1', evidence: port.evidence, level, storage: method,
          peakConcurrent: 0, samples: 0, stop: pressure ? 'memory-pressure' : 'limit',
          note: facts.devDrive ? null : 'no-dev-drive' };
        const observe = async () => {
          const s = await port.sample([...handles]);
          if (!Number.isSafeInteger(s.live) || s.live < 0 || s.live > handles.length ||
              !Number.isFinite(s.freeBytes) || !Number.isFinite(s.totalBytes) ||
              s.totalBytes <= 0 || s.freeBytes < 0 || s.freeBytes > s.totalBytes) throw Error('Invalid sample');
          row.samples++;
          row.peakConcurrent = Math.max(row.peakConcurrent, s.live);
          if (s.freeBytes / s.totalBytes < policy.minFreeRatio) {
            pressure = true;
            row.stop = 'memory-pressure';
            return false;
          }
          if (s.live !== handles.length) { row.stop = 'worker-lost'; return false; }
          return true;
        };
        let failed = false;
        try {
          if (!pressure && await observe()) {
            for (let i = 0; i < limit; i++) {
              // Re-sample immediately before each admission, including after a previous READY receipt.
              if (!await observe()) break;
              const handle = await port.acquire(level, method);
              if (!handle || handles.includes(handle)) throw Error('Invalid lease');
              handles.push(handle);
              if (!await observe()) break;
            }
          }
        } catch { row.stop = 'adapter-failed'; failed = true; }
        finally {
          const released = await Promise.allSettled(handles.map(h => port.stop(h)));
          if (released.some(r => r.status === 'rejected')) { row.stop = 'adapter-failed'; failed = true; }
        }
        await port.appendKpi({ ...row });
        rows.push(row);
        if (failed) return { status: 'blocked', reason: 'adapter-failed' };
      }
      return { status: 'measured', rows };
    } finally { busy = false; }
  };
}
