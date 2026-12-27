// DEAD-HOLDER-LETS-GO (12-25 15:58 to 16:30): one `eln fail` was killed while it wrote the fleet's ledger. Its lock stayed, and for 31 minutes 48 looks of
// the refill and 53 of the shipper found it busy: nothing was placed. A real process is killed here in the middle of the same write.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { conductorLockPath, graphRunEnded, takeConductorLock } from '../../../kit/fleet-conductor/conductor-lock.js';
import { withConductorLock } from '../../../kit/fleet-conductor/external-goal.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DEAD-HOLDER-LETS-GO',
  title: 'A command that dies while it writes the fleet ledger lets the next one in at once; one that still works is waited for',
  async run(ctx) {
    const dir = join(ctx.universeRoot, 'fleet'), inside = join(dir, 'inside'), child = join(dir, 'writer.ts');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { KEPT: { id: 'KEPT', status: 'placed' } } }));
    writeFileSync(child, `import { writeFileSync } from 'node:fs';
      import { withConductorLock } from ${JSON.stringify(join(import.meta.dir, '../../../kit/fleet-conductor/external-goal.ts'))};
      withConductorLock(${JSON.stringify(dir)}, 'failure-' + process.pid, new Date(), 30, l => { l.goals.HALF = { id: 'HALF', status: 'verified' }; writeFileSync(${JSON.stringify(inside)}, ''); Bun.sleepSync(60_000); });`);
    const writer = spawn(process.execPath, [child], { stdio: 'ignore' }), left = new Promise(done => writer.once('exit', done));
    for (let i = 0; i < 400 && !existsSync(inside); i++) await Bun.sleep(50);
    if (!existsSync(inside)) return simWorldFailure('the writer never got the ledger');
    const next = (): boolean => withConductorLock(dir, 'next', new Date(), 30, l => { l.goals.NEXT = { id: 'NEXT', status: 'verified' } as never; }).ok;
    const whileAlive = next();
    writer.kill('SIGKILL'); await left;
    const kept = existsSync(conductorLockPath(dir)), afterDeath = next(), goals = Object.keys((JSON.parse(readFileSync(join(dir, 'ledger.json'), 'utf8')) as { goals: object }).goals);
    // A graph run holds the lock over several processes and names none: the end of one of them says nothing.
    takeConductorLock({ dir, runId: 'graph-run', now: new Date(), staleMin: 30 });
    const graphRun = next();
    // Its run record says when it is over, whichever graph it was: a cut step of spot-checkpoint kept the lock on 12-26.
    const record = join(ctx.universeRoot, 'graph-runs', 'spot-checkpoint', 'graph-run.json');
    const taken = (): boolean => takeConductorLock({ dir, runId: 'conductor', now: new Date(), staleMin: 30, ended: run => graphRunEnded(ctx.universeRoot, run) }).ok;
    mkdirSync(join(ctx.universeRoot, 'graph-runs', 'fleet-conductor'), { recursive: true }); mkdirSync(join(record, '..'), { recursive: true });
    const unrecorded = taken();
    writeFileSync(record, JSON.stringify({ status: 'running' })); const running = taken();
    writeFileSync(record, JSON.stringify({ status: 'failed' })); const failed = taken();
    ctx.recorder.event('holder', { whileAlive, kept, afterDeath, goals, graphRun, unrecorded, running, failed });
    if (whileAlive) return simWorldFailure('a working holder was pushed aside');
    if (!kept || !afterDeath) return simWorldFailure(`a dead holder kept the ledger: lock there ${kept}, next writer in ${afterDeath}`);
    if (goals.join() !== 'KEPT,NEXT') return simWorldFailure(`the ledger holds ${goals.join()}`);
    if (graphRun) return simWorldFailure('a graph run was pushed aside');
    if (unrecorded || running) return simWorldFailure(`a graph run that may still work was pushed aside: no record ${unrecorded}, running ${running}`);
    if (!failed) return simWorldFailure('a failed run of another graph kept the ledger');
    return { ok: true };
  },
}];
