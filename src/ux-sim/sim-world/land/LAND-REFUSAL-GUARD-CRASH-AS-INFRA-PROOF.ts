import { strict as assert } from 'node:assert';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { directGuardOutput } from '../../../cli/land-direct-cli.js';
import { loadIncidentPolicy, raise, readIncidents } from '../../../kit/incident/index.js';
import { classifyLandExit, readLedger, tickLand, type PrInfo } from '../../../land-graph/land-graph.js';
import { runLandTrain, type TrainPorts } from '../../../land-graph/train/body.js';
import { landMergeLocked } from '../../../land-graph/train/live.js';
import { parseLandTrainPolicy, type Car } from '../../../land-graph/train/plan.js';
import { serveQueue, type QueueLine } from '../../../land-graph/train/queue.js';
import type { SimWorldScenario } from '../types.js';
import { runGuardGraph } from './direct-land-graph.js';
import { guardFixture } from './land-run-stale-base-revert-rc128.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LAND-REFUSAL-GUARD-CRASH-AS-INFRA-PROOF',
  title: 'A broken main guard parks GREEN cars under one incident. A measured removal still refuses.',
  async run(ctx) {
    const { root, run, repo, git, write, commit } = guardFixture(ctx);
    git('checkout', '-q', '--detach');
    write('owned.txt', 'base\n');
    const head = commit('remove main lines');
    const attempt = async (pr: number, signal = false) => {
      git('update-ref', `refs/pull/${pr}/head`, head);
      const r = await runGuardGraph(ctx, repo, pr, head, signal);
      const output = directGuardOutput(r.nodes);
      ctx.recorder.event('guard', { pr, rc: r.rc, text: r.text, output, incidents: r.incidents });
      assert.equal(r.stoppedAt, 'stale-base-revert', r.text);
      return { ...r, output };
    };
    const locked = (text: string, rc: number) => landMergeLocked({
      argv: ['bash', '-c', 'printf "%s\\n" "$1" >&2; exit "$2"', 'sim', text, String(rc)],
      env: process.env, lockFile: join(run, 'merge.lock'), timeoutMs: 10000, retryMs: 1,
    });
    const single = async (number: number, result: { rc: number; text: string }) => {
      const stateRoot = join(run, 'single-' + number);
      const pr: PrInfo = { number, head, base: 'main', state: 'OPEN', draft: false, title: 'Removal',
        author: 'UX', files: ['owned.txt'] };
      const posts: string[] = [];
      await tickLand({ stateRoot, now: () => new Date(), mode: 'live', slots: 1,
        listPrs: async () => [pr], prNow: async () => pr, olderReceiptHead: () => null,
        receipt: () => ({ dir: run, head, host: 'sim', rawDir: run, focused: ['owned.test.ts'] }),
        focused: () => ({ pass: 1, fail: 0 }), security: () => [], land: async () => result,
        post: to => { posts.push(to); }, record: () => {} });
      return { posts, rows: readLedger(stateRoot) };
    };
    const refusal = await attempt(101);
    assert.equal(classifyLandExit(refusal.rc, refusal.text), 'stale-base-revert', refusal.text);
    assert.match(refusal.output, /^REFUSE stale-base-revert:/m);
    assert.equal((await locked(refusal.output, refusal.rc)).held, false);
    const author = await single(101, refusal);
    assert.ok(author.posts.includes('UX'), JSON.stringify(author));
    assert.ok(author.rows.some(r => r.event === 'refused' && r.cls === 'stale-base-revert'));
    const killed = await attempt(102, true);
    assert.equal(classifyLandExit(killed.rc, killed.text), 'gh-error');
    assert.equal((await locked(killed.output, 1)).guardInfra, true);

    git('checkout', '-q', 'main');
    git('rm', '-q', 'src/git-fs/origin-url.ts');
    write('src/git-fs/other.ts', ''); // archive still succeeds, import fails
    const main = commit('incomplete guard archive');
    const io = { stateRoot: run, policy: loadIncidentPolicy().policy! };
    const prs = [103, 104];
    const cars = new Map<number, Car>();
    const evidence: string[] = [];
    for (const pr of prs) {
      const r = await attempt(pr);
      assert.equal(classifyLandExit(r.rc, r.text), 'gh-error', r.text);
      assert.match(r.output, /Cannot find module.*origin-url/);
      assert.equal(r.incidents.length, 1);
      for (const i of r.incidents) raise(io, { ...i, by: 'graph:direct-land', severity: 'P1', detail: r.text }, new Date());
      const held = await single(pr, r);
      assert.deepEqual(held.posts, []);
      assert.ok(!held.rows.some(row => row.event === 'refused'));
      assert.match(held.rows.find(row => row.event === 'guard.unmeasured')?.why ?? '', /Cannot find module.*origin-url/);
      evidence.push(r.output);
      const receipt = join(run, `GREEN-${pr}`);
      writeFileSync(receipt, head);
      cars.set(pr, { pr, head, receipt, files: [`src/${pr}.ts`], changedLines: 1, priorRefusals: 0 });
    }
    assert.deepEqual(readIncidents(io).map(i => i.owner), ['TRAIN-MANAGER']);
    const policy = parseLandTrainPolicy(readFileSync(join(root, 'graphs/policies/land-train.yaml'), 'utf8'));
    const rows: Record<string, unknown>[] = [];
    const ledger = (row: Record<string, unknown>) => { rows.push(row); };
    let attempts = 0, departures = 0, waits = 0;
    let lines: QueueLine[] = prs.map(pr => ({ pr, note: '' }));
    const ports: TrainPorts = {
      main: async () => main, build: async (_, batch) => ({ commit: head, merged: [...batch], conflicts: [] }),
      check: async () => ({ verdict: 'green', detail: 'passed' }),
      land: async () => locked(evidence[attempts++] ?? 'unexpected retry', 1),
      now: () => 0, ledger,
    };
    await serveQueue({
      queue: { read: () => lines, take: ids => { lines = lines.filter(l => !ids.includes(l.pr)); },
        requeue: back => { lines = [...back, ...lines]; } },
      resolve: async ids => ({ cars: ids.map(id => cars.get(id)!), skipped: [] }),
      greenDeparture: () => { departures++; }, reviewSettled: () => true,
      runTrain: batch => runLandTrain(batch, ports, policy, { root: join(run, 'train') }),
      now: () => 0, ledger, wait: async () => { if (attempts) waits++; await new Promise(r => setTimeout(r, 1)); },
      stop: () => waits >= 3 || attempts > 1 || lines.length === 0,
    }, { ...policy, intake: { ...policy.intake, workers: 1 } });
    ctx.recorder.event('queue', { lines, attempts, departures, rows });
    assert.equal(attempts, 1);
    assert.equal(departures, 0, 'Infrastructure holds must preserve GREEN departures');
    assert.deepEqual(lines.map(l => l.pr).sort(), prs);
    for (const l of lines) assert.equal(readFileSync(cars.get(l.pr)!.receipt, 'utf8'), head);
    assert.match(String(rows.find(r => r.event === 'train.land-held')?.detail), /Cannot find module.*origin-url/);
    assert.equal(rows.some(r => r.event === 'train.land-refused' || r.event === 'train.loop-backoff'), false);
    return { ok: true };
  },
}];
