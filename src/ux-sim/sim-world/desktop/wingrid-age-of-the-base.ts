// Synthetic office snapshot provenance and clone-guest build observation.
import assert from 'node:assert/strict';
import { Command } from 'commander';
import { join } from 'node:path';
import { registerWinOfficeCommands } from '../../../cli/win-office-cli.js';
import { officeFixture } from '../supervisors/win-virtual-office-clones.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WINGRID-AGE-OF-THE-BASE', title: 'Office clone snapshot provenance',
  async run(ctx) {
    const f = officeFixture(join(ctx.universeRoot, 'office'), 'happy');
    const officeRun = f.d.run;
    f.d.run = (args, ms) => args[0] === 'exec' && args.at(-1)?.includes('CurrentBuild')
      ? { status: 0, stdout: '26100', timedOut: true } : officeRun(args, ms);
    const invoke = async (action: string) => {
      const p = new Command().exitOverride();
      registerWinOfficeCommands(p, async () => f.d);
      let output = '';
      const log = console.log;
      try {
        console.log = (...args: unknown[]) => { output += args.join(' '); };
        await p.parseAsync(['win', 'office', action, '--carrier', 'sim-carrier', ...(action === 'up' ? ['--n', '3'] : [])], { from: 'user' });
      } finally { console.log = log; }
      return JSON.parse(output);
    };
    const before = await invoke('status');
    await invoke('up');
    f.d.baseSnapshot = 'later-tag';
    const status = await invoke('status');
    assert.equal(status.baseProvenance.windowsBuild, 'unknown', 'a timed-out guest build is unknown and does not stop the office');
    f.d.policy.max_members = 10;
    const priorRun = f.d.run;
    f.d.run = (args, ms) => args[0] === 'snapshot-list'
      ? { status: 0, stdout: JSON.stringify({ 'new-snapshot-id': { name: 'later-tag' } }) } : priorRun(args, ms);
    const cloneCount = f.calls.filter(a => a[0] === 'clone').length;
    await assert.rejects(() => invoke('add'), /Office snapshot differs from existing members/);
    assert.equal(f.calls.filter(a => a[0] === 'clone').length, cloneCount, 'different snapshot does not create a clone');
    assert.deepEqual((await invoke('status')).baseProvenance, status.baseProvenance, 'existing provenance survives rejected add');
    const broken = officeFixture(join(ctx.universeRoot, 'broken-build'), 'happy');
    const brokenRun = broken.d.run;
    broken.d.run = (args, ms) => {
      if (args[0] === 'exec' && args.at(-1)?.includes('CurrentBuild')) throw Error('unreadable build');
      return brokenRun(args, ms);
    };
    const brokenProgram = new Command().exitOverride();
    registerWinOfficeCommands(brokenProgram, async () => broken.d);
    let brokenOutput = ''; const originalLog = console.log;
    try {
      console.log = (...args: unknown[]) => { brokenOutput += args.join(' '); };
      await brokenProgram.parseAsync(['win', 'office', 'up', '--carrier', 'sim-carrier', '--n', '3'], { from: 'user' });
    } finally { console.log = originalLog; }
    const brokenResult = JSON.parse(brokenOutput);
    assert.deepEqual([brokenResult.baseProvenance.windowsBuild, brokenResult.members.filter((m: {phase: string}) => m.phase === 'prepared').length, broken.calls.filter(a => a[0] === 'clone').length], ['unknown', 3, 3], `expected unknown build, 3 prepared members, 3 clones; observed ${brokenOutput} and ${broken.calls.filter(a => a[0] === 'clone').length} clones`);
    const missing = officeFixture(join(ctx.universeRoot, 'missing'), 'happy');
    const originalRun = missing.d.run;
    missing.d.run = (args, timeout) => args[0] === 'snapshot-list'
      ? { status: 0, stdout: '{}' } : originalRun(args, timeout);
    const missingProgram = new Command().exitOverride();
    registerWinOfficeCommands(missingProgram, async () => missing.d);
    let missingResult = 'no error';
    try { await missingProgram.parseAsync(['win', 'office', 'up', '--carrier', 'sim-carrier', '--n', '3'], { from: 'user' }); }
    catch (error) { missingResult = error instanceof Error ? error.message : String(error); }
    assert.equal(missingResult, 'prl-base-snapshot-missing', `expected prl-base-snapshot-missing; observed ${missingResult}`);
    assert.equal(missing.calls.filter(a => a[0] === 'clone').length, 0, 'missing snapshot must not create clones');
    const ageRuns = [];
    for (const [key, date] of [['yesterday', '2026-12-21T00:00:00Z'], ['four-months', '2026-08-22T00:00:00Z'], ['unknown', '']] as const) {
      const x = officeFixture(join(ctx.universeRoot, key), 'happy');
      x.d.now = () => Date.parse('2026-12-22T00:00:00Z');
      const run = x.d.run;
      let currentDate: string = date;
      let liveBaseBuild = '26100';
      let snapshot = { id: '', build: '' };
      const events: string[] = [];
      const cloneBuilds = new Map<string, string>();
      const buildQueries: string[] = [];
      x.d.run = (args, ms) => {
        if (args[0] === 'snapshot-list') return { status: 0, stdout: JSON.stringify({ [snapshot.id]: { name: 'sim-base-snapshot', date: currentDate } }) };
        if (args[0] === 'exec' && args.at(-1)?.includes('CurrentBuild')) {
          if (args[1] === 'sim-base') {
            events.push(`base-read:${liveBaseBuild}`);
            return { status: 0, stdout: liveBaseBuild };
          }
          buildQueries.push(args[1]!);
          const build = cloneBuilds.get(args[1]!) ?? '';
          events.push(`clone-read:${build}`);
          return { status: 0, stdout: build };
        }
        const result = run(args, ms);
        if (args[0] === 'clone') {
          const id = args[args.indexOf('--id') + 1]!;
          if (!events.some(e => e.startsWith('clone:'))) events.push(`clone:${id}`);
          cloneBuilds.set(x.ids.get(args[3]!)!, id === snapshot.id ? snapshot.build : 'unknown');
        }
        return result;
      };
      const readBase = () => x.d.run(['exec', 'sim-base', 'CurrentBuild'], 1000).stdout;
      const baseBefore = readBase();
      snapshot = { id: 'sim-snapshot-id', build: liveBaseBuild };
      events.push(`snapshot:${snapshot.build}`);
      liveBaseBuild = '28000';
      events.push(`base-change:${liveBaseBuild}`);
      const baseAfter = readBase();
      const call = async (action: string) => {
        const p = new Command().exitOverride(); registerWinOfficeCommands(p, async () => x.d);
        let output = ''; const log = console.log;
        try { console.log = (...args: unknown[]) => { output += args.join(' '); }; await p.parseAsync(['win', 'office', action, '--carrier', 'sim-carrier', ...(action === 'up' ? ['--n', '3'] : [])], { from: 'user' }); }
        finally { console.log = log; }
        return JSON.parse(output);
      };
      await call('up');
      currentDate = '2026-12-22T00:00:00Z'; // A later snapshot-list answer must not replace the recorded date.
      const afterClone = await call('status');
      ageRuns.push(afterClone);
      assert.deepEqual([baseBefore, baseAfter, events, afterClone.baseProvenance.windowsBuild], ['26100', '28000', ['base-read:26100', 'snapshot:26100', 'base-change:28000', 'base-read:28000', 'clone:sim-snapshot-id', 'clone-read:26100', 'base-read:28000'], '26100'], `expected base 26100, snapshot, changed base 28000, then clone build 26100; observed ${JSON.stringify([baseBefore, baseAfter, events, afterClone.baseProvenance.windowsBuild])}`);
      assert.equal(buildQueries.length, 1, 'read the clone build once');
      assert.equal(cloneBuilds.has(buildQueries[0]!), true, 'read from a cloned guest, not the changed live base');
    }
    assert.deepEqual(ageRuns[0].baseProvenance, { name: 'sim-base-snapshot', id: 'sim-snapshot-id', date: '2026-12-21T00:00:00.000Z', windowsBuild: '26100' }, `expected selected snapshot sim-snapshot-id dated 2026-12-21T00:00:00.000Z and clone build 26100; observed ${JSON.stringify(ageRuns[0].baseProvenance)}`);
    assert.equal(ageRuns[0].baseProvenance.windowsBuild, '26100', `expected snapshot build 26100, not changed live base 28000; observed ${ageRuns[0].baseProvenance.windowsBuild}`);
    assert.equal(ageRuns[0].baseProvenance.date, '2026-12-21T00:00:00.000Z', `yesterday snapshot date expected 2026-12-21T00:00:00.000Z; observed ${ageRuns[0].baseProvenance.date}`);
    assert.equal(ageRuns[0].baseAge.status, 'within-policy', 'one day exactly is within policy');
    assert.equal(ageRuns[1].baseProvenance.date, '2026-08-22T00:00:00.000Z', 'old snapshot date survives later base change');
    assert.equal(ageRuns[1].baseAge.status, 'old', 'four-month-old snapshot must be flagged');
    assert.equal(ageRuns[1].baseAge.nextStep, 'Prepare a replacement with eln land carrier prepare; retain the old snapshot.', 'old base requires a non-mutating next step');
    assert.equal(ageRuns[2].baseProvenance.date, 'unknown', 'missing snapshot date is unknown');
    assert.equal(ageRuns[2].baseAge.status, 'unknown', 'unknown date is not within policy');
    assert.deepEqual([ageRuns[2].baseProvenance.date, ageRuns[2].baseAge.status], ['unknown', 'unknown'], `expected unknown date and age; observed ${JSON.stringify([ageRuns[2].baseProvenance.date, ageRuns[2].baseAge.status])}`);
    assert.deepEqual(ageRuns.slice(0, 2).map(r => [r.baseProvenance.date, r.baseAge.status]), [['2026-12-21T00:00:00.000Z', 'within-policy'], ['2026-08-22T00:00:00.000Z', 'old']], `expected yesterday within-policy and four-month-old old; observed ${JSON.stringify(ageRuns.slice(0, 2).map(r => [r.baseProvenance.date, r.baseAge.status]))}`);
    const expected = { name: 'sim-base-snapshot', id: 'sim-snapshot-id', date: 'unknown', windowsBuild: 'unknown' };
    const oldExpected = { name: 'unknown', id: 'unknown', date: 'unknown', windowsBuild: 'unknown' };
    const checks = [
      { label: 'unmeasured old journal', expected: oldExpected, observed: before.baseProvenance },
      { label: 'actual clone snapshot survives tag change', expected, observed: status.baseProvenance },
      { label: 'clone uses recorded ID', expected: ['sim-snapshot-id', 'sim-snapshot-id', 'sim-snapshot-id'], observed: f.calls.filter(a => a[0] === 'clone').map(a => a[a.indexOf('--id') + 1]) },
      { label: 'missing snapshot reported', expected: 'prl-base-snapshot-missing', observed: missingResult },
      { label: 'missing snapshot creates no clones', expected: 0, observed: missing.calls.filter(a => a[0] === 'clone').length },
    ];
    ctx.recorder.event('base-provenance-checks', { checks });
    const failed = checks.find(c => JSON.stringify(c.expected) !== JSON.stringify(c.observed));
    return failed ? { ok: false, reason: failed.label, diff: `expected ${JSON.stringify(failed.expected)}; observed ${JSON.stringify(failed.observed)}` } : { ok: true };
  },
}];
