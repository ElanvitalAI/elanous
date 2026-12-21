import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { failures } from '../../../kit/failure-inbox/index.js';
import { runLandTrain, type TrainPorts } from '../../../land-graph/train/body.js';
import { classifyCheck } from '../../../land-graph/train/live.js';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { fileQueueStore, serveQueue } from '../../../land-graph/train/queue.js';
import { regateRepairs } from '../../../land-graph/train/regate-repair.js';

const policy = parseLandTrainPolicy(readFileSync(join(import.meta.dir, '../../../../graphs/policies/land-train.yaml'), 'utf8'));
const prs = [101, 102, 103, 104, 105, 106];
const sha = (n: number) => n.toString(16).padStart(40, '0');
const name = 'this tree adds no host literal against its merge base';
const file = 'scripts/ratchets/host-literals-new.test.ts';

async function ride(bad: number, attributed: boolean) {
  const root = mkdtempSync(join(tmpdir(), 'bundle-split-'));
  try {
    const path = join(root, 'queue');
    writeFileSync(path, prs.map(pr => pr + '|green\n').join(''));
    const queue = fileQueueStore(path);
    const events: Record<string, unknown>[] = [];
    const ledger = (row: Record<string, unknown>) => { events.push(row); };
    const repairs = regateRepairs(root, path, queue, ledger, Date.now);
    const checks: number[][] = [], landed: number[] = [];
    const green = new Set<string>();
    const tip = () => sha(landed.length);
    const ports: TrainPorts = {
      now: Date.now, ledger, main: async () => tip(),
      build: async (main, cars) => ({ commit: main + cars.map(c => c.head).join(''), merged: [...cars], conflicts: [] }),
      async check(commit, main, cars) {
        expect(main).toBe(tip());
        expect(commit).toBe(main + cars.map(c => c.head).join(''));
        const ids = cars.map(c => c.pr);
        checks.push(ids);
        if (ids.includes(bad)) {
          const passed = { rc: 0, out: '' };
          const paths = file + (attributed ? ' src/example/' + bad + '.ts' : '');
          return classifyCheck({ tsc: passed, isolation: passed,
            ratchet: { rc: 1, out: [paths, 'RATCHET_TEST (fail) ' + name + ' [1.5ms]',
              'RATCHET_TEST (fail) checks "quoted" values [2ms]'].join('\n') } });
        }
        green.add(commit);
        return { verdict: 'green', detail: 'passed' };
      },
      async land(car, receipt) {
        expect(green.has(receipt.commit)).toBeTrue();
        expect(receipt.prs[car.pr]).toBe(car.head);
        landed.push(car.pr);
        return { landed: true, detail: 'merged', mergeSha: tip() };
      },
    };
    const result = await serveQueue({
      queue, ledger, dropForRepair: repairs.drop,
      resolve: async ns => ({ cars: ns.map(pr => ({ pr, head: sha(pr), files: ['src/example/' + pr + '.ts'],
        changedLines: 1, priorRefusals: 0, receipt: 'GREEN' })), skipped: [] }),
      runTrain: (cars, hooks) => runLandTrain(cars, ports, hooks?.pickPolicy ?? policy, { ...hooks, root }),
      wait: async () => new Promise<void>(resolve => setImmediate(resolve)), stop: () => true,
    }, policy);
    expect(result.trains).toBe(1);
    expect(landed).toEqual(prs.filter(pr => pr !== bad));
    expect(result.culprits).toEqual([bad]);
    expect(queue.read()).toEqual([]);
    // BUNDLE-SPLIT-ON-FAIL C1 counts the initial check and one per bisection level.
    const allowedChecks = Math.ceil(Math.log2(prs.length)) + 1;
    expect(checks.length).toBeLessThanOrEqual(allowedChecks);
    const inbox = failures(root);
    expect(inbox).toHaveLength(1);
    expect(inbox[0]).toMatchObject({ kind: 'pr', owner: 'RECOVERY', ref: String(bad), head: sha(bad), line: name });
    expect(JSON.parse(inbox[0]!.evidence!).slice(0, 2)).toEqual([name, 'checks "quoted" values']);
    return { checks, splits: events.filter(e => e.event === 'train.isolate') };
  } finally { rmSync(root, { recursive: true, force: true }); }
}

test('BUNDLE-SPLIT-ON-FAIL · bisect a named diff failure across advancing main tips', async () => {
  const { checks, splits } = await ride(106, false);
  expect(checks).toEqual([prs, [101, 102, 103], [104, 105], [106]]);
  expect(splits.map(s => s.next)).toEqual([[[101, 102, 103], [104, 105, 106]], [[104, 105], [106]]]);
}, policy.check.timeoutSec * 1000);

for (const pr of prs) test('owned failure at #' + pr + ' goes to RECOVERY alone', async () => {
  await ride(pr, true);
}, policy.check.timeoutSec * 1000);
