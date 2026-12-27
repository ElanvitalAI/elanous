import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { clearHold } from '../../../land-graph/land-graph.js';
import { simWorldFailure } from '../types.js';
// The child boundary may return a well-formed but incomplete answer. The real serve resolver must fail closed.
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { childResolve, liveLane, resetResolveReaderCaches, loadLandTrainPolicyFile, type sh } from '../../../land-graph/train/live.js';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { pickTrain, fileQueueStore, type ServeDeps } from '../../../land-graph/train/queue.js';
import { localGitLatestPath, snapshotPath } from '../../../kit/gh-governor/open-pr-snapshot.js';
import { pregateLaneDir } from '../../../kit/receipt/index.js';
import { setHold } from '../../../land-graph/land-graph.js';
import type { SimWorldScenario } from '../types.js';

async function trainWorld(root: string) {
  const dir = join(root, 'live-train'), state = join(dir, 'state'), repo = join(dir, 'repo'), seat = join(dir, 'seat'), bin = join(dir, 'bin');
  for (const p of [state, repo, seat, bin]) mkdirSync(p, { recursive: true });
  const git = (...args: string[]) => {
    const r = spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8' });
    if (r.status !== 0) throw Error(`git ${args[0]}: ${r.stderr}`);
    return r.stdout.trim();
  };
  git('init', '-q'); git('config', 'user.name', 'Sim'); git('config', 'user.email', 'sim@example.invalid');
  writeFileSync(join(repo, 'base'), 'base\n'); git('add', '.'); git('commit', '-qm', 'base');
  const main = git('rev-parse', 'HEAD'); git('update-ref', 'refs/remotes/origin/main', main);
  git('remote', 'add', 'origin', 'https://github.com/sim/train.git');
  const heads: Record<number, string> = {}, prs = [];
  for (let pr = 1; pr <= 10; pr++) {
    git('checkout', '-q', '--detach', main);
    writeFileSync(join(repo, `car-${pr}.md`), `car ${pr}\n`); git('add', '.'); git('commit', '-qm', `car ${pr}`);
    const head = git('rev-parse', 'HEAD'); heads[pr] = head;
    git('update-ref', `refs/remotes/origin/pr/${pr}`, head);
    prs.push({ number: pr, headRefOid: head, headRefName: `car-${pr}`, baseRefName: 'main', isDraft: false, state: 'OPEN', title: `Car ${pr}`, body: '', author: { login: 'sim' }, files: [{ path: `car-${pr}.md` }] });
    const receipt = join(pregateLaneDir('PREGATE-GREEN', seat), `${pr}-${head.slice(0, 12)}-sim`);
    mkdirSync(receipt, { recursive: true });
    const raw = ' 12 pass\n 0 fail\n'; writeFileSync(join(receipt, 'focused.raw'), raw);
    writeFileSync(join(receipt, 'receipt.json'), JSON.stringify({ pr, head, host: 'sim', mode: 'light', status: 'LIGHT_PASS_NOT_FULL_GATE', grade: 'L2', focused: ['src/a.test.ts'], rawDir: receipt, steps: [{ name: 'diff-check', exit: 0 }, { name: 'focused', exit: 0 }, { name: 'ratchet', exit: 0 }, { name: 'changed-tsc', exit: 0 }], rawSha256: { 'focused.raw': createHash('sha256').update(raw).digest('hex') } }));
  }
  writeFileSync(join(state, 'config.json'), JSON.stringify({ land: { graph: { repo, authors: { sim: 'sim' } } } }));
  const target = { slug: 'sim/train', cwd: repo }, now = Date.now();
  const snap = snapshotPath(state, target); mkdirSync(dirname(snap), { recursive: true });
  writeFileSync(snap, JSON.stringify({ v: 1, slug: 'sim/train', fetchedAt: now, askedAt: now, prs, by: process.pid }));
  writeFileSync(localGitLatestPath(state, target), JSON.stringify({ v: 1, slug: 'sim/train', repo, mainRef: 'refs/remotes/origin/main', mainSha: main, prRefPrefix: 'refs/remotes/origin/pr', prHeads: heads, lastOkAt: now, lastTryAt: now, lastError: null, lastFailure: null, lastRecovery: null, refreshes: 1, failures: 0 }));
  const gh = join(bin, 'gh'); writeFileSync(gh, '#!/bin/sh\nexit 1\n'); chmodSync(gh, 0o755);
  const policyFile = join(dir, 'policy.yaml'), policy = loadLandTrainPolicyFile();
  writeFileSync(policyFile, policy);
  const makeReader = () => childResolve({ timeoutMs: 120_000, env: { HOME: dir, ELANOUS_STATE_DIR: state, ELANOUS_STATE_DIR_SOURCE: 'explicit', ELANOUS_SEAT_STATE: seat, ELANOUS_LAND_TRAIN_POLICY: policyFile, LAND_TRAIN_REPO: repo, GH_REPO: 'sim/train', PATH: `${bin}:${process.env.PATH}`, NODE_ENV: 'test' } }); // 출처: #45405 real reader bound
  const reader = makeReader();
  return { state, repo, heads, reader, makeReader, policyFile, policy };
}

