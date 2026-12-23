import assert from 'node:assert/strict';
import { openOfficeRun } from '../../../office/stop-all.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'OFFICE-STOP-ALL-LATCH-REPAIR',
  title: 'Closing an active office run stops all targets and retries an unreachable PC',
  async run(ctx) {
    let offline = true;
    const reconnect = new Map<string, () => void>();
    const inputs = new Set<string>();
    const jobs = new Set<string>();
    const calls: string[] = [];
    const targets = Array.from({ length: 4 }, (_, i) => {
      const handle = `${ctx.seed}-${i}`;
      return {
        handle,
        async stopInputs() {
          calls.push(`input:${handle}`);
          if (offline && i === 0) return false;
          inputs.delete(handle);
          return true;
        },
        async cancelJobs() {
          calls.push(`job:${handle}`);
          if (offline && i === 0) return false;
          jobs.delete(handle);
          return true;
        },
        onReconnect(callback: () => void) {
          reconnect.set(handle, callback);
          return () => { reconnect.delete(handle); };
        },
      };
    });
    const owner = `owner-${ctx.seed}`;
    const run = openOfficeRun(owner, targets);
    const queued = targets.map(target => run.bind(target.handle));
    const signals: AbortSignal[] = [];
    queued.forEach((dispatch, i) => assert.equal(dispatch(signal => {
      signals.push(signal);
      inputs.add(targets[i]!.handle);
      jobs.add(targets[i]!.handle);
    }), true));
    assert.equal(inputs.size, 4);
    assert.equal(jobs.size, 4);
    run.close();
    assert(signals.every(signal => signal.aborted));
    assert.deepEqual(calls, targets.flatMap(target => [`input:${target.handle}`, `job:${target.handle}`]));
    for (const dispatch of queued) assert.equal(dispatch(() => assert.fail('queued dispatch')), false);
    for (const target of targets) assert.equal(run.bind(target.handle)(() => assert.fail('new dispatch')), false);
    assert.equal(run.unlatch(`${owner}-other`), false);
    assert.equal(run.unlatch(owner), false);
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(run.rows().map(row => row.status), ['stop-pending', 'stopped', 'stopped', 'stopped']);
    assert.deepEqual([...inputs], [targets[0]!.handle]);
    assert.deepEqual([...jobs], [targets[0]!.handle]);
    assert(reconnect.has(targets[0]!.handle));
    offline = false;
    reconnect.get(targets[0]!.handle)!();
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(calls.slice(-2), [`input:${targets[0]!.handle}`, `job:${targets[0]!.handle}`]);
    assert.equal(inputs.size, 0);
    assert.equal(jobs.size, 0);
    assert.deepEqual(run.rows().map(row => row.status), Array(4).fill('stopped'));
    assert.equal(reconnect.size, 0);
    ctx.recorder.event('office.close', { statuses: run.rows().map(row => row.status), inputs: inputs.size, jobs: jobs.size });
    return { ok: true };
  },
}];
