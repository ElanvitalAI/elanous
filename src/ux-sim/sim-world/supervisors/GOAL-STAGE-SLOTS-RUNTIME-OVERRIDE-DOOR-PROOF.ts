import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { liveStageSlotsOverrides, liveStageSlotsPolicy, recordStageSlotsOverride } from '../../../kit/stage-slots/live.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-STAGE-SLOTS-RUNTIME-OVERRIDE-DOOR-PROOF',
  title: 'Runtime stage policy decision and expiry',
  async run(ctx) {
    const root = mkdtempSync(join(process.env.TMPDIR ?? '/tmp', 'stage-override-'));
    try {
      const policy = liveStageSlotsPolicy();
      const at = new Date('2026-12-18T00:00:00Z');
      const expires = new Date(at.getTime() + 60_000);
      const row = { actor: 'GUARDIAN' as const, stage: 'test' as const, reason: 'refill', at: at.toISOString(), expiresAt: expires.toISOString(), floor: policy.stages.test!.floor + 1, stepDown: 1, ghMinShareLeft: 0 };
      recordStageSlotsOverride(row, { stateRoot: root, now: at });
      const active = liveStageSlotsOverrides(policy, root, at).stages.test!;
      const expired = liveStageSlotsOverrides(policy, root, expires).stages.test!;
      let rejected = false;
      try { recordStageSlotsOverride({ ...row, reason: '' }, { stateRoot: root, now: at }); } catch { rejected = true; }
      const ok = active.floor === row.floor && active.stepDown === row.stepDown && active.ghMinShareLeft === row.ghMinShareLeft && expired.floor === policy.stages.test!.floor && rejected;
      ctx.recorder.event('stage-slots.runtime-override', { ok, rejected });
      return ok ? { ok: true } : simWorldFailure('override did not apply, expire or reject', 'runtime override');
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
