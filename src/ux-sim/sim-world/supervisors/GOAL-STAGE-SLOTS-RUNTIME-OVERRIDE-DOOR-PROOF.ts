import { Command } from 'commander';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { registerStageSlotsCommand } from '../../../cli/stage-slots-command.js';
import { releaseSignalOf } from '../../../kit/stage-slots/index.js';
import { liveStageSlotsPolicy, measureStageSlots, recordStageSignal, stageSignalsPath, stageSlotsOverridePath } from '../../../kit/stage-slots/live.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-STAGE-SLOTS-RUNTIME-OVERRIDE-DOOR-PROOF',
  title: 'Runtime stage policy decision and expiry',
  async run(ctx) {
    const stateRoot = mkdtempSync(join(ctx.universeRoot, 'stage-override-'));
    try {
      const now = new Date('2026-12-18T00:00:00Z');
      const base = liveStageSlotsPolicy(undefined, { stateRoot }).stages.release!;
      const floor = base.start + 1;
      const signal = releaseSignalOf({ waiting: 0, cap: base.start, done: 0 }, now);
      if (!recordStageSignal(signal, { path: stageSignalsPath(stateRoot) })) throw new Error('Missing release signal');
      const run = async (seat: string, why: string, until: string, ...args: string[]) => {
        const pipeline = new Command('pipeline');
        registerStageSlotsCommand(pipeline, { env: { NODE_ENV: 'test', ELANOUS_SEAT: seat }, now: () => now, report: () => {} });
        await pipeline.parseAsync(['stage-slots', '--state-root', stateRoot, 'override', 'release', '--why', why, '--until', until, ...args], { from: 'user' });
      };
      const measure = (at: number) => {
        const { policy, snapshot } = measureStageSlots({ stateRoot, now: at, review: null, landActiveTick: null });
        const release = snapshot.stages.release;
        return { cap: 'cap' in release ? release.cap : null, policy: policy.stages.release! };
      };
      const before = measure(now.getTime());
      await run('OP', 'temporary reserve', '2h', '--floor', String(base.ceiling));
      const reserve = measure(now.getTime());
      await run('GUARDIAN', 'refill', '1m', '--floor', String(floor), '--step-down', 'proportional', '--gh-min-share-left', '0');
      let rejected = 0;
      for (const [seat, why, until] of [['OP', ' ', '1m'], ['OTHER', 'refill', '1m'], ['OP', 'late', '0m']] as const) {
        try { await run(seat, why, until, '--floor', String(base.ceiling)); } catch { rejected++; }
      }
      const ledger = readFileSync(stageSlotsOverridePath(stateRoot), 'utf8').trim().split('\n').map(line => JSON.parse(line));
      const active = measure(now.getTime());
      const expired = measure(now.getTime() + 60_000);
      const ok = before.cap === base.start && reserve.cap === base.ceiling && active.cap === floor
        && active.policy.stepDown === null && active.policy.ghMinShareLeft === 0
        && expired.cap === before.cap && expired.policy.stepDown === base.stepDown && expired.policy.ghMinShareLeft === base.ghMinShareLeft
        && rejected === 3 && ledger.length === 2 && ledger[0].actor === 'OP' && ledger[1].actor === 'GUARDIAN' && ledger[1].reason === 'refill';
      ctx.recorder.event('stage-slots.runtime-override', { ok, rejected, caps: [before.cap, reserve.cap, active.cap, expired.cap] });
      return ok ? { ok: true } : simWorldFailure('Unexpected allocation, audit or expiry', 'runtime override');
    } finally { rmSync(stateRoot, { recursive: true, force: true }); }
  },
}];
