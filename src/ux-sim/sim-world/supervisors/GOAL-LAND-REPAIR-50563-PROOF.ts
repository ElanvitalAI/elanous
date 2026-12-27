import { strict as assert } from 'node:assert';
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { defaultLandDeps } from '../../../cli/land-graph-cli.js';
import { liveGreenDir } from '../../../commitment/pregate-receipt-dir.js';
import { localGitLatestPath, snapshotSlug } from '../../../kit/gh-governor/open-pr-snapshot.js';
import { findSameHeadPregateReceipt, writePregateReceipt } from '../../../kit/receipt/index.js';
import { runLandTrain, type TrainPorts } from '../../../land-graph/train/body.js';
import { resolveCars } from '../../../land-graph/train/live.js';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { sameHeadFixture } from '../../../land-graph/train/same-head-retry.fixture.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-50563-PROOF',
  title: 'A merged repair needs a same-head receipt and a green train check',
  async run(ctx) {
    const root = ctx.universeRoot;
    const { pr, paths, main: base, head: oldHead } = sameHeadFixture(root, 50563);
    const git = (...args: string[]) => spawnSync('git', args, { cwd: root, encoding: 'utf8' });
    const mustGit = (...args: string[]) => {
      const result = git(...args);
      assert.equal(result.status, 0, result.stderr);
      return result.stdout.trim();
    };

    // Divergent changes deliberately conflict. Resolve the real merge with both behaviors intact.
    mustGit('checkout', '--detach', base);
    writeFileSync(join(root, 'a.txt'), 'main behavior\n');
    mustGit('commit', '-qam', 'main change');
    const main = mustGit('rev-parse', 'HEAD');
    mustGit('update-ref', 'refs/remotes/origin/main', main);
    mustGit('checkout', '--detach', oldHead);
    assert.notEqual(git('merge', '--no-edit', main).status, 0);
    assert.match(readFileSync(join(root, 'a.txt'), 'utf8'), /<<<<<<< HEAD/);
    writeFileSync(join(root, 'a.txt'), 'changed\nmain behavior\n');
    mustGit('add', 'a.txt');
    mustGit('commit', '-qm', 'preserve both behaviors');
    const head = mustGit('rev-parse', 'HEAD');
    mustGit('merge-base', '--is-ancestor', main, head);
    assert.equal(readFileSync(join(root, 'a.txt'), 'utf8'), 'changed\nmain behavior\n');
    const snapshot = localGitLatestPath(root, { slug: snapshotSlug({ slug: null, cwd: root }), cwd: root });
    const row = JSON.parse(readFileSync(snapshot, 'utf8'));
    row.mainSha = main;
    row.prHeads[pr.number] = head;
    writeFileSync(snapshot, JSON.stringify(row));
    const repaired = { ...pr, head };
    const deps = defaultLandDeps({ stateRoot: root, prNow: async () => repaired, listPrs: async () => [repaired],
      receipt: (n, h) => findSameHeadPregateReceipt(root, n, h),
      reviewHold: () => ({ admit: true, via: 'clear', why: 'fixture review' }) });
    const resolve = () => resolveCars([pr.number], paths, deps, undefined, () => null);
    const publish = (receiptHead: string) => {
      const dir = join(liveGreenDir(root, { NODE_ENV: 'test' }), `${pr.number}-${receiptHead.slice(0, 12)}-fixture`);
      const mark = { pr: pr.number, head: receiptHead, host: 'fixture', status: 'LIGHT_PASS_NOT_FULL_GATE' };
      writePregateReceipt(dir, { ...mark, focused: ['a.test.ts'], steps: [{ name: 'focused', exit: 0 }, { name: 'ratchet', exit: 0 }],
        security: { scanned: true, status: 'CLEAR', candidates: [] } }, mark);
      return dir;
    };
    publish(oldHead);
    const before = await resolve();
    assert.equal(before.cars.length, 0);
    assert.match(before.skipped[0]?.why ?? '', /no same-head GREEN receipt/);
    const receipt = publish(head);
    const after = await resolve();
    assert.deepEqual(after.skipped, []);
    assert.equal(after.cars[0]?.head, head);
    assert.equal(after.cars[0]?.receipt, receipt);

    const policy = parseLandTrainPolicy(readFileSync(join(import.meta.dir, '../../../../graphs/policies/land-train.yaml'), 'utf8'));
    let landCalls = 0;
    let landedReceipt: string | undefined;
    const ports: TrainPorts = {
      now: Date.now, main: async () => main,
      build: async (_base, cars) => ({ commit: head, merged: [...cars], conflicts: [] }),
      check: async (_commit, _main, cars) => cars.length
        ? { verdict: 'red', detail: 'merged definitions failed', signature: 'TS2345', failingFiles: ['a.txt'] }
        : { verdict: 'green', detail: 'main green' },
      land: async car => { landCalls++; landedReceipt = car.receipt; return { landed: true, detail: 'fixture' }; },
      ledger: () => {}, predictor: () => ({ cars: {}, paths: {} }),
    };
    const red = await runLandTrain(after.cars, ports, policy, { root: join(root, 'red-train') });
    assert.deepEqual(red.landed, []);
    assert.equal(landCalls, 0);
    ports.check = async () => ({ verdict: 'green', detail: 'fixture green' });
    const green = await runLandTrain(after.cars, ports, policy, { root: join(root, 'green-train') });
    assert.deepEqual(green.landed.map(car => [car.pr, car.head]), [[50563, head]]);
    assert.equal(landedReceipt, receipt);
    assert.equal(landCalls, 1);
    ctx.recorder.event('train.repair-proof', { pr: 50563, oldHead, head, receipt, main, redLanded: red.landed.length, greenLanded: green.landed.length });
    return { ok: true };
  },
}];