const mainScenarios: readonly SimWorldScenario[] = [{
  id: 'TRAIN-KEEPS-ONE-READER-OPEN',
  title: 'An incomplete reader answer cannot authorize a car',
  async run(ctx) {
    const run = (async () => ({ rc: 0, out: '{"cars":[{"pr":1}],"skipped":[]}\n' })) as unknown as typeof sh;
    const result = await childResolve({ timeoutMs: 1000, run })([1, 2]); // 출처: #45405 synthetic reader boundary
    ctx.recorder.event('train.reader.incomplete', result);
    let calls = 0;
    const batchRun = (async (_cmd: string, args: string[]) => {
      calls++;
      const prs = args.slice(5).map(Number);
      return { rc: 0, out: JSON.stringify({ cars: prs.map(pr => ({ pr })), skipped: [] }) };
    }) as unknown as typeof sh;
    const read = childResolve({ timeoutMs: 1000, run: batchRun }); // 출처: #45405 synthetic reader boundary
    const start = performance.now();
    const questions = [[1, 2], [3, 4], [5, 6], [7], [8], [9], [10]];
    const answers = await Promise.all(questions.map(q => read(q)));
    const opposite = await Promise.all([read([1, 2]), read([2, 1])]);
    const elapsed = performance.now() - start;
    const ok = result.cars.length === 0 && result.skipped.length === 2
      && result.skipped[0]?.pr === 1 && result.skipped[0]?.transient === true
      && result.skipped[1]?.pr === 2 && result.skipped[1]?.transient === true
      && calls === 2 && elapsed < 60_000
      && opposite.map(a => a.cars.map(c => c.pr).join(',')).join(';') === '1,2;2,1'
      && answers.map(a => a.cars.map(c => c.pr).join(',')).join(';') === '1,2;3,4;5,6;7;8;9;10';
    ctx.recorder.event('train.reader.batch', { calls, elapsed, answers });
    const dir = join(ctx.universeRoot, 'readers');
    mkdirSync(join(dir, 'bin'), { recursive: true }); mkdirSync(join(dir, 'repo'), { recursive: true });
    spawnSync('git', ['-C', join(dir, 'repo'), 'init', '-q']);
    const gh = join(dir, 'bin', 'gh');
    writeFileSync(gh, '#!/bin/sh\necho \'{"state":"closed","merged_at":"2026-12-11T00:00:00Z"}\'\n'); chmodSync(gh, 0o755);
    const reader = childResolve({ timeoutMs: 120_000, env: { HOME: dir, PATH: `${join(dir, 'bin')}:${process.env.PATH}`, LAND_TRAIN_REPO: join(dir, 'repo'), ELANOUS_ACTOR: 'sim', NODE_ENV: 'test' } }); // 출처: #45405 real reader startup bound
    try {
      const warm = await reader([100]);
      const before = reader.stats?.();
      const at = performance.now();
      const real = await Promise.all(questions.map(q => reader(q)));
      const duration = performance.now() - at;
      const after = reader.stats?.();
      const observed = real.flatMap(r => r.skipped.map(s => s.pr));
      ctx.recorder.event('train.reader.warm', { before, after, duration, observed });
      const persistent = warm.skipped[0]?.why === 'state MERGED' && before?.started === 1 && after?.started === 1
        && duration < 60_000 && observed.join(',') === '1,2,3,4,5,6,7,8,9,10'
        && real.every(r => r.cars.length === 0 && r.skipped.every(s => s.why === 'state MERGED'));
      const world = await trainWorld(ctx.universeRoot);
      try {
        const first = await world.reader([1]);
        const policyBefore = world.reader.stats();
        const changedPolicy = world.policy.replace(/destructive_migration: [^\n]+/, () => "destructive_migration: '^car-1\\.md$'");
        writeFileSync(world.policyFile, changedPolicy);
        const previousPolicy = process.env.ELANOUS_LAND_TRAIN_POLICY;
        process.env.ELANOUS_LAND_TRAIN_POLICY = world.policyFile;
        resetResolveReaderCaches();
        const changedLane = liveLane(['car-1.md'], world.state, new Date());
        writeFileSync(world.policyFile, world.policy);
        resetResolveReaderCaches();
        const originalLane = liveLane(['car-1.md'], world.state, new Date());
        if (previousPolicy === undefined) delete process.env.ELANOUS_LAND_TRAIN_POLICY; else process.env.ELANOUS_LAND_TRAIN_POLICY = previousPolicy;
        resetResolveReaderCaches();
        writeFileSync(world.policyFile, changedPolicy);
        const changed = await world.reader([1]);
        const policyAfter = world.reader.stats();
        // The light receipt is not enough once the policy calls this file a destructive migration: the car boarded before and waits now.
        const changedAnswer = first.cars.some(c => c.pr === 1) && changed.cars.length === 0 && changed.skipped.some(s => s.pr === 1 && s.transient === true);
        const samePolicyReader = policyBefore?.pids[0] !== undefined && policyBefore.pids[0] === policyAfter?.pids[0];
        writeFileSync(world.policyFile, world.policy);
        const back = await world.reader([1]);   // the old value again: the same process lets it board again
        const fallback = world.makeReader();
        fallback.close();
        const fallbackAnswer = await fallback([2]);
        const fallbackBoards = fallbackAnswer.cars.some(c => c.pr === 2);
        setHold(world.state, 1, 'sim hold', 'DIRECTOR');
        const held = await world.reader([1]);
        const alive = world.reader.stats();
        const pid = alive?.pids[0];
        if (pid) process.kill(pid, 'SIGKILL');
        const retried = await world.reader([2]);
        const restarted = world.reader.stats();
        const queueFile = join(world.state, 'train-queue');
        writeFileSync(queueFile, [...Array.from({ length: 10 }, (_, i) => `${i + 1}|${i < 4 ? 'expired; read unknown' : 'GREEN'}`), ...Array.from({ length: 67 }, (_, i) => `${i + 11}|parked: repair-lane`)].join('\n') + '\n');
        const queue = fileQueueStore(queueFile);
        const policy = parseLandTrainPolicy(loadLandTrainPolicyFile());
        policy.intake.window = 10;
        const deps = { queue, resolve: world.reader, ledger: () => {}, wait: async () => {}, runTrain: async () => { throw Error('pick must not run the train'); } } as unknown as ServeDeps;
        const beforePick = world.reader.stats();
        const t = performance.now();
        const cars = await pickTrain(deps, policy, new Set(), new Set());
        const pickMs = performance.now() - t;
        const remaining = queue.read();
        const afterPick = world.reader.stats();
        const details = { first, changed, back, changedLane, originalLane, policyBefore, policyAfter, fallbackAnswer, held, retried, alive, restarted, beforePick, afterPick, cars: cars.map(c => c.pr), pickMs, remaining: remaining.length };
        ctx.recorder.event('train.reader.pick', details);
        const full = changedPolicy !== world.policy && changedLane === 'destructive-migration' && originalLane === null && changedAnswer && back.cars.some(c => c.pr === 1) && samePolicyReader && fallbackBoards && first.cars.some(c => c.pr === 1) && held.cars.length === 0 && held.skipped.some(s => s.pr === 1 && s.why.startsWith('held:'))
          && retried.cars.some(c => c.pr === 2) && restarted !== undefined && alive !== undefined && restarted.started > alive.started
          && beforePick?.started === 2 && afterPick?.started === 2 && pickMs < 60_000
          && cars.map(c => c.pr).sort((a, b) => a - b).join(',') === '2,3,4,5,6,7,8,9,10'
          && remaining.length === 67 && remaining.every(q => q.note.includes('parked: repair-lane'));
        return ok && persistent && full ? { ok: true } : { ok: false, diff: `reader check: ${JSON.stringify({ ok, persistent, details })}` };
      } finally { world.reader.close(); }
    } finally { reader.close?.(); }
  },
}];

