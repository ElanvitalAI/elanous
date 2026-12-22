// Real RUN-DOCTOR reap entry; synthetic observations, real harvest and cell lease stores.
// Process lifecycle edges (setsid/double-fork/sync-busy/reaper/windows/inherited-fd):
// n/a — this change judges work progress; process termination remains the existing close door.
import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { withPolicies } from '../../../loop-agent/policy-context.js';
import { reapHands } from '../../../kit/stall-elan/hand-reap.js';
import { triagePolicy } from '../../../kit/stall-elan/triage-policy.js';
import { acquireLease, activeLease, fileLeaseStore, releaseLease } from '../../../nexus/cell-writer-lease.js';

const policy = parse(readFileSync(join(import.meta.dir, '../../../../graphs/loop-agents/run-doctor/policies.yaml'), 'utf8'));
const expectations = JSON.parse(readFileSync(join(import.meta.dir, 'expect.json'), 'utf8'));
for (const signal of ['heartbeat', 'heartbeat-only', 'output', 'commit', 'approval', 'harvest-refused'] as const) {
  test(`IMMUNE-STUCK-HAND-REAP: ${signal}`, async () => {
    const root = mkdtempSync(join(tmpdir(), 'immune-reap-'));
    const hub = join(root, 'hub'), cwd = join(root, 'checkout');
    const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    const seat = 'HAND-SIM', cell = 'SIM', next = 'HAND-NEXT';
    const minute = 60_000, start = Date.parse('2026-12-01T00:00:00Z');
    const triage = triagePolicy();
    const delay = Math.ceil(Math.min(triage.stuck_hand_reap_minutes!, policy.stuck_hand_recovery_min) / triage.period_min!) * triage.period_min!;
    const leases = fileLeaseStore(join(root, 'leases'));
    const claim = { version: 'sim', cell, seat, nowMs: start, worktree: cwd, head: 'sim' };
    const owner = () => activeLease(leases.read(), claim.version, cell, start)?.seat;
    const actions: string[] = [];
    try {
      git('init', '-q', '--bare', hub); git('init', '-q', cwd);
      git('-C', cwd, 'config', 'user.name', 'Sim'); git('-C', cwd, 'config', 'user.email', 'sim@example.invalid');
      writeFileSync(join(cwd, 'work'), 'base'); git('-C', cwd, 'add', 'work'); git('-C', cwd, 'commit', '-qm', 'base');
      writeFileSync(join(cwd, 'work'), 'preserve this unfinished work');
      expect(acquireLease(leases, claim).ok).toBe(true);
      const tick = (elapsed: number, held = true) => withPolicies(policy, () => reapHands(root, [{
        seat, address: 'sim/work/hand', ledger: { heldCells: held ? [cell] : [] },
        progress: signal === 'heartbeat-only' ? undefined : start - (policy.stuck_hand_progress_min + 1) * minute,
        frozen: signal === 'heartbeat-only' && elapsed === 0,
        heartbeat: start + elapsed * minute,
        lastOutputAtMs: signal === 'output' && elapsed > 0 ? start + 1 : undefined,
        status: signal === 'approval' ? { state: 'WAITING_APPROVAL', since: start } : undefined,
      }], start + elapsed * minute, {
        hub, mail: [], paths: () => signal === 'harvest-refused' ? [] : [cwd],
        committed: () => signal === 'commit' && elapsed > 0,
        async nudge() { actions.push('nudge'); },
        release() {
          expect(git('-C', hub, 'show', 'OP/harvest/HAND-SIM/SIM:work')).toBe('preserve this unfinished work');
          expect(releaseLease(leases, claim)?.seat).toBe(seat); actions.push('release');
        },
        post(_, to) {
          if (to !== 'DSP') return true;
          expect(owner()).toBeUndefined();
          expect(acquireLease(leases, { ...claim, seat: next }).ok).toBe(true);
          actions.push('reassign'); return true;
        },
        async close() { expect(owner()).toBe(next); actions.push('close'); },
      }));
      await tick(0);
      const result = await tick(delay);
      const reaped = signal === 'heartbeat' || signal === 'heartbeat-only';
      expect(actions.filter(a => a === 'close')).toHaveLength(reaped ? 1 : 0);
      expect(owner()).toBe(reaped ? next : seat);
      if (reaped) {
        const pinned = expectations.entries['supervisors/GOAL-IMMUNE-STUCK-HAND-REAP-PROOF'];
        expect(actions).toEqual(pinned.actions);
        expect(result.kpi.stuck_hands_open).toBe(0);
        expect(result.kpi.stuck_hand_reap_minutes).toBeLessThanOrEqual(triage.stuck_hand_reap_minutes!);
        await tick(delay); // Same triage window cannot execute the reap twice.
        await tick(delay + triage.period_min!, false); // Reassigned cell no longer belongs to this hand.
        expect(actions).toEqual(pinned.actions);
      }
      if (signal === 'approval') expect(actions).toEqual([]);
      if (signal === 'harvest-refused') expect(result.kpi.stuck_hands_open).toBe(1);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
}
