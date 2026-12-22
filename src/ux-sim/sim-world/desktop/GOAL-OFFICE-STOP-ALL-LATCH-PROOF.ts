import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { lineHelper } from '../../../../apps/desktop/src/computer-use-engine.js';
import { screenLedgerTrayItems } from '../../../../apps/desktop/src/computer-use-ledger.js';
import { openOfficeRun } from '../../../office/stop-all.js';
import type { SimWorldScenario } from '../types.js';

const scenarios = [
  ['GOAL-OFFICE-STOP-ALL-LATCH-PROOF', 'One Windows hotkey stops four active hands and jobs'],
  ['OFFICE-STOP-ALL-LATCH-RECONNECT', 'One unreachable target remains pending until reconnect'],
  ['OFFICE-STOP-ALL-LATCH-OWNER', 'Tray stop survives a non-owner resume attempt'],
] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = scenarios.map(([id, title]) => ({
  id, title,
  async run(ctx) {
    const owner = String(ctx.seed);
    let offline = id.endsWith('RECONNECT');
    const reconnect = new Map<number, () => void>();
    const hands = new Set<number>();
    const jobs = new Set<number>();
    const targets = Array.from({ length: 4 }, (_, i) => ({
      handle: String(i),
      async stopInputs() {
        if (offline && !i) throw new Error('unreachable');
        hands.delete(i);
        return true;
      },
      async cancelJobs() {
        jobs.delete(i);
        return true;
      },
      onReconnect(callback: () => void) {
        reconnect.set(i, callback);
        return () => { reconnect.delete(i); };
      },
    }));
    const run = openOfficeRun(owner, targets);
    const stdout = new PassThrough();
    const stdin = new PassThrough();
    try {
      lineHelper('windows', { stdin, stdout, kill() {}, on() {} });
      const queued = targets.map(pc => run.bind(pc.handle));
      const signals: AbortSignal[] = [];
      queued.forEach((dispatch, i) => dispatch(signal => {
        signals.push(signal);
        hands.add(i);
        jobs.add(i);
      }));
      assert.equal(hands.size, 4);
      assert.equal(jobs.size, 4);
      if (id.endsWith('OWNER')) {
        screenLedgerTrayItems({ stopped: false, stop() {}, runRow() { throw new Error('unexpected'); } })[0]!.click();
      } else {
        stdout.write(JSON.stringify({ event: 'stop', via: 'hotkey' }) + '\n');
      }
      let inputs = 0;
      const probe = () => {
        for (const dispatch of queued) dispatch(() => inputs++);
        for (const pc of targets) run.bind(pc.handle)(() => inputs++);
        assert.equal(inputs, 0);
      };
      probe(); // No await between the event and attempted delivery.
      assert(signals.every(signal => signal.aborted));
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(jobs.size, 0);
      const statuses = () => run.rows().map(row => row.status);
      if (offline) {
        assert.deepEqual(statuses(), ['stop-pending', 'stopped', 'stopped', 'stopped']);
        assert.deepEqual([...hands], [0]);
        assert.equal(run.unlatch(owner), false);
        offline = false;
        reconnect.get(0)!();
        await new Promise(resolve => setImmediate(resolve));
      }
      assert.equal(hands.size, 0);
      assert.deepEqual(statuses(), Array(4).fill('stopped'));
      assert.equal(run.unlatch(owner + '-other'), false);
      probe();
      ctx.recorder.event('office.stop', { statuses: statuses(), inputs, activeJobs: jobs.size });
      assert(run.unlatch(owner));
      queued.forEach(dispatch => dispatch(() => inputs++));
      assert.equal(inputs, 0);
      run.bind(targets[0]!.handle)(() => inputs++);
      assert.equal(inputs, 1);
      return { ok: true };
    } finally {
      run.close();
      stdout.end();
      stdin.end();
    }
  },
}));
