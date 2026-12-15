import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runLandTrain, type TrainPorts } from '../../../land-graph/train/body.js';
import { isOriginMainRefLock } from '../../../land-graph/train/live.js';
import { parseLandTrainPolicy, type Car } from '../../../land-graph/train/plan.js';
import { serveQueue, type QueueLine } from '../../../land-graph/train/queue.js';
import type { SimWorldScenario } from '../types.js';

const policy = parseLandTrainPolicy(readFileSync(resolve(import.meta.dir, '../../../../graphs/policies/land-train.yaml'), 'utf8'));
const car: Car = { pr: 46676, head: 'a'.repeat(40), files: ['src/example.ts'], changedLines: 1, priorRefusals: 0, receipt: 'PREGATE-GREEN/46676-same-head' };
const race = "error: cannot lock ref 'refs/remotes/origin/main': is at 1234567 but expected abcdef0";

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LAND-REF-LOCK-TRANSIENT', title: 'Landing train retries ref lock races',
  async run(ctx) {
    const failures: string[] = [];
    const check = (claim: string, name: string, actual: unknown, expected: unknown) => {
      const pass = JSON.stringify(actual) === JSON.stringify(expected);
      ctx.recorder.event('done-when', { claim, name, actual, expected, pass });
      if (!pass) failures.push(name + ': ' + JSON.stringify(actual));
    };
    async function scene(name: string, errors: string[]) {
      let calls = 0; let fetches = 0;
      const receipts: string[] = []; const rows: Record<string, unknown>[] = [];
      const ports: TrainPorts = {
        async main() { fetches++; return 'b'.repeat(40); },
        async build(_base, cars) { return { commit: 'c'.repeat(40), merged: [...cars], conflicts: [] }; },
        async check() { return { verdict: 'green', detail: 'green', signature: '' }; },
        async land(c, receipt) {
          receipts.push(JSON.stringify([c.receipt, receipt]));
          const error = errors[calls++];
          return error ? { landed: false, detail: error, refLock: isOriginMainRefLock(error) } : { landed: true, detail: 'landed' };
        },
        ledger(row) { rows.push(row); }, now: () => 1000000,
      };
      let lines: QueueLine[] = [{ pr: 46676, note: 'original' }];
      let done = false;
      let result: Awaited<ReturnType<typeof runLandTrain>> | undefined;
      const summary = await serveQueue({
        queue: { read: () => lines, take: prs => { lines = lines.filter(x => !prs.includes(x.pr)); }, requeue: back => { lines = [...back, ...lines]; } },
        resolve: async prs => ({ cars: !done && prs.includes(46676) ? [car] : [], skipped: [] }),
        runTrain: async (cars, hooks) => { result = await runLandTrain(cars, ports, policy, { root: join(ctx.universeRoot, name), ...hooks }); return result; },
        ledger: row => { rows.push(row); if (row.event === 'train.serve-done') done = true; },
        wait: async () => { await new Promise(r => setTimeout(r, 1)); }, stop: () => done,
      }, policy);
      if (!result) throw new Error('train did not run');
      return { result, calls, fetches, receipts, rows, lines, summary };
    }
    const one = await scene('once', [race]);
    check('U1', 'one race lands', [one.result.landed.map(x => x.pr), one.calls, one.fetches, one.receipts[0] === one.receipts[1]], [[46676], 2, 2, true]);
    check('C1', 'no refusal on retry', [one.result.refused.length, one.rows.filter(x => x.event === 'train.ref-lock-retry').length], [0, 1]);
    const twice = await scene('twice', [race, race]);
    check('C1', 'two races returned for requeue with same receipt', [twice.result.sentBack.map(x => x.pr), twice.result.refused.length, twice.calls, twice.receipts[0] === twice.receipts[1], twice.lines.map(x => x.pr), twice.summary.requeued, twice.rows.filter(x => /autopsy|land-refused/.test(String(x.event))).length, twice.rows.filter(x => x.event === 'train.ref-lock-retry').length], [[46676], 0, 2, true, [46676], [46676], 0, 1]);
    for (const [name, error] of [['conflict', 'CONFLICT (content): Merge conflict in src/example.ts'], ['gate', 'STOP preflight rc=1'], ['other-ref', "cannot lock ref 'refs/remotes/origin/other': is at 1234567 but expected abcdef0"]] as const) {
      const r = await scene(name, [error]);
      check('E1', name + ' remains refusal', [r.calls, r.result.refused.map(x => x.pr), r.rows.filter(x => x.event === 'train.ref-lock-retry').length], [1, [46676], 0]);
    }
    return failures.length ? { ok: false, diff: failures.join('\n') } : { ok: true };
  },
}];
