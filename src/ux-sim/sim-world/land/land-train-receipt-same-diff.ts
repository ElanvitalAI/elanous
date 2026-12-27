import { strict as assert } from 'node:assert';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { defaultLandDeps } from '../../../cli/land-graph-cli.js';
import { serveLandTrain } from '../../../cli/land-train-cli.js';
import { gitAt } from '../../../git-fs/smart-run.js';
import { dispatchOnce, fileDeskStore, finish } from '../../../kit/gate-desk/index.js';
import { loadJobKinds } from '../../../kit/gate-desk/live.js';
import { localGitLatestPath } from '../../../kit/gh-governor/open-pr-snapshot.js';
import { findSameHeadPregateReceipt, writePregateReceipt } from '../../../kit/receipt/index.js';
import { rehomeDesk } from '../../../land-graph/land-desk.js';
import type { PrInfo } from '../../../land-graph/land-graph.js';
import { loadNoSpinPolicy } from '../../../land-graph/no-spin/policy.js';
import { runLandTrain } from '../../../land-graph/train/body.js';
import { livePaths, livePorts, loadLandTrainPolicyFile, resolveCars } from '../../../land-graph/train/live.js';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { fileQueueStore, landTrainQueuePath } from '../../../land-graph/train/queue.js';
import { releaseStacks, type StackPair } from '../../../land-graph/train/stacks.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LAND-TRAIN-RECEIPT-SAME-DIFF',
  title: 'Train serve carries GREEN, asks the remote desk for a new measurement, and removes a closed stack child',
  async run(ctx) {
    const root = ctx.universeRoot;
    const git = gitAt(root);
    const run = (...args: string[]) => {
      const result = git(args);
      assert.equal(result.status, 0, result.stderr);
      return result.stdout.trim();
    };
    run('init', '-qb', 'main');
    run('remote', 'add', 'origin', '.');
    run('config', 'user.name', 'Train fixture');
    run('config', 'user.email', 'fixture@example.test');
    mkdirSync(join(root, 'src'));
    const write = (file: string, text: string) => writeFileSync(join(root, file), text + '\n');
    write('src/a.ts', 'export const a = 1;');
    write('src/a.test.ts', "import { a } from './a'; if (a < 1) throw Error('fixture');");
    write('src/b.ts', 'export const b = 1;');
    run('add', 'src'); run('commit', '-qm', 'base');
    run('checkout', '-qb', 'pr');
    write('src/a.ts', 'export const a = 2;');
    run('commit', '-qam', 'PR change');
    const measured = run('rev-parse', 'HEAD');
    run('checkout', '-q', 'main');
    write('main.txt', 'merged main');
    run('add', 'main.txt'); run('commit', '-qm', 'main update');
    const main = run('rev-parse', 'HEAD');
    run('update-ref', 'refs/remotes/origin/main', main);
    run('checkout', '-q', 'pr');
    run('merge', '-q', '--no-edit', 'main');
    const merged = run('rev-parse', 'HEAD');
    write('src/b.ts', 'export const b = 2;');
    run('commit', '-qam', 'outside focused closure');
    const outside = run('rev-parse', 'HEAD');
    write('src/a.ts', 'export const a = 3;');
    run('commit', '-qam', 'inside focused closure');
    const changed = run('rev-parse', 'HEAD');

    const policy = parseLandTrainPolicy(loadLandTrainPolicyFile());
    const kinds = loadJobKinds();
    const remote = 'fixture-remote';
    let now = Date.now();
    const greenDir = join(root, 'RES', 'evidence', 'PREGATE-GREEN');
    const env = { ...process.env, LAND_TRAIN_QUEUE: join(root, 'lane.queue'), ELANOUS_PREGATE_GREEN_DIR: greenDir };
    const paths = { ...livePaths({ ...env, LAND_TRAIN_REPO: root }), seatState: root, stateRoot: root, ledgerFile: join(root, 'train.jsonl') };
    const queue = fileQueueStore(landTrainQueuePath(root, env));
    const desk = fileDeskStore(join(root, 'desk'), () => now);
    const rehome = rehomeDesk(desk, kinds, policy.intake.window, () => ({ stranded: false, why: 'fixture host available' }), () => now);
    const publish = (pr: number, head: string, host = remote) => {
      const mark = { pr, head, host, status: 'LIGHT_PASS_NOT_FULL_GATE' };
      const dir = join(greenDir, `${pr}-${head.slice(0, 12)}-${host}`);
      writePregateReceipt(dir, { ...mark, focused: ['src/a.test.ts'], steps: [{ name: 'focused', exit: 0 }],
        security: { scanned: true, status: 'CLEAR', candidates: [] } }, mark);
    };
    const prs = new Map<number, PrInfo>();
    for (const [index, head] of [merged, outside, changed].entries()) {
      const number = index + 1;
      prs.set(number, { number, head, base: 'main', draft: false, state: 'OPEN', title: 'Fixture',
        author: 'fixture', files: number === 1 ? ['src/a.ts'] : ['src/a.ts', 'src/b.ts'] });
    }
    for (const [pr, info] of prs) {
      run('update-ref', `refs/pull/${pr}/head`, info.head);
      publish(pr, measured);
    }
    const snapshot = localGitLatestPath(root, { slug: null, cwd: root });
    mkdirSync(dirname(snapshot), { recursive: true });
    writeFileSync(snapshot, JSON.stringify({ v: 1, slug: null, repo: root, mainRef: 'refs/remotes/origin/main', mainSha: main,
      prRefPrefix: 'refs/remotes/origin/pr', prHeads: Object.fromEntries([...prs].map(([pr, info]) => [pr, info.head])),
      lastOkAt: now, lastTryAt: now, lastError: null, lastFailure: null, lastRecovery: null, refreshes: 1, failures: 0 }));
    const d = defaultLandDeps({ stateRoot: root,
      prNow: async n => prs.get(n) ?? null,
      listPrs: async () => [...prs.values()],
      receipt: (pr, head) => findSameHeadPregateReceipt(root, pr, head),
      reviewHold: () => ({ admit: true, via: 'clear', why: 'fixture review cleared current head' }),
    });
    const github = { listPrs: d.listPrs.bind(d), prNow: d.prNow.bind(d),
      heads: () => new Map([...prs].map(([pr, info]) => [pr, info.head])), head: (n: number) => prs.get(n)?.head ?? null,
      view: () => ({ ok: false, stdout: Buffer.alloc(0) }) };
    const events: Record<string, unknown>[] = [];
    const ledger = (event: Record<string, unknown>) => { events.push(event); ctx.recorder.event(String(event.event), event); };
    const ports = livePorts(policy, paths, () => {}, d);
    let pairs: StackPair[] = [{ base: 4, child: 5, note: '', needsMerge: false }];
    const checked = new Map<string, Set<string>>();
    const landed = new Set<number>();
    writeFileSync(landTrainQueuePath(root, env), [...prs.keys()].map(pr => `${pr}|scene\n`).join(''));
    let waits = 0;
    const result = await serveLandTrain(policy, paths, {
      queue, ledger, now: () => now,
      resolve: numbers => resolveCars(numbers, paths, d, undefined, () => null, { ledger, rehome }),
      stacks: () => releaseStacks({ read: () => pairs, write: (_before, after) => { pairs = [...after]; },
        baseLanded: () => false, childState: () => ({ state: 'CLOSED', base: 'fixture' }), stackPolicy: () => loadNoSpinPolicy().stack,
        retarget: () => { throw Error('closed child was retargeted'); },
        needsMerge: () => { throw Error('closed child was sent to repair'); }, green: () => false, queue, ledger }),
      stop: () => landed.size === prs.size || waits > prs.size + 1,
      runTrain: cars => runLandTrain(cars, {
        now: () => now, ledger, main: async () => main, verifyReceipt: ports.verifyReceipt!.bind({ ...ports, ledger }),
        predictor: () => ({ cars: {}, paths: {} }),
        build: async (_base, train) => {
          assert.equal(train.length, 1, 'fixture PRs touch the same file and ride separately');
          const tree = run('merge-tree', '--write-tree', main, train[0]!.head);
          return { commit: run('commit-tree', tree, '-p', main, '-m', 'Measured train fixture'), merged: [...train], conflicts: [] };
        },
        check: async () => { throw Error('train must dispatch its configured check shards'); },
        shards: {
          pool: async () => [{ host: remote, spot: false }],
          async run(kind, host, commit, base) {
            assert.equal(base, main);
            assert.equal(host.host, remote);
            assert.ok(run('show', `${commit}:src/a.ts`).startsWith('export const a = '));
            const measured = checked.get(commit) ?? new Set<string>();
            measured.add(kind);
            checked.set(commit, measured);
            return { verdict: 'green', detail: `fixture ${kind} measurement` };
          },
        },
        land: async (car, receipt) => {
          assert.deepEqual(checked.get(receipt.commit), new Set(policy.check.shards));
          assert.equal(receipt.prs[String(car.pr)], prs.get(car.pr)?.head);
          landed.add(car.pr);
          return { landed: true, detail: 'fixture landing recorded' };
        },
      }, policy, { root }),
    }, { async wait(ms) {
      waits++;
      now += ms;
      const report = dispatchOnce(desk, kinds, {
        nowMs: now, runnerHost: 'fixture-desk', room: lane => lane === 'pregate' ? [{ host: remote, free: 1 }] : [],
        registryHosts: () => new Set([remote]), alive: () => true, kill: () => {},
        launch: () => process.pid,
      });
      for (const launch of report.launched) {
        const job = desk.read(launch.key)!;
        assert.equal(job.kind, 'pregate-light');
        assert.equal(job.params.head, changed);
        assert.equal(launch.host, remote);
        assert.ok(queue.read().some(row => row.pr === 3));
        publish(3, changed, launch.host);
        finish(desk, job.key, job.attempt, { rc: 0 }, now);
        ctx.recorder.event('pregate-remote-result', { pr: 3, host: launch.host, head: changed });
      }
    } }, github, env);

    assert.deepEqual([...result.landed].sort(), [1, 2, 3]);
    assert.equal(events.filter(e => e.event === 'train.receipt-regate' && e.action === 'requested').length, 1);
    assert.ok(events.some(e => e.event === 'train.receipt-carried' && e.pr === 1 && e.via === 'same'));
    assert.ok(events.some(e => e.event === 'train.receipt-carried' && e.pr === 2 && e.via === 'outside' && String(e.why).includes('src/b.ts')));
    assert.equal(events.filter(e => e.event === 'train.stack-unstack').length, 1);
    assert.equal(events.filter(e => e.event === 'train.stack-retarget-failed').length, 0);
    assert.deepEqual(pairs, []);
    assert.deepEqual(queue.read(), []);
    return { ok: true };
  },
}];
