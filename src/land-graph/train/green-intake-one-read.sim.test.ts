// GREEN-INTAKE-ONE-READ (12-22): one GREEN intake sweep held the serve's main thread for 100 to 280 s. Real CLI child, real git, real snapshot files.
import { afterAll, beforeAll, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { serveLandTrain } from '../../cli/land-train-cli.js';
import { snapshotPath } from '../../kit/gh-governor/open-pr-snapshot.js';
import { writePregateReceipt } from '../../kit/receipt/index.js';
import { childGreenFacts, livePaths, loadLandTrainPolicyFile, sh } from './live.js';
import { parseLandTrainPolicy } from './plan.js';
import { fileQueueStore } from './queue.js';

const heads: Record<number, string> = {};
let home = '', env: NodeJS.ProcessEnv = {}, state = '';
const file = () => snapshotPath(state, { slug: null, cwd: join(home, 'elanous-hq', 'repo.git') });
beforeAll(() => {
  home = mkdtempSync(join(tmpdir(), 'intake-one-read-'));
  state = join(home, 'state');
  const repo = join(home, 'elanous-hq', 'repo.git'), origin = join(home, 'origin');
  const git = (cwd: string, ...args: string[]) => {
    const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], { cwd, encoding: 'utf8' });
    if (r.status !== 0) throw Error(`${args.join(' ')}: ${r.stderr}`);
    return r.stdout.trim();
  };
  mkdirSync(origin); mkdirSync(dirname(repo)); mkdirSync(join(home, 'bin'));
  git(origin, 'init', '-q', '-b', 'main');
  git(origin, 'commit', '-q', '--allow-empty', '-m', 'base');
  for (const pr of [7, 8, 9]) {
    git(origin, 'checkout', '-q', '-b', `b${pr}`, 'main');
    writeFileSync(join(origin, `f${pr}.ts`), `export const f = ${pr};\n`);
    git(origin, 'add', '-A'); git(origin, 'commit', '-q', '-m', `change ${pr}`);
    heads[pr] = git(origin, 'rev-parse', 'HEAD');
    git(origin, 'update-ref', `refs/pull/${pr}/head`, heads[pr]!);
    git(origin, 'checkout', '-q', 'main');
  }
  git(origin, 'merge', '-q', '--no-ff', '-m', 'land', 'b9');
  git(home, 'clone', '-q', origin, repo);
  writeFileSync(join(home, 'bin', 'gh'), '#!/bin/sh\nexit 1\n'); chmodSync(join(home, 'bin', 'gh'), 0o755); // no GitHub in this scene
  env = { HOME: home, PATH: `${join(home, 'bin')}:${process.env.PATH}`, LAND_TRAIN_REPO: repo, ELANOUS_STATE_DIR: state, ELANOUS_ACTOR: 'sim' };
});
afterAll(() => rmSync(home, { recursive: true, force: true }));
const publish = () => {
  mkdirSync(dirname(file()), { recursive: true });
  writeFileSync(file(), JSON.stringify({ v: 1, slug: null, fetchedAt: Date.now(), prs: [7, 8, 9].map(number => ({ number, headRefOid: heads[number], headRefName: `b${number}`,
    baseRefName: 'main', isDraft: number === 8, state: 'OPEN', title: `t${number}`, body: 'long body', files: [], labels: [{ name: 'x' }] })) }));
};

test('the real intake-facts child answers the sweep: open with files, draft, landed, and no PR body', async () => {
  publish();
  const facts = await childGreenFacts({ timeoutMs: 120_000, env })([7, 8, 9]);
  expect(facts.get(7)).toMatchObject({ head: heads[7], state: 'OPEN', draft: false, roundCap: false, files: ['f7.ts'], title: 't7', labels: ['x'] });
  expect(facts.get(8)).toMatchObject({ head: heads[8], state: 'OPEN', draft: true });
  expect(facts.get(9)).toMatchObject({ state: 'MERGED' });
  expect(JSON.stringify([...facts])).not.toContain('long body');
}, 150_000);

