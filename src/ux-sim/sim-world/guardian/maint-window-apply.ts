import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { verifyMaintWindow, type MaintWindowRotation } from '../../../kit/maint-window/cutover.js';
import { applyMaintWindowLive, legacyJobsFromLaunchctl } from '../../../kit/maint-window/live.js';
import { DEFAULT_MAINTENANCE_POLICY, POOL, runMaintenanceTick } from '../../../guardian-agent/maintenance.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GUARDIAN-MAINT-WINDOW-APPLY',
  title: 'Apply a two-hour Guardian rotation and retire legacy launchd jobs after readback',
  async run(ctx) {
    const now = new Date(2026, 11, 7, 12);
    const apply = applyMaintWindowLive(ctx.universeRoot, '2h', now);
    ctx.recorder.event('maintenance-apply', { ...apply });
    if (apply.status !== 'applied') return { ok: false, diff: 'Two-hour activation failed.' };

    const unwritable = join(ctx.universeRoot, 'file-instead-of-state-root');
    writeFileSync(unwritable, '');
    const failed = applyMaintWindowLive(unwritable, '2h', now);
    ctx.recorder.event('maintenance-apply-write-failure', { ...failed });
    if (failed.status !== 'apply-failed') return { ok: false, diff: 'Injected write failure was not receipted.' };

    const host = 'sim-maintenance';
    let state = POOL;
    const rotations: MaintWindowRotation[] = [];
    const jobs = new Set(['host-maint.fixture-a', 'com.elanous.host-maint.fixture-b', 'unrelated']);
    const launchd = {
      listLegacyJobs: () => legacyJobsFromLaunchctl(
        ['PID\tStatus\tLabel', ...Array.from(jobs, label => `-\t-9\t${label}`)].join('\n'),
      ),
      retireLegacyJob: (label: string) => { jobs.delete(label); },
    };
    const ports = {
      policy: () => ({ ...DEFAULT_MAINTENANCE_POLICY, apply: true }),
      hosts: () => [host, 'sim-pool-a', 'sim-pool-b'].map(name => ({
        host: name, state: name === host ? state : { ...POOL, lastDoneAt: now.toISOString() },
        inFlight: 0, onlyGateLease: false, healthy: true,
      })),
      save: (_host: string, next: typeof POOL) => { state = next; },
      run: (_host: string, _command: string) => ({ ok: true, out: 'Synthetic maintenance step completed.' }),
      digest: (line: string) => ctx.recorder.event('maintenance-action', { line }),
      complete: (rotation: MaintWindowRotation) => { rotations.push(rotation); },
    };
    runMaintenanceTick(ports, now);
    if (!state.windowStart || !state.windowEnd) return { ok: false, diff: 'No maintenance window was scheduled.' };
    const finish = new Date(state.windowEnd);
    runMaintenanceTick(ports, new Date(state.windowStart));
    runMaintenanceTick(ports, finish);
    if (rotations.length !== 1) return { ok: false, diff: `Expected one completed rotation, got ${rotations.length}.` };

    const unreadable = verifyMaintWindow(apply.activation, { ...launchd,
      readRotation: () => { throw new Error('Injected rotation receipt read failure.'); },
    });
    ctx.recorder.event('maintenance-rotation-unconfirmed', { ...unreadable });
    if (unreadable.status !== 'unverified' || jobs.size !== 3) {
      return { ok: false, diff: 'Unreadable rotation must withhold PASS and preserve existing jobs.' };
    }
    const verified = verifyMaintWindow(apply.activation, { ...launchd, readRotation: () => rotations[0]! });
    ctx.recorder.event('maintenance-cutover', { ...verified });
    if (verified.status !== 'verified' || launchd.listLegacyJobs().length !== 1 || !jobs.has('unrelated')) {
      return { ok: false, diff: 'Expected a two-hour rotation receipt, zero legacy jobs and the unrelated job intact.' };
    }
    return { ok: true };
  },
}];
