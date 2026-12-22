// Prerequisite port for SUBAGENT-VERB-VERIFY-L2B-TEST. Allocation and crash recovery belong to
// CAPSULE-ISOLATION-LADDER / CAPSULE-WORKSPACE-GC; this boundary never creates a second allocator.
import policy from '../../../graphs/policies/verify-test-workspace.yaml';
import type { LiveElanHandle, LiveElanRequest, LiveElanEnd } from './live.js';

export interface VerifyTestLease { readonly id: string; readonly cwd: string; readonly isolation: 'L2b' }
export interface VerifyTestRow {
  readonly lease: string; readonly event: 'acquired' | 'attempt' | 'retry' | 'released' | 'failed';
  readonly attempt?: number;
}
export interface VerifyTestWorkspacePort {
  /** Fleet-pool owns placement. Persist GC ownership BEFORE returning a throwaway CoW tree + upper.
   * Failed acquisition must retain its GC record until partial allocations have been reclaimed. */
  acquire(input: { lease: string; base: string; signal: AbortSignal }): Promise<VerifyTestLease>;
  /** Settles only after the test process and its descendants exit, including on abort. */
  run(lease: VerifyTestLease, argv: readonly string[], signal: AbortSignal): Promise<{ exitCode: number; flaky?: boolean }>;
  /** Return remaining residue count; retain GC ownership on failure or nonzero residue. */
  release(lease: VerifyTestLease): Promise<{ remaining: number }>;
  record(row: VerifyTestRow): void;
}

/** Called at the organ's existing captain start entry. No adapter means refusal, never shared-tree tests. */
export function startVerifyTests(req: LiveElanRequest, port?: VerifyTestWorkspacePort): LiveElanHandle | { refused: string; permanent: true } {
  const unit = req.units[0];
  if (req.units.length !== 1 || unit?.verb !== 'verify' || !unit.testArgv?.length
      || unit.testArgv.some(a => typeof a !== 'string' || a.includes('\0')) || !unit.testArgv[0]?.trim()
      || !/^[a-f0-9]{40}$/u.test(unit.base ?? '')) return { refused: 'Test verification requires one verify unit, argv and a pinned base', permanent: true };
  if (!port) return { refused: 'blocked=needs CAPSULE-ISOLATION-LADDER + CAPSULE-WORKSPACE-GC', permanent: true };
  const controller = new AbortController();
  const attempts = Number.isSafeInteger(policy.attempts) ? Math.max(1, Math.min(2, policy.attempts)) : 1;
  const done = (async (): Promise<LiveElanEnd> => {
    let lease: VerifyTestLease | undefined;
    let ok = false;
    let reason = 'Tests failed';
    try {
      lease = await port.acquire({ lease: req.lease, base: unit.base!, signal: controller.signal });
      if (lease.isolation !== 'L2b' || !lease.cwd || lease.id !== req.lease) throw Error('Invalid L2b lease');
      port.record({ lease: lease.id, event: 'acquired' });
      for (let attempt = 1; attempt <= attempts; attempt++) {
        controller.signal.throwIfAborted();
        port.record({ lease: lease.id, event: 'attempt', attempt });
        const result = await port.run(lease, unit.testArgv!, controller.signal);
        controller.signal.throwIfAborted();
        if (result.exitCode === 0) { ok = true; reason = 'Tests passed'; break; }
        if (!result.flaky || attempt === attempts) break;
        port.record({ lease: lease.id, event: 'retry', attempt });
      }
    } catch (error) { reason = error instanceof Error ? error.message : String(error); }
    finally {
      if (lease) {
        try {
          const cleanup = await port.release(lease);
          if (cleanup.remaining !== 0) throw Error('Workspace residue retained for GC');
          port.record({ lease: lease.id, event: 'released' });
        } catch { ok = false; reason = 'Workspace cleanup failed; GC ownership retained'; }
      }
    }
    if (!ok) port.record({ lease: req.lease, event: 'failed' });
    return { verdict: ok ? 'done' : 'failed', reason, artifacts: [] };
  })();
  return { elan: req.lease, base: unit.base, done, stop: reason => controller.abort(Error(reason)) };
}
