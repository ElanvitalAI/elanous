// December 17 replay. Only the clock, state directory and throughput measurement are fixtures.
import { strict as assert } from 'node:assert';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerPhaseCommands } from '../../../cli/op-phase-cli.js';
import { registerPulseCommands } from '../../../loops/op-pulse-cli.js';
import { decideStanding } from '../../../kit/op-phase/index.js';
import { appendRow, liveActive, livePhasePolicy, liveSet, readRows, resolveRecovery, standingTargets } from '../../../kit/op-phase/live.js';
import { coordinatorKpi } from '../../../loop-agent/v3/tick-kpi.js';
import { deficitOf, liveDeps } from '../../../res-graphs/kpi-capacity.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PHASE-STANDING-TARGET-LEDGER',
  title: 'OP standing targets survive ACCEL expiry and GUARDIAN renewal',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'replay');
    const policy = livePhasePolicy();
    const start = new Date('2026-12-17T00:00:00Z');
    const end = Date.parse('2026-12-17T08:00:00Z');
    const req = { by: 'OP', phase: 'STANDING', land: 30, budgets: {}, why: 'December decision' };
    const standing = (patch: Partial<typeof req>) => decideStanding({ ...req, ...patch }, policy, standingTargets(), start);
    for (const invalid of [{ land: 0 }, { land: -1 }, { why: ' ' }, { by: 'GUARDIAN' }]) assert.throws(() => standing(invalid));
    assert.equal(liveActive(root, +start).active.targets.landsPerHour, 50);
    const row = standing({});
    appendRow(root, row);
    const stored = readRows(root)[0]!;
    assert.equal(stored.type, 'standing');
    assert.equal(stored.until, null);
    assert.equal(stored.expiresAt, null);
    appendRow(root, { ...row, id: 'foreign', by: 'GUARDIAN', targets: { landsPerHour: 91, greensPerHour: 12 } });
    const set = (phase: string, at: Date, land?: number) => {
      const r = liveSet(root, { ...req, phase, land, untilMs: end }, at);
      if (!r.ok) throw new Error(r.error);
      return r.row;
    };
    assert.equal(set('SURGE', start).targets.landsPerHour, 60);
    assert.equal(set('ACCEL', start).targets.landsPerHour, 30);
    const accel = set('ACCEL', start, 30);
    assert.equal(accel.until, '2026-12-17T08:00:00.000Z');
    appendRow(root, accel);
    const expired = liveActive(root, end);
    assert.equal(expired.active.phase, 'NORMAL');
    assert.equal(expired.active.targets.landsPerHour, 30);
    assert.ok(expired.rows.some(r => r.type === 'expired' && r.of === accel.id));
    ctx.recorder.event('phase.expiry', { ...expired.active });

    const previous = process.env.ELANOUS_STATE_DIR;
    const log = console.log;
    const cli = async (...args: string[]) => {
      const program = new Command();
      registerPhaseCommands(program);
      registerPulseCommands(program);
      let output = '';
      console.log = line => { output = String(line); };
      try { await program.parseAsync([...args, '--json'], { from: 'user' }); }
      finally { console.log = log; }
      return JSON.parse(output);
    };
    try {
      const other = join(ctx.universeRoot, 'other');
      process.env.ELANOUS_STATE_DIR = other;
      const decision = await cli('phase', 'set', 'STANDING', '--land', '26', '--why', 'separate ledger');
      assert.equal(decision.row.type, 'standing');
      assert.equal((await cli('pulse', 'fast', '--for', '1h')).phase.targets.landsPerHour, 26);
      process.env.ELANOUS_STATE_DIR = root;
      const resumed = await cli('pulse', 'fast', '--by', 'GUARDIAN', '--for', '2h', '--why', 'KPI-TARGET-CAPACITY');
      assert.equal(resumed.phase.targets.landsPerHour, 30);
      const show = await cli('phase', 'show');
      assert.equal(show.active.phase, 'ACCEL');
      assert.equal(show.targetGaps[0].want, 30);
      const train = coordinatorKpi('train-manager', 'TRAIN-MANAGER', root, new Date());
      const target = liveDeps({ input: { vars: { stateRoot: root, seatState: root } } }).targets();
      const deficit = deficitOf({ target, measured: { lands: 8, greens: 10, from: 'fixture' } });
      ctx.recorder.event('phase.resume', { show: show.active, train, target, deficit });
      assert.equal(train?.target, 30);
      assert.equal(target.lands, 30);
      assert.equal(deficit.lands, 22);
      // A different temporary decision must not replace the persistent one.
      const later = new Date(Date.now() + 60_000);
      const temporary = liveSet(root, { ...req, phase: 'ACCEL', land: 41 }, later);
      if (!temporary.ok) throw new Error(temporary.error);
      appendRow(root, temporary.row);
      const renewal = liveSet(root, { ...req, phase: 'ACCEL', by: 'GUARDIAN', land: undefined }, new Date(+later + 1000));
      if (!renewal.ok) throw new Error(renewal.error);
      assert.equal(renewal.row.targets.landsPerHour, 30);
      const recovery = liveSet(root, { ...req, phase: 'RECOVERY', land: undefined, by: 'RUN-DOCTOR' }, new Date(+later + 1000));
      if (!recovery.ok) throw new Error(recovery.error);
      assert.equal(recovery.row.targets.landsPerHour, 30);
      appendRow(root, { ...recovery.row, recovery: { cause: 'jam', count: 4, hands: [], owner: 'TC', kinds: [], incidentId: 'fixture' } });
      resolveRecovery(root, 'jam', 'RUN-DOCTOR', 'cleared', new Date(+later + 2000));
      const released = liveActive(root, +later + 3000).active;
      assert.equal(released.phase, 'NORMAL');
      assert.equal(released.targets.landsPerHour, 30);
      ctx.recorder.event('phase.release', { ...released });
      return { ok: true };
    } finally {
      if (previous === undefined) delete process.env.ELANOUS_STATE_DIR;
      else process.env.ELANOUS_STATE_DIR = previous;
    }
  },
}];