const prScenarios: readonly SimWorldScenario[] = [{
  id: 'TRAIN-KEEPS-ONE-READER-OPEN', title: 'Train readers remain open and reread holds',
  async run(ctx) {
    const root = ctx.universeRoot, repo = join(root, 'repo'), home = join(root, 'home');
    const bin = join(root, 'fake-bin'); mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, 'gh'), '#!/bin/sh\nexit 1\n'); chmodSync(join(bin, 'gh'), 0o755);
    mkdirSync(repo, { recursive: true }); mkdirSync(join(home, '.elanous'), { recursive: true });
    const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Sim', '-c', 'user.email=sim@example.invalid', ...args], { cwd: repo, encoding: 'utf8' }).trim();
    git('init', '-q'); git('commit', '-qm', 'base', '--allow-empty');
    const main = git('rev-parse', 'HEAD'); git('update-ref', 'refs/remotes/origin/main', main);
    writeFileSync(join(repo, 'sample.txt'), 'sample\n'); git('add', '.'); git('commit', '-qm', 'sample');
    const head = git('rev-parse', 'HEAD');
    for (let pr = 1; pr <= 77; pr++) git('update-ref', `refs/remotes/origin/pr/${pr}`, head);
    const now = Date.now(), target = { slug: null, cwd: repo };
    const snap = snapshotPath(root, target), latest = localGitLatestPath(root, target);
    mkdirSync(dirname(snap), { recursive: true });
    writeFileSync(snap, JSON.stringify({ v: 1, slug: null, fetchedAt: now, prs: Array.from({ length: 77 }, (_, i) => ({ number: i + 1, headRefOid: head, baseRefName: 'main', state: 'OPEN', isDraft: false, title: 'Sample', author: { login: 'sim' }, files: [{ path: 'sample.txt' }] })) }));
    writeFileSync(latest, JSON.stringify({ v: 1, slug: null, repo, mainRef: 'refs/remotes/origin/main', mainSha: main, prRefPrefix: 'refs/remotes/origin/pr', prHeads: Object.fromEntries(Array.from({ length: 77 }, (_, i) => [i + 1, head])), lastOkAt: now, lastTryAt: now, lastError: null, lastFailure: null, lastRecovery: null, refreshes: 1, failures: 0 }));
    writeFileSync(join(home, '.elanous', 'config.json'), JSON.stringify({ land: { graph: { repo } } }));
    writeFileSync(join(root, 'config.json'), JSON.stringify({ land: { graph: { repo } } }));
    const green = join(root, 'RES', 'evidence', 'PREGATE-GREEN');
    for (let pr = 1; pr <= 77; pr++) {
      const dir = join(green, `${pr}-${head.slice(0, 12)}-sim`); mkdirSync(dir, { recursive: true });
      const raw = ' 12 pass\n 0 fail\n'; writeFileSync(join(dir, 'focused.raw'), raw);
      writeFileSync(join(dir, 'receipt.json'), JSON.stringify({ pr, head, host: 'sim', mode: 'light', status: 'LIGHT_PASS_NOT_FULL_GATE', grade: 'L2', focused: ['sample.test.ts'], rawDir: dir, steps: [{ name: 'diff-check', exit: 0 }, { name: 'focused', exit: 0 }, { name: 'changed-tsc', exit: 0 }, { name: 'ratchet', exit: 0 }], rawSha256: { 'focused.raw': createHash('sha256').update(raw).digest('hex') } }));
    }
    const events: { event: string; pid?: number; ms?: number; questions?: number }[] = [];
    const reader = childResolve({ timeoutMs: 45_000, env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, HOME: home, ELANOUS_STATE_DIR: root, ELANOUS_STATE_DIR_SOURCE: 'explicit', ELANOUS_SEAT_STATE: root, LAND_TRAIN_REPO: repo, GH_REPO: '' }, observe: e => events.push(e) });
    let faultReader: ReturnType<typeof childResolve> | undefined;
    try {
    const first = await reader([1]);
    setHold(root, 1, 'simulated hold', 'DIRECTOR');
    const second = await reader([1]);
    clearHold(root, 1);
    const before = events.filter(e => e.event === 'started').length;
    const start = performance.now();
    const questions = [[1, 2, 3, 4], [5], [6], [7], [8], [9], [10]];
    const answers = await Promise.all(questions.map(q => reader(q)));
    const warmMs = performance.now() - start;
    const repeated = await reader([1]);
    const started = events.filter(e => e.event === 'started').length;
    const batch = events.find(e => e.event === 'answer' && e.questions === 7);
    const all = answers.flatMap(a => [...a.cars, ...a.skipped]).map(r => r.pr).sort((a, b) => a - b);
    let killed = false;
    const faultEvents: typeof events = [];
    faultReader = childResolve({ timeoutMs: 45_000, env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, HOME: home, ELANOUS_STATE_DIR: root, ELANOUS_STATE_DIR_SOURCE: 'explicit', ELANOUS_SEAT_STATE: root, LAND_TRAIN_REPO: repo, GH_REPO: '' }, observe: e => {
      faultEvents.push(e);
      if (e.event === 'question' && !killed && e.pid) { killed = true; process.kill(e.pid, 'SIGKILL'); }
    } });
    const afterDeath = await faultReader([1]);
    const queueFile = join(root, 'train.queue');
    writeFileSync(queueFile, Array.from({ length: 77 }, (_, i) => `${i + 1}|${i >= 10 ? 'parked: repair-lane' : 'waiting'}`).join('\n') + '\n');
    const queue = fileQueueStore(queueFile);
    const policy = parseLandTrainPolicy(await Bun.file(resolve(import.meta.dir, '../../../../graphs/policies/land-train.yaml')).text());
    const pickStart = performance.now();
    const picked = await pickTrain({ queue, resolve: reader, ledger: () => {}, wait: async () => {} } as unknown as ServeDeps, policy, new Set(), new Set());
    const pickMs = performance.now() - pickStart;
    const left = queue.read();
    const actual = { first: first.skipped, second: second.skipped, before, started, batch: !!batch, all, warmMs, afterDeath, restarts: faultEvents.filter(e => e.event === 'started').length, queued: left.length, picked: picked.map(c => c.pr), pickMs, events, faultEvents };
    ctx.recorder.event('train.reader-measurement', actual);
    if (!first.cars.some(c => c.pr === 1)) return simWorldFailure(`first read: ${JSON.stringify(actual)}`);
    if (!second.skipped.some(s => s.pr === 1 && s.why.startsWith('held:'))) return simWorldFailure(`new hold not read: ${JSON.stringify(actual)}`);
    if (before !== 1 || started !== 1 || !batch || !answers[0]?.cars.some(c => c.pr === 1) || !repeated.cars.some(c => c.pr === 1) || JSON.stringify(all) !== '[1,2,3,4,5,6,7,8,9,10]' || warmMs >= 60_000) return simWorldFailure(`warm seven questions: ${JSON.stringify(actual)}`);
    if (!afterDeath.cars.some(x => x.pr === 1) || actual.restarts < 2) return simWorldFailure(`reader death lost car: ${JSON.stringify(actual)}`);
    if (left.filter(q => q.note.includes('parked: repair-lane')).length !== 67 || !picked.some(c => c.pr === 1) || picked.some(c => c.pr > 10) || left.length + picked.length !== 77 || pickMs >= 60_000) return simWorldFailure(`parked queue: ${JSON.stringify(actual)}`);
    return { ok: true };
    } finally { reader.close(); faultReader?.close(); }
  },
}];

export const simWorldScenarios: readonly SimWorldScenario[] = [{ ...mainScenarios[0]!, async run(ctx) { const first = await prScenarios[0]!.run(ctx); if (!first.ok) return first; return mainScenarios[0]!.run(ctx); } }];
