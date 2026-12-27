import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runLockedTick } from '../tick-lock/locked-tick.js';
import { withOpsValues } from '../ops-values/live.js';
import { guardianDef } from '../../guardian-agent/def.js';
import { fileAgentMemory } from '../../loop-agent/memory.js';

export const pulseHome = (root: string): string => join(root, 'loop-agents', 'guardian');
export const pulseStepPath = (root: string): string => join(pulseHome(root), 'pulse-step.json');

export function pulseRunMaxSec(root: string): number {
  const doc = withOpsValues('guardian-pulse.yaml', { pulse_run_max_sec: guardianDef().policies.pulse_run_max_sec }, { stateRoot: root, readonly: true }) as { pulse_run_max_sec: number };
  if (!Number.isFinite(doc.pulse_run_max_sec) || doc.pulse_run_max_sec <= 0) throw new Error('invalid guardian pulse run limit');
  return doc.pulse_run_max_sec;
}

export function pendingPulseTimeouts(root: string) {
  let cursor = '';
  try { cursor = (JSON.parse(readFileSync(join(pulseHome(root), 'last-tick.json'), 'utf8')) as { pulseTimeoutCursor?: string }).pulseTimeoutCursor ?? ''; } catch { /* no previous report */ }
  const rows = fileAgentMemory(root, 'guardian', 'OP').cases(Number.MAX_SAFE_INTEGER).filter(c => c.subject === 'pulse-timeout' && c.at > cursor);
  return { rows, cursor: rows.at(-1)?.at ?? cursor };
}

export function readPulseStep(root: string, pid?: number): string {
  try { const row = JSON.parse(readFileSync(pulseStepPath(root), 'utf8')) as { pid: number; step: string }; return pid === undefined || row.pid === pid ? row.step || '?' : '?'; } catch { return '?'; }
}

export function markPulseStep(root: string, name: string): void {
  if (readPulseStep(root, process.pid) !== '?') writePulseStep(root, name);
}

function writePulseStep(root: string, name: string): void {
  const path = pulseStepPath(root), temporary = `${path}.${process.pid}.tmp`;
  writeFileSync(temporary, JSON.stringify({ pid: process.pid, step: name }));
  renameSync(temporary, path);
}

export async function runGuardianPulseTurn(root: string, body: (step: (name: string) => void) => Promise<{ at: string }>) {
  try {
    const result = await runLockedTick(pulseHome(root), async () => {
      const step = (name: string) => writePulseStep(root, name);
      step('starting');
      if (!process.send || !process.connected) throw new Error('guardian pulse watchdog is unavailable');
      await new Promise<void>((resolve, reject) => {
        const disconnected = () => { process.off('message', received); reject(new Error('guardian pulse watchdog disconnected')); };
        const received = (message: unknown) => {
          if (!message || typeof message !== 'object' || (message as { kind?: string }).kind !== 'guardian-pulse-armed') return;
          process.off('disconnect', disconnected); process.off('message', received); resolve();
        };
        process.on('message', received);
        process.once('disconnect', disconnected);
        process.send!({ kind: 'guardian-pulse', root });
      });
      return body(step);
    });
    if (!('skipped' in result) && process.connected) process.send?.({ kind: 'guardian-pulse-finished', root });
    return 'skipped' in result ? { ...result, step: result.holder ? readPulseStep(root, result.holder.pid) : '?' } : result;
  } finally {
    if (process.connected) process.disconnect?.();
  }
}