test('one sweep reads the shared list once: the PRs are answered after the file is gone, and drafts are not looked up', () => {
  publish();
  const script = join(home, 'sweep.ts');
  writeFileSync(script, `import { rmSync } from 'node:fs';
    const live = await import(${JSON.stringify(resolve(import.meta.dir, 'live.ts'))});
    const paths = live.livePaths(), real = live.greenGitHub(paths, 60_000), asked = [];
    const facts = await live.liveGreenSource(paths, { ...real, prNow: n => { asked.push(n); return real.prNow(n); },
      heads: n => { rmSync(${JSON.stringify(file())}); return real.heads(n); } }).facts([7, 8, 9]);
    console.log('OUT' + JSON.stringify({ asked, facts: [...facts].map(([n, f]) => [n, f.state, f.draft, f.head]) }));
    process.exit(0);`);
  const r = spawnSync(process.execPath, [script], { env, encoding: 'utf8', timeout: 120_000 });
  const line = r.stdout.split('\n').find(l => l.startsWith('OUT'));
  expect(JSON.parse(line?.slice(3) ?? `"${r.stderr.slice(-400)}"`)).toEqual({ asked: [7, 9],
    facts: [[7, 'OPEN', false, heads[7]], [8, 'OPEN', true, heads[8]], [9, 'MERGED', false, heads[9]]] });
}, 150_000);

test('the serve sweep keeps the event loop free while the child reads, and a failed child judges nothing and is asked again', async () => {
  const root = mkdtempSync(join(tmpdir(), 'intake-serve-'));
  try {
    const greenDir = join(root, 'green'), bin = join(root, 'bin.ts'), head = 'a'.repeat(40);
    const local = { ...process.env, LAND_TRAIN_REPO: root, LAND_TRAIN_QUEUE: join(root, 'lane.queue'), ELANOUS_PREGATE_GREEN_DIR: greenDir };
    writePregateReceipt(join(greenDir, `7-${head.slice(0, 12)}-fixture`), { pr: 7, head, status: 'LIGHT_PASS_NOT_FULL_GATE' });
    // The first child dies. The second takes 1.5 s and says the PR landed.
    writeFileSync(bin, `import { existsSync, writeFileSync } from 'node:fs'; const f = ${JSON.stringify(join(root, 'asked'))};
      if (!existsSync(f)) { writeFileSync(f, ''); console.error('snapshot lock'); process.exit(1); }
      await new Promise(r => setTimeout(r, 1500)); console.log(JSON.stringify({ facts: [[7, { head: ${JSON.stringify(head)}, state: 'MERGED', draft: false, roundCap: false }]] }));`);
    const rows: Record<string, unknown>[] = [];
    let now = Date.now(), last = performance.now(), gap = 0, waits = 0;
    const timer = setInterval(() => { const t = performance.now(); gap = Math.max(gap, t - last); last = t; }, 20);
    const child = childGreenFacts({ timeoutMs: 30_000, bin });
    const policy = parseLandTrainPolicy(loadLandTrainPolicyFile());
    await serveLandTrain(policy, { ...livePaths(local), seatState: root, stateRoot: root, ledgerFile: join(root, 'train.jsonl') }, {
      queue: fileQueueStore(join(root, 'lane.queue')), ledger: e => { rows.push(e); }, now: () => now, stop: () => waits >= 3,
      resolve: async () => ({ cars: [], skipped: [] }), runTrain: async () => { throw Error('no train in this scene'); },
    }, { wait: async () => { waits++; now += policy.intake.idleSec * 1000; } }, undefined, local,
    async (...args) => { last = performance.now(); gap = 0; try { return await child(...args); } finally { expect(gap).toBeLessThan(1000); } });
    clearInterval(timer);
    expect(rows.filter(r => r.event === 'train.green-intake-error').map(r => String(r.error))).toEqual([expect.stringContaining('intake-facts child rc=1: snapshot lock')]);
    expect(rows.filter(r => r.event === 'train.green-intake-skip').map(r => [r.pr, r.why])).toEqual([[7, 'landed']]);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60_000);

test('intake-facts child: an overrun is an error, not an empty answer', async () => {
  const run: typeof sh = async () => ({ rc: 124, out: '' });
  await expect(childGreenFacts({ timeoutMs: 1, run })([7])).rejects.toThrow('timed out');
});
