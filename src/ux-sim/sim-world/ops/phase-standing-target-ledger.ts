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
    const failures: string[] = [];
    const eq = (observed: unknown, expected: unknown, row: string, part: string) => {
      try { assert.equal(observed, expected); }
      catch { failures.push(`${row} ${part}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`); }
    };
    const root = join(ctx.universeRoot, 'replay');
    const policy = livePhasePolicy();
    const start = new Date('2026-12-17T00:00:00Z');
    const end = Date.parse('2026-12-17T08:00:00Z');
    const req = { by: 'OP', phase: 'STANDING', land: 30, budgets: {}, why: 'December decision' };
    const standing = (patch: Partial<typeof req>) => decideStanding({ ...req, ...patch }, policy, standingTargets(), start);
    for (const invalid of [{ land: 0 }, { land: -1 }, { why: ' ' }, { by: 'GUARDIAN' }]) {
      const part = 'land' in invalid ? 'reject value <= 0' : 'why' in invalid ? 'reject missing reason' : 'reject non-decider';
      try { assert.throws(() => standing(invalid)); }
      catch { failures.push(`E1 ${part}: expected rejection, observed accepted ${JSON.stringify(invalid)}`); }
    }
    eq(liveActive(root, +start).active.targets.landsPerHour, 50, 'E1', 'no standing row uses YAML default');
    const row = standing({});
    appendRow(root, row);
    const stored = readRows(root)[0]! as ReturnType<typeof standing>;
    eq(stored.type, 'standing', 'C1', 'decider OP standing target');
    eq(stored.until, null, 'C1', 'decider OP standing target');
    eq(stored.expiresAt, null, 'C1', 'decider OP standing target');
    appendRow(root, { ...row, id: 'foreign', by: 'GUARDIAN', targets: { landsPerHour: 91, greensPerHour: 12 } });
    const set = (phase: string, at: Date, land?: number) => {
      const r = liveSet(root, { ...req, phase, land, untilMs: end }, at);
      if (!r.ok) throw new Error(r.error);
      return r.row;
    };
    eq(set('SURGE', start).targets.landsPerHour, 60, 'E1', 'phase with own number uses own value');
    const implicitAccel = set('ACCEL', start).targets.landsPerHour;
    eq(implicitAccel, 30, 'C1', 'phases without own number use standing value');
    eq(implicitAccel, 30, 'E1', 'standing row at non-decider address ignored');
    const accel = set('ACCEL', start, 30);
    eq(accel.until, '2026-12-17T08:00:00.000Z', 'C1', 'ACCEL expiration');
    appendRow(root, accel);
    const expired = liveActive(root, end);
    eq(expired.active.phase, 'NORMAL', 'C1', 'expired ACCEL returns to NORMAL');
    eq(expired.active.targets.landsPerHour, 30, 'C1', 'phases without own number use standing value');
    eq(expired.rows.some(r => r.type === 'expired' && r.of === accel.id), true, 'C1', 'expired ACCEL ledger row');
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
      eq(decision.row.type, 'standing', 'C1', 'decider OP standing target');
      const otherTarget = (await cli('pulse', 'fast', '--for', '1h')).phase.targets.landsPerHour;
      eq(otherTarget, 26, 'C1', 'eln pulse fast auto renewal uses standing value');
      eq(otherTarget, 26, 'U1', 'live reproduction across stateRoots');
      process.env.ELANOUS_STATE_DIR = root;
      const resumed = await cli('pulse', 'fast', '--by', 'GUARDIAN', '--for', '2h', '--why', 'KPI-TARGET-CAPACITY');
      eq(resumed.phase.targets.landsPerHour, 30, 'C1', 'GUARDIAN KPI-TARGET-CAPACITY auto renewal uses standing value');
      eq(resumed.phase.targets.landsPerHour, 30, 'U1', 'live reproduction across stateRoots');
      const show = await cli('phase', 'show');
      eq(show.active.phase, 'ACCEL', 'C1', 'incident reproduction phase');
      eq(show.targetGaps[0].want, 30, 'C1', 'incident reproduction reads 30 in eln phase show');
      const train = coordinatorKpi('train-manager', 'TRAIN-MANAGER', root, new Date());
      const target = liveDeps({ input: { vars: { stateRoot: root, seatState: root } } }).targets();
      const deficit = deficitOf({ target, measured: { lands: 8, greens: 10, from: 'fixture' } });
      ctx.recorder.event('phase.resume', { show: show.active, train, target, deficit });
      eq(train?.target, 30, 'C1', 'incident reproduction reads 30 in train-manager target');
      eq(target.lands, 30, 'C1', 'incident reproduction reads 30 in guardian deficit calculation');
      eq(deficit.lands, 22, 'C1', 'incident reproduction reads 30 in guardian deficit calculation');
      // A different temporary decision must not replace the persistent one.
      const later = new Date(Date.now() + 60_000);
      const temporary = liveSet(root, { ...req, phase: 'ACCEL', land: 41 }, later);
      if (!temporary.ok) throw new Error(temporary.error);
      appendRow(root, temporary.row);
      const renewal = liveSet(root, { ...req, phase: 'ACCEL', by: 'GUARDIAN', land: undefined }, new Date(+later + 1000));
      if (!renewal.ok) throw new Error(renewal.error);
      eq(renewal.row.targets.landsPerHour, 30, 'C1', 'GUARDIAN KPI-TARGET-CAPACITY auto renewal uses standing value');
      const recovery = liveSet(root, { ...req, phase: 'RECOVERY', land: undefined, by: 'RUN-DOCTOR' }, new Date(+later + 1000));
      if (!recovery.ok) throw new Error(recovery.error);
      eq(recovery.row.targets.landsPerHour, 30, 'C1', 'phases without own number use standing value');
      appendRow(root, { ...recovery.row, recovery: { cause: 'jam', count: 4, hands: [], owner: 'TC', kinds: [], incidentId: 'fixture' } });
      resolveRecovery(root, 'jam', 'RUN-DOCTOR', 'cleared', new Date(+later + 2000));
      const released = liveActive(root, +later + 3000).active;
      eq(released.phase, 'NORMAL', 'C1', 'recovery release phase');
      eq(released.targets.landsPerHour, 30, 'C1', 'phases without own number use standing value');
      ctx.recorder.event('phase.release', { ...released });
      return failures.length ? { ok: false, diff: failures.join('\n') } : { ok: true };
    } finally {
      if (previous === undefined) delete process.env.ELANOUS_STATE_DIR;
      else process.env.ELANOUS_STATE_DIR = previous;
    }
  },
}];
