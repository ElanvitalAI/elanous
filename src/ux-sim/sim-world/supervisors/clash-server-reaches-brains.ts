import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { TYPE_CHECKER } from '../../../land-graph/smart-merge/tests-here.js';
import { GitWorld } from '../../../kit/smart-merge/fixture.js';
import { dispatchOnce, fileDeskStore, finish, isInfraOutcome } from '../../../kit/gate-desk/index.js';
import { runOffloadJob } from '../../../kit/gate-desk/live.js';
import { finishHeadMoveJob } from '../../../cli/land-graph-cli.js';
import { readHolds } from '../../../land-graph/land-graph.js';
import { finisherCandidates, finisherDesk, unansweringHosts } from '../../../land-graph/finisher-desk.js';
import { history, queueHeadMoves } from '../../../land-graph/smart-merge/head-move.js';
import { tickHeadMoves } from '../../../land-graph/smart-merge/head-move-clock.js';
import { TrainWorld, kinds } from './train-desk.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const ENTRY = resolve(import.meta.dir, '../../../land-graph/smart-merge/head-move-remote.ts');
const COLLECTOR = resolve(import.meta.dir, 'clash-return-collector.ts');
const KEY = 'relay-key-of-this-server';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CLASH-SERVER-REACHES-BRAINS', title: 'A check server asks HQ about a clash through the relay address in its own home',
  async run(ctx) {
    const world = new TrainWorld(() => ({ end: 'die', mins: 1 })); // not-policy: synthetic runner is never launched
    const state = join(ctx.universeRoot, `brains-${ctx.seed}`), asked: string[] = [], worlds: GitWorld[] = [];
    const relay = Bun.serve({ port: 0, hostname: '127.0.0.1', async fetch(req) { // not-policy: any free port
      const raw = await req.text(), { backend } = JSON.parse(raw) as { backend: string };
      if (raw.includes('Reply with one line: KEPT')) return new Response([{ admitted: { backend } }, { event: { type: 'text', delta: 'KEPT' } }, { done: true }].map(f => JSON.stringify(f)).join('\n') + '\n', { headers: { 'content-type': 'application/x-ndjson' } });
      if (/Reply with one line: KEPT, or LOST/u.test(raw)) return new Response([{ admitted: { backend } }, { event: { type: 'text', delta: 'KEPT' } }, { done: true }].map(f => JSON.stringify(f)).join('\n') + '\n', { headers: { 'content-type': 'application/x-ndjson' } }); // the second reading
      asked.push(req.headers.get('authorization') === `Bearer ${KEY}` ? backend : 'wrong key');
      const text = backend === 'agy' ? 'author\n' : 'author\nmain fix\n'; // the first brain drops main's side: its answer is refused
      return new Response([{ admitted: { backend } }, { event: { type: 'text', delta: text } }, { done: true }].map(f => JSON.stringify(f)).join('\n') + '\n', { headers: { 'content-type': 'application/x-ndjson' } });
    } });
    /** One clash in `path`, solved by the shipped entry on a server whose home does or does not know the relay. */
    const solve = async (n: number, path: string, knowsRelay: boolean, expired = false) => {
      const w = new GitWorld({ [path]: 'base\n' }); worlds.push(w);
      const base = w.a(['rev-parse', 'HEAD']);
      const head = w.onBranch('feature', { [path]: 'author\n' }, 'author', base), main = w.onMain({ [path]: 'main fix\n' });
      w.l(['fetch', '-q', 'origin', 'main', 'feature']);
      const home = join(state, `home-${n}`); mkdirSync(join(home, '.elanous', 'brain-relay'), { recursive: true }); mkdirSync(join(home, '.cache'), { recursive: true });
      writeFileSync(join(home, '.cache', 'elanous_brain_relay_token'), KEY, { mode: 0o600 }); // not-policy: owner-only file
      if (expired) {
        const dir = join(home, '.elanous', 'secrets-lease', 'meta'); mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, 'elanous_brain_relay_token.json'), JSON.stringify({ format: 'elanous-static-lease-copy/v1', kind: 'static', leaseId: 'fixture-lease', id: 'fixture', cacheName: 'elanous_brain_relay_token', target: 'host', issuedAt: '2020-01-01T00:00:00Z', expiresAt: '2020-01-02T00:00:00Z', copyPath: join(home, '.cache', 'elanous_brain_relay_token') }), { mode: 0o600 });
      }
      if (knowsRelay) writeFileSync(join(home, '.elanous', 'brain-relay', 'url'), `http://127.0.0.1:${relay.port}\n`);
      const p = world.addPr(n, { head, headRef: 'feature', headMove: 'CONFLICTING', files: [path] });
      const root = join(state, `hq-${n}`), store = fileDeskStore(join(root, 'gate-desk'), () => world.now);
      const key = finisherDesk(store, kinds, () => world.now, root, w.land).submitHeadMove!(p, world.now, main)!;
      // a server's own shell: nothing of the test's own universe or relay
      const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^ELANOUS_(?:BRAIN_RELAY|KEEP_ENV_KEYS|KEY_CACHE_DIR|STATE_DIR|CONFIG_DIR|HOME)/.test(k)));
      mkdirSync(dirname(join(w.land, TYPE_CHECKER)), { recursive: true }); writeFileSync(join(w.land, TYPE_CHECKER), 'process.exit(0);\n'); // a checker that finds nothing
      const child = Bun.spawn([process.execPath, ENTRY, JSON.stringify({ pr: p, main, green: false })], { cwd: w.land, env: { ...env, HOME: home }, stdout: 'pipe', stderr: 'pipe' });
      const [stdout, stderr, rc] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
      const job = { ...store.read(key)!, host: 'check-1', attempt: 1 }; // not-policy: fixture host and first attempt
      const out = runOffloadJob(job, { stateRoot: root, timeoutMs: 60_000, // not-policy: simulation transport ceiling
        runRemote: () => ({ kind: 'ran', rc, stdout: Buffer.from(stdout), stderr: Buffer.from(stderr), commit: main, host: 'check-1', ms: 0 }) }); // not-policy: synthetic transport duration
      assert.ok('rc' in out, 'synthetic remote run cannot be busy');
      const done = { ...job, status: out.failed ? 'failed' as const : 'done' as const, endedAt: new Date(world.now).toISOString(), result: out };
      if ((!out.failed && rc === 0) || (out.disposition === 'no-brain-road' && !out.rejection)) await finishHeadMoveJob({ ...world.deps(), stateRoot: root, prNow: async (x: number) => world.prs.get(x) ?? null }, done, { repo: w.land, seat: 'land-graph-finisher' });
      return { w, head, main, root, store, p, home, done, said: `${stdout}${stderr}`.slice(-600) }; // not-policy: length of a failure text
    };
    try {
      mkdirSync(state, { recursive: true });
      const plain = await solve(1, 'story.txt', true);
      assert.deepEqual(asked.splice(0), ['agy', 'codex'], `a refused answer goes to the next brain: ${plain.said}`);
      assert.notEqual(plain.w.remoteHead('feature'), plain.head, plain.said);
      assert.equal(plain.w.show(plain.w.remoteHead('feature'), 'story.txt'), 'author\nmain fix', 'both sides are kept');
      assert.equal(readHolds(plain.root)['1'], undefined, 'an ordinary clash is not held');

      const guarded = await solve(2, 'src/auth/story.txt', true); // not-policy: fixture PR number
      assert.deepEqual(asked.splice(0), ['codex'], `a file of security goes to the guarded brain only: ${guarded.said}`);
      assert.notEqual(guarded.w.remoteHead('feature'), guarded.head, guarded.said);
      assert.match(readHolds(guarded.root)['2']?.reason ?? '', /src\/auth\/story\.txt/, 'a reader sees it before it lands');

      let rejection: Awaited<ReturnType<typeof solve>>['done'];
      {
      const expired = await solve(4, 'story.txt', true, true);
      assert.deepEqual(asked, [], 'an expired lease never reaches a brain');
      assert.match(expired.said, /"rejection":"brain-key-unavailable"/, 'the solver returns a structured rejection');
      assert.ok(!expired.said.includes('fixture-lease') && !expired.said.includes(KEY), 'the solver emits neither lease contents nor key');
      assert.equal(expired.w.remoteHead('feature'), expired.head);
      assert.equal(expired.done.result.why, 'infra brain-key-unavailable');
      assert.ok(isInfraOutcome(expired.done), 'the desk can reroute the unmeasured job');
      assert.equal(expired.done.result.rejection, 'brain-key-unavailable');
      const rejectedAt = new Date(world.now).toISOString();
      rejection = { ...expired.done, endedAt: rejectedAt, updatedAt: rejectedAt };
      const prior = { ...rejection, key: 'prior', status: 'done' as const, result: { rc: 0 }, endedAt: new Date(world.now - 1000).toISOString() };
      assert.deepEqual(unansweringHosts([prior, prior, prior, rejection], world.now - 2000), ['check-1'], 'latest rejection overrides earlier answers');
      assert.deepEqual(unansweringHosts([rejection], world.now + 1), [], 'rejection ages from endedAt');
      const rp = world.prs.get(4)!, retryRoot = join(state, 'retry-history');
      for (let i = 0; i < 4; i++) {
        await finishHeadMoveJob({ ...world.deps(), stateRoot: retryRoot, prNow: async () => rp }, { ...rejection, params: { ...rejection.params, observed: String(world.now + i) } });
        const handed: number[] = [];
        queueHeadMoves(retryRoot, [rp], world.now + i + 1, new Set(), () => false, (_p, observed) => { handed.push(observed); return 'queued'; }, expired.main);
        assert.equal(handed.length, 1, 'rejected rounds do not consume the three-try budget');
      }
      assert.equal(history(retryRoot).filter(r => r.event === 'retry' && r.rejection === 'brain-key-unavailable').length, 4);

      // One PR, one real desk ledger: a rejected worker is requeued, survives a collector restart,
      // and the next placements go to the healthy server without making a PR attempt.
      const single = fileDeskStore(join(expired.root, 'gate-desk'), () => world.now);
      single.write(rejection);
      const passDesk = () => dispatchOnce(single, kinds, { nowMs: world.now, runnerHost: 'hq0', alive: () => true, kill: () => {}, launch: () => 1,
        room: () => [{ host: 'check-1', free: 1 }, { host: 'check-3', free: 1 }], registryHosts: () => new Set(['check-1', 'check-3']) });
      passDesk();
      let rerouted = single.read(rejection.key)!;
      if (rerouted.status === 'queued') { passDesk(); rerouted = single.read(rejection.key)!; }
      assert.equal(rerouted.host, 'check-3', 'the rejected PR is rerouted to the healthy server');
      assert.equal(rerouted.attempt, 2, 'desk retry is a transport attempt, not a PR attempt');
      assert.equal(history(expired.root).filter(r => r.event === 'attempt').length, 0, 'no brain rejection starts a PR attempt');
      const healthyEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^ELANOUS_(?:BRAIN_RELAY|KEEP_ENV_KEYS|KEY_CACHE_DIR|STATE_DIR|CONFIG_DIR|HOME)/.test(k)));
      const healthy = Bun.spawn([process.execPath, ENTRY, JSON.stringify({ pr: expired.p, main: expired.main, green: false })], { cwd: expired.w.land, env: { ...healthyEnv, HOME: plain.home }, stdout: 'pipe', stderr: 'pipe' });
      const [healthyOut, healthyErr, healthyRc] = await Promise.all([new Response(healthy.stdout).text(), new Response(healthy.stderr).text(), healthy.exited]);
      const healthyResult = runOffloadJob(rerouted, { stateRoot: expired.root, timeoutMs: 60_000,
        runRemote: () => ({ kind: 'ran', rc: healthyRc, stdout: Buffer.from(healthyOut), stderr: Buffer.from(healthyErr), commit: expired.main, host: 'check-3', ms: 0 }) });
      assert.ok('rc' in healthyResult);
      assert.equal(healthyResult.rc, 0, 'the healthy server produces a measured answer');
      assert.deepEqual(asked.splice(0), ['agy', 'codex'], 'the same PR reaches the healthy server brains');
      assert.equal(history(expired.root).filter(r => r.event === 'attempt').length, 0, 'the rejected round did not consume a PR attempt');
      await finishHeadMoveJob({ ...world.deps(), stateRoot: expired.root, prNow: async () => expired.p }, { ...rerouted, status: 'done', result: healthyResult }, { repo: expired.w.land, seat: 'land-graph-finisher' });
      assert.notEqual(expired.w.remoteHead('feature'), expired.head, 'the healthy answer is applied to the same PR');
      assert.equal(history(expired.root).filter(r => r.event === 'attempt').length, 1, 'only the healthy answer used a PR attempt');
      await finishHeadMoveJob({ ...world.deps(), stateRoot: expired.root, prNow: async () => expired.p }, { ...rerouted, status: 'done', result: healthyResult }, { repo: expired.w.land, seat: 'land-graph-finisher' });
      assert.equal(history(expired.root).filter(r => r.event === 'attempt').length, 1, 'replaying collection does not solve twice');
      assert.equal(unansweringHosts([rerouted], world.now - 1).includes('check-1'), true, 'restart preserves rejection evidence');
      const again = fileDeskStore(join(expired.root, 'gate-desk'), () => world.now);
      passDesk();
      assert.equal(again.read(rejection.key)?.attempt, 2, 'a second dispatcher cannot requeue the same terminal result twice');
      assert.equal(unansweringHosts([again.read(rejection.key)!], world.now - 1).includes('check-1'), true);
      appendFileSync(join(retryRoot, 'land-graph', 'head-moves.jsonl'), '{broken\n');
      assert.equal(history(retryRoot).filter(r => r.rejection === 'brain-key-unavailable').length, 4, 'a torn history line does not erase terminal results');
      }

      const none = await solve(3, 'story.txt', false); // not-policy: fixture PR number
      assert.deepEqual(asked, []);
      assert.equal(none.done.result.why, 'infra no-brain-road', none.said);
      assert.ok(isInfraOutcome(none.done), 'the desk asks another server');
      assert.equal(none.w.remoteHead('feature'), none.head);

      const expired = await solve(5, 'story.txt', true, true);
      {
      assert.deepEqual(asked, [], 'expired key does not reach a brain');
      assert.equal(expired.done.result.solverOutcome, 'no-brain-road');
      assert.ok(isInfraOutcome(expired.done));
      assert.equal(expired.w.remoteHead('feature'), expired.head);
      assert.ok(!expired.said.includes(KEY) && !expired.said.includes('fixture-lease'), 'no credential or lease content in output');

      // A real clash moves through the actual clock, dispatch, solver and collector. Only SSH and the relay are fake.
      const fleet = new TrainWorld(() => ({ end: 'die', mins: 1 }));
      const git = new GitWorld({ 'story.txt': 'base\n' }, state); worlds.push(git);
      try {
        const base = git.a(['rev-parse', 'HEAD']);
        const head = git.onBranch('fleet-one', { 'story.txt': 'author\n' }, 'author', base);
        const head2 = git.onBranch('fleet-two', { 'story.txt': 'author\n' }, 'author', base);
        const main = git.onMain({ 'story.txt': 'main fix\n' });
        git.l(['fetch', '-q', 'origin', 'main', 'fleet-one', 'fleet-two']);
        mkdirSync(dirname(join(git.land, TYPE_CHECKER)), { recursive: true });
        writeFileSync(join(git.land, TYPE_CHECKER), 'process.exit(0);\n');
        const p = fleet.addPr(50, { head, headRef: 'fleet-one', headMove: 'CONFLICTING', files: ['story.txt'] });
        const desk = finisherDesk(fleet.store, kinds, () => fleet.now, fleet.stateRoot, git.land);
        const d = { ...fleet.deps(), finisherDesk: desk };
        const io = { load5: () => 0, prs: () => ({ prs: [...fleet.prs.values()], fetchedAt: fleet.now }), main: () => main, headAt: () => 0,
          finish: async (_d: unknown, job: Parameters<typeof finishHeadMoveJob>[1]) => finishHeadMoveJob(d, job, { repo: git.land, seat: 'land-graph-finisher' }) };
        const turn = () => tickHeadMoves(d as never, io as never);
        const dispatch = (only?: string) => {
          const report = dispatchOnce(fleet.store, kinds, { nowMs: fleet.now, runnerHost: 'hq0', alive: () => true, kill: () => {}, launch: () => 1,
            room: () => (only ? [only, 'reserve-server'] : ['expired-server', 'healthy-server', 'reserve-server']).map(host => ({ host, free: 1 })), registryHosts: () => new Set(['expired-server', 'healthy-server', 'reserve-server']) });
          const running = fleet.store.list().filter(j => j.by === 'land-graph-head-move' && j.status === 'running');
          assert.equal(running.length, 1, `one dispatched solve: ${JSON.stringify({ report, jobs: fleet.store.list().map(j => ({ status: j.status, host: j.host, params: j.params.avoid_hosts })) })}`); return running[0]!;
        };
        const execute = async (job: ReturnType<typeof dispatch>, home: string) => {
          const argv = JSON.parse(job.params.cmd!) as string[];
          const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^ELANOUS_(?:BRAIN_RELAY|KEEP_ENV_KEYS|KEY_CACHE_DIR|STATE_DIR|CONFIG_DIR|HOME)/.test(k)));
          const child = Bun.spawn([process.execPath, ENTRY, argv[2]!], { cwd: git.land, env: { ...env, HOME: home }, stdout: 'pipe', stderr: 'pipe' });
          const [stdout, stderr, rc] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
          const out = runOffloadJob(job, { stateRoot: fleet.stateRoot, timeoutMs: 60_000,
            runRemote: () => ({ kind: 'ran', rc, stdout: Buffer.from(stdout), stderr: Buffer.from(stderr), commit: main, host: job.host!, ms: 0 }) });
          assert.ok('rc' in out); const done = finish(fleet.store, job.key, job.attempt, out, fleet.now);
          assert.ok(done); return done;
        };
        assert.equal((await turn()).submitted, 1);
        const first = dispatch('expired-server');
        const returned = await execute(first, join(state, 'home-4'));
        assert.equal(returned.result?.solverOutcome, 'no-brain-road');
        assert.equal(git.remoteHead('fleet-one'), head);
        assert.deepEqual(asked.splice(0), []);
        // A collector dies with the lock after appending the terminal row but before acknowledging it.
        const args = JSON.stringify({ root: fleet.stateRoot, repo: git.land, now: fleet.now });
        const cut = Bun.spawn([process.execPath, COLLECTOR, args, 'cut'], { stdout: 'pipe', stderr: 'pipe' });
        assert.equal(await cut.exited, 73, 'collector was interrupted after recording the return');
        assert.equal(history(fleet.stateRoot).filter(r => r.event === 'returned').length, 1);
        assert.equal(fleet.store.collected('land-graph-head-move')[first.key], undefined);
        // Simulate the OS reclaiming the dead process lock; the product detects the dead holder on the next turn.
        const collectors = [1, 2].map(() => Bun.spawn([process.execPath, COLLECTOR, args], { stdout: 'pipe', stderr: 'pipe' }));
        const results = await Promise.all(collectors.map(async c => ({ stdout: await new Response(c.stdout).text(), stderr: await new Response(c.stderr).text(), rc: await c.exited })));
        for (const r of results) assert.equal(r.rc, 0, r.stderr);
        assert.equal(results.map(r => JSON.parse(r.stdout) as { collected: number }).reduce((n, r) => n + r.collected, 0), 1, 'concurrent collectors take the return once');
        assert.equal(history(fleet.stateRoot).filter(r => r.event === 'returned').length, 1);
        // Restart after collection; the same return is neither recorded nor acknowledged twice.
        fleet.now += 1000;
        assert.equal((await turn()).submitted, 1);
        const second = dispatch(); assert.equal(second.host, 'healthy-server');
        const solved = await execute(second, join(state, 'home-1')); assert.equal(solved.status, 'done');
        assert.deepEqual(asked.splice(0), ['agy', 'codex']);
        await turn();
        assert.notEqual(git.remoteHead('fleet-one'), head);
        assert.equal(git.show(git.remoteHead('fleet-one'), 'story.txt'), 'author\nmain fix');
        assert.equal(history(fleet.stateRoot).filter(r => r.pr === p.number && r.event === 'retry').length, 0);
        assert.equal(history(fleet.stateRoot).filter(r => r.pr === p.number && r.event === 'attempt').length, 1, 'only the healthy solve spent a try');
        fleet.prs.delete(p.number);
        fleet.now += 1000;
        const p2 = fleet.addPr(51, { head: head2, headRef: 'fleet-two', headMove: 'CONFLICTING', files: ['story.txt'] });
        assert.equal((await turn()).submitted, 1);
        const third = dispatch(); assert.equal(third.host, 'healthy-server', 'subsequent clash uses healthy server');
        assert.equal((await execute(third, join(state, 'home-1'))).status, 'done');
        assert.deepEqual(asked.splice(0), ['agy', 'codex']);
        await turn(); assert.notEqual(git.remoteHead('fleet-two'), head2);
        assert.equal(git.show(git.remoteHead('fleet-two'), 'story.txt'), 'author\nmain fix');
        assert.equal(history(fleet.stateRoot).filter(r => r.pr === p2.number && r.event === 'attempt').length, 1);
      } finally { fleet.cleanup(); }

      // Drive the actual clock and desk: repeated empty returns must not spend the PR's tries.
      const clockWorld = new TrainWorld(() => ({ end: 'die', mins: 1 }));
      try {
        const p = clockWorld.addPr(42, { headMove: 'CONFLICTING' });
        const desk = finisherDesk(clockWorld.store, kinds, () => clockWorld.now, clockWorld.stateRoot, expired.w.land);
        const d = { ...clockWorld.deps(), finisherDesk: desk };
        const io = { load5: () => 0, prs: () => ({ prs: [p], fetchedAt: clockWorld.now }), main: () => expired.main, headAt: () => 0, finish: async () => { throw Error('returned work must not be settled as an answer'); } };
        const turn = () => tickHeadMoves(d as never, io as never);
        await turn();
        for (let i = 0; i < 4; i++) {
          const job = clockWorld.store.open().find(j => j.by === 'land-graph-head-move')!;
          assert.ok(job, 'work was reissued even after three returns');
          if (i > 0) assert.equal(job.params.avoid_hosts, 'expired-server');
          clockWorld.now += 1000;
          clockWorld.store.write({ ...job, host: 'expired-server', status: 'failed', endedAt: new Date(clockWorld.now).toISOString(), result: expired.done.result });
          const tick = await turn(); assert.deepEqual(tick.errors, []);
        }
        assert.equal(history(clockWorld.stateRoot).filter(r => r.event === 'retry' || r.event === 'attempt').length, 0, 'empty returns do not count as PR attempts');
        const nextJob = clockWorld.store.open().find(j => j.by === 'land-graph-head-move')!;
        assert.equal(nextJob.params.avoid_hosts, 'expired-server');
        dispatchOnce(clockWorld.store, kinds, { nowMs: clockWorld.now, runnerHost: 'hq0', alive: () => true, kill: () => {}, launch: () => 1, room: () => ['expired-server', 'healthy-server'].map(host => ({ host, free: 1 })), registryHosts: () => new Set(['expired-server', 'healthy-server', 'reserve-server']) });
        assert.equal(clockWorld.store.read(nextJob.key)?.host, 'healthy-server');
      } finally { clockWorld.cleanup(); }
      }

      {
      assert.deepEqual(asked, [], 'expired key never reaches a brain');
      assert.equal(expired.done.result.disposition, 'no-brain-road', expired.said);
      assert.ok(!expired.said.includes('fixture-lease') && !expired.said.includes(KEY), 'no key or lease content is printed');
      assert.equal(history(expired.root).filter(r => r.event === 'attempt').length, 0, 'unanswered round costs no PR try');

      // The same PR goes through the desk's actual infra retry, not a fabricated second job.
      const retryRoot = join(state, 'retry-hq'), retryStore = fileDeskStore(join(retryRoot, 'gate-desk'), () => world.now);
      const retryDesk = finisherDesk(retryStore, kinds, () => world.now, retryRoot, expired.w.land);
      const retryPr = finisherCandidates(expired.done)[0]!.pr;
      const retryKey = retryDesk.submitHeadMove!(retryPr, world.now, expired.main)!;
      const retryPlace = (hosts: string[]) => dispatchOnce(retryStore, kinds, { nowMs: world.now, runnerHost: 'hq0', alive: () => true, kill: () => {}, launch: () => 123, room: () => hosts.map(host => ({ host, free: 1 })), registryHosts: () => new Set(['expired-server', 'valid-server']) });
      const runPlaced = async (home: string) => {
        const job = retryStore.read(retryKey)!;
        assert.equal(job.status, 'running');
        const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^ELANOUS_(?:BRAIN_RELAY|KEEP_ENV_KEYS|KEY_CACHE_DIR|STATE_DIR|CONFIG_DIR|HOME)/.test(k)));
        const child = Bun.spawn([process.execPath, ENTRY, JSON.stringify({ pr: retryPr, main: expired.main, green: false })], { cwd: expired.w.land, env: { ...env, HOME: home }, stdout: 'pipe', stderr: 'pipe' });
        const [stdout, stderr, rc] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
        const out = runOffloadJob(job, { stateRoot: retryRoot, timeoutMs: 60_000, runRemote: () => ({ kind: 'ran', rc, stdout: Buffer.from(stdout), stderr: Buffer.from(stderr), commit: expired.main, host: job.host!, ms: 0 }) });
        assert.ok('rc' in out);
        return finish(retryStore, retryKey, job.attempt, out, world.now)!;
      };
      retryPlace(['expired-server', 'valid-server']);
      assert.equal(retryStore.read(retryKey)!.host, 'expired-server');
      const firstResult = await runPlaced(join(state, 'home-4'));
      assert.equal(firstResult.result?.disposition, 'no-brain-road');
      assert.deepEqual(asked, [], 'the expired server asks no brain');
      assert.equal(history(retryRoot).filter(r => r.pr === retryPr.number && r.event === 'attempt').length, 0);
      world.now += 1000;
      retryPlace(['expired-server', 'valid-server']);
      const retried = retryStore.read(retryKey)!;
      assert.equal(retried.host, 'valid-server', 'the same job is retried on the valid server');
      assert.equal(retried.attempt, 2, 'the desk records its transport retry');
      assert.equal(history(retryRoot).filter(r => r.pr === retryPr.number && r.event === 'attempt').length, 0, 'the PR has still consumed no try');
      const secondResult = await runPlaced(join(state, 'home-1'));
      assert.equal(secondResult.status, 'done');
      assert.equal(secondResult.result?.rc, 0);
      assert.deepEqual(asked.splice(0), ['agy', 'codex']);
      await finishHeadMoveJob({ ...world.deps(), stateRoot: retryRoot, prNow: async n => world.prs.get(n) ?? null }, secondResult, { repo: expired.w.land, seat: 'land-graph-finisher' });
      assert.equal(history(retryRoot).filter(r => r.pr === retryPr.number && r.event === 'attempt').length, 1, 'only the answered run uses a PR try');
      assert.notEqual(expired.w.remoteHead('feature'), expired.head, 'the retry actually solves the same PR');
      }
      // CLASH-PICKS-ANSWERING-SERVERS: the next clash is not sent first to a server that keeps giving them back
      const { store } = world, dayMs = 24 * 60 * 60_000, at = () => new Date(world.now).toISOString();
      const row = (key: string, host: string, params: Record<string, string>, status: 'done' | 'queued') => store.write({ ...none.done, key, host, status, params, result: { rc: 0 }, queuedAt: at(), endedAt: at(), updatedAt: at() });
      row('back-1', 'check-2', { avoid_log: 'no-key,no-key-2,once,check-1' }, 'done'); row('back-2', 'check-2', { avoid_log: 'no-key,no-key-2,check-1' }, 'done');
      for (const n of [1, 2, 3]) row(`answered-${n}`, 'check-1', {}, 'done'); // not-policy: more answers than losses
      store.setCollected('land-graph-head-move', Object.fromEntries(store.list().map(j => [j.key, j.attempt])));
      {
      store.write({ ...rejection, key: 'expired-host', endedAt: at() });
      dispatchOnce(store, kinds, { nowMs: world.now, runnerHost: 'hq0', alive: () => true, kill: () => {}, launch: () => 1, room: () => [], registryHosts: () => new Set() });
      const returned = store.read('expired-host')!;
      assert.equal(returned.status, 'queued', 'the desk requeues the rejected job');
      assert.deepEqual(unansweringHosts([returned], world.now - 1), ['check-1'], 'requeue preserves the rejection time and host');
      store.write({ ...returned, status: 'done', host: 'check-3', result: { rc: 0 }, endedAt: at() });
      store.setCollected('land-graph-head-move', { ...store.collected('land-graph-head-move'), 'expired-host': returned.attempt });
      }
      world.now += 1000;
      store.write({ ...expired.done, key: 'expired-key', host: 'check-1', infraAttempts: kinds.desk.infraRequeueMax, endedAt: at(), updatedAt: at() });
      store.setCollected('land-graph-head-move', Object.fromEntries(store.list().map(j => [j.key, j.attempt])));
      const p = world.addPr(9, { headMove: 'CONFLICTING' }); // not-policy: fixture PR number
      const next = () => store.read(finisherDesk(store, kinds, () => world.now, none.root, none.w.land).submitHeadMove!(p, world.now, none.main)!)!;
      /** one pass of the shipped desk; only the room and the start itself are played */
      const place = (key: string, rooms: readonly string[]) => { dispatchOnce(store, kinds, { nowMs: world.now, runnerHost: 'hq0', alive: () => true, kill: () => {}, launch: () => 1, room: () => rooms.map(host => ({ host, free: 1 })), registryHosts: () => new Set(['no-key', 'no-key-2', 'check-1', 'check-3']) }); return store.read(key)!.host; };
      const first = next(); assert.equal(first.params.avoid_hosts, 'check-1,no-key,no-key-2', 'the latest key rejection and the two that lost twice');
      assert.equal(place(first.key, ['check-1', 'check-3']), 'check-3', 'the healthy server gets the next clash');
      store.write({ ...store.read(first.key)!, status: 'done', result: { rc: 0 }, endedAt: at() });
      store.setCollected('land-graph-head-move', { ...store.collected('land-graph-head-move'), [first.key]: first.attempt });
      {
      const first = next(); assert.equal(first.params.avoid_hosts, 'check-1,no-key,no-key-2', 'latest unanswered outweighs earlier answers');
      assert.equal(place(first.key, ['check-1', 'check-3']), 'check-3', 'the next clash goes to the valid server');
      store.write({ ...store.read(first.key)!, status: 'done', result: { rc: 0 }, endedAt: at() });
      store.setCollected('land-graph-head-move', { ...store.collected('land-graph-head-move'), [first.key]: first.attempt });
      }
      for (let i = 0; i < 2; i++) {
        const later = next();
        assert.equal(place(later.key, ['check-1', 'check-3']), 'check-3', 'subsequent clashes also reach the healthy server');
        store.write({ ...store.read(later.key)!, status: 'done', result: { rc: 0 }, endedAt: at() });
        store.setCollected('land-graph-head-move', { ...store.collected('land-graph-head-move'), [later.key]: later.attempt });
      }
      store.write({ ...store.read('expired-key')!, endedAt: new Date(world.now - dayMs).toISOString() });
      const oldHost = store.read('expired-host')!;
      store.write({ ...oldHost, endedAt: new Date(world.now - dayMs).toISOString(), params: { ...oldHost.params, brain_key_rejections: '[]', unanswered_hosts: '{}' } });
      {
      const place = (key: string, rooms: readonly string[]) => { dispatchOnce(store, kinds, { nowMs: world.now, runnerHost: 'hq0', alive: () => true, kill: () => {}, launch: () => 1, room: () => rooms.map(host => ({ host, free: 1 })), registryHosts: () => new Set(['no-key', 'no-key-2', 'check-1', 'check-3']) }); return store.read(key)!.host; };
      world.now += 1000; store.write({ ...expired.done, key: 'expired-last', by: 'land-graph-head-move', host: 'check-1', status: 'done', endedAt: at(), updatedAt: at() });
      const returned = next(); assert.equal(returned.params.avoid_hosts, 'check-1,no-key,no-key-2', 'latest return outweighs earlier answers');
      assert.equal(place(returned.key, ['check-1', 'check-3']), 'check-3', 'the next clash goes to the healthy server');
      store.write({ ...store.read(returned.key)!, status: 'done', result: { rc: 0 }, endedAt: at() });
      store.write({ ...store.read('expired-last')!, endedAt: new Date(world.now - dayMs).toISOString() });
      const first = next(); assert.equal(first.params.avoid_hosts, 'no-key,no-key-2', 'the two that lost twice and answered nothing');
      assert.equal(place(first.key, ['no-key', 'check-3']), 'check-3', 'another server with room gets it');
      store.write({ ...store.read(first.key)!, status: 'done', result: { rc: 0 }, endedAt: at() });
      store.setCollected('land-graph-head-move', Object.fromEntries(store.list().map(j => [j.key, j.attempt])));
      }
      const second = next(); assert.equal(place(second.key, ['no-key', 'no-key-2']), undefined, 'it waits a while for another one');
      world.now += (kinds.desk.avoidSoftAfterMin! + 1) * 60_000;
      assert.equal(place(second.key, ['no-key', 'no-key-2']), 'no-key', 'and is not left lying when no other has room');
      // a day later the old jobs are looked after once more: that does not make their returns new
      world.now += dayMs; for (const n of [1, 2]) store.write({ ...store.read(`back-${n}`)!, updatedAt: at() });
      store.setCollected('land-graph-head-move', Object.fromEntries(store.list().map(j => [j.key, j.attempt])));
      for (const j of [first, second]) store.write({ ...store.read(j.key)!, status: 'done', result: { rc: 0 }, endedAt: at() });
      assert.equal(next().params.avoid_hosts, undefined, 'and it is asked again later');
      ctx.recorder.event('clash-server-reaches-brains', { solved: 2, elsewhere: 1 }); // not-policy: the three fixtures above
      return { ok: true };
    } catch (e) { return simWorldFailure(String(e)); }
    finally { relay.stop(true); world.cleanup(); for (const w of worlds) w.dispose(); }
  },
}];
