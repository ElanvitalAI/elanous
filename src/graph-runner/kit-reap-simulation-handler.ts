import { planReap, type Proc } from '../guardian-agent/reaper.js';
import type { InProcessHandler } from './in-process-registry.js';

/** Synthetic orphan classification only: no process inspection, signalling, or host access. */
export const kitReapSimulationHandler: InProcessHandler = ({ input }) => {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    return { ok: false, outcome: 'error', error: 'invalid reap simulation input' };
  const { syntheticProcesses } = input as Record<string, unknown>;
  if (!Array.isArray(syntheticProcesses) || syntheticProcesses.length > 1000 || !syntheticProcesses.every((p: unknown) => {
    if (!p || typeof p !== 'object' || Array.isArray(p)) return false;
    const v = p as Record<string, unknown>;
    return Number.isSafeInteger(v.pid) && (v.pid as number) > 1 &&
      Number.isSafeInteger(v.ppid) && (v.ppid as number) >= 0 &&
      Number.isSafeInteger(v.pgid) && (v.pgid as number) > 1 &&
      typeof v.ageMs === 'number' && Number.isFinite(v.ageMs) && v.ageMs >= 0 &&
      typeof v.cpu === 'number' && Number.isFinite(v.cpu) && v.cpu >= 0 &&
      typeof v.command === 'string' && v.command.length <= 4096;
  })) return { ok: false, outcome: 'error', error: 'invalid synthetic processes' };
  // Deliberately omit command and registration data from outputs and evidence.
  const candidates = planReap(syntheticProcesses as Proc[], [], 0).map(({ pid }) => ({ pid }));
  return { ok: true, outcome: 'done', result: { simulation: true, candidates }, evidence: { policy: 'reap-simulation', executed: false } };
};
