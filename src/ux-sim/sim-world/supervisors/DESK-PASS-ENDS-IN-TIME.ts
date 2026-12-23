// DESK-PASS-ENDS-IN-TIME · synthetic hosts, jobs and clock only: the real desk store, pass, pass lock and spot probe.
// S: 12-23 11:47 to 13:26 KST no desk pass came to its end. Each was killed at 120 s and left no report.
// C: it asked every new spot for a receipt over ssh, one after another, and waited; each start cost a second or more with no limit on all of them;
//    and a second pass broke the lock of the first after 30 s, so both went over the same jobs.
// Q: does a pass end itself in time with a report, does the next one go on, and does one slow host or one second pass hold nothing up?
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { dispatchOnce, fileDeskStore, submit } from '../../../kit/gate-desk/index.js';
import { deskRoot } from '../../../kit/gate-desk/paths.js';
import { liveDeskStore, liveDispatch, loadJobKinds, onePass } from '../../../kit/gate-desk/live.js';
import { receiptProbePolicy, runProbe, spotReceiptReady, spotReceiptRoom } from '../../../kit/host-readiness/receipt-roundtrip.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const now = Date.parse('2026-12-23T04:20:00Z'); // not-policy: fixture
const repo = resolve(import.meta.dir, '../../../..');
const sha = (n: number) => n.toString(16).padStart(40, 'a'); // not-policy: length of a commit id

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESK-PASS-ENDS-IN-TIME', title: 'A desk pass ends itself in time with a report, and the next one goes on where it stopped',
  async run(ctx) {
    try {
      const kinds = loadJobKinds(), limit = kinds.desk.passSecMax!, end = limit + kinds.desk.placeSec!, each = 3; // not-policy: seconds of one start, as measured under load

      // C1 more work than one pass has time for: it stops starting, says how many it left, and the next pass starts others
      const store = fileDeskStore(join(ctx.universeRoot, 'long'), () => now), hosts = Array.from({ length: 40 }, (_, i) => ({ host: `sim-${i}`, free: 1 })); // not-policy: fixture
      for (let i = 0; i < 40; i++) submit(store, kinds, { by: 'land-train', kind: 'cheap-check', params: { pr: String(1000 + i), head: sha(i), main: sha(99) } }, now + i); // not-policy: fixture
      let clock = now; const started: string[] = [], passes: { seconds: number; started: number; left: number; why: string[] }[] = [];
      const pass = (spentBefore = 0) => {
        const at = clock; clock += spentBefore * 1000;
        const r = dispatchOnce(store, kinds, { nowMs: at, clockMs: () => clock, passStartedMs: at, runnerHost: 'sim-hq', alive: () => true, kill() {}, loadPerCore: () => 0,
          room: () => hosts, laneCap: () => 40, registryHosts: () => new Set(hosts.map(h => h.host)), launch: job => { clock += each * 1000; started.push(job.key); return process.pid; } });
        passes.push({ seconds: (clock - at) / 1000, started: r.launched.length, left: r.left ?? 0, why: [...new Set(Object.values(r.stalled ?? {}).map(s => s.why))] });
        for (const { key } of r.launched) { const j = store.read(key)!; store.write({ ...j, status: 'done', result: { rc: 0 }, endedAt: new Date(clock).toISOString() }); } // they ended before the next pass
        clock += 60_000; // not-policy: the next pass
      };
      pass(); pass();
      // E1 a pass whose reads took its time and the time kept for starts (DESK-PLACES-EVERY-PASS) starts nothing, and names time as the cause, not missing room
      const more = submit(store, kinds, { by: 'land-train', kind: 'cheap-check', params: { pr: '7', head: sha(7000), main: sha(99) } }, now).job; // not-policy: fixture
      hosts.push({ host: 'sim-new', free: 1 });
      pass(end); pass();
      ctx.recorder.event('desk.passes', { limit, passes });
      assert.ok(passes[0]!.seconds >= limit && passes[0]!.seconds < limit + each, `first pass took ${passes[0]!.seconds} s`);
      assert.equal(passes[0]!.started + passes[0]!.left, 40);
      assert.ok(passes[1]!.started > 0 && new Set(started).size === started.length, JSON.stringify(passes));
      assert.deepEqual([passes[2]!.started, passes[2]!.left > 0, passes[2]!.why], [0, true, ['pass time is up']]);
      assert.ok(started.includes(more.key));

      // E2 a pass that is over asks no run for its result, asks no spot and reads no room: it only reports
      const spent = fileDeskStore(join(ctx.universeRoot, 'late'), () => now), asked: string[] = [];
      for (const n of [1, 2]) { const { job } = submit(spent, kinds, { by: 'land-train', kind: 'cheap-check', params: { pr: String(n), head: sha(n), main: sha(99) } }, now); // not-policy: fixture
        spent.write({ ...job, status: 'running', host: 'sim-0', startedAt: new Date(now).toISOString(), remoteRun: { id: `run-${n}` } } as typeof job); }
      submit(spent, kinds, { by: 'land-train', kind: 'cheap-check', params: { pr: '3', head: sha(3), main: sha(99) } }, now);
      const over = (seconds: number) => dispatchOnce(spent, kinds, { nowMs: now, clockMs: () => now + seconds * 1000, passStartedMs: now, runnerHost: 'sim-hq', alive: () => false, kill() {}, loadPerCore: () => 0,
        poll: j => { asked.push(`collect ${j.params.pr}`); return process.pid; }, room: lane => { asked.push(`room ${lane}`); return []; }, prHeads: () => { asked.push('heads'); return null; }, launch: () => process.pid });
      const spentAll = over(end), afterEnd = asked.length; over(0);
      ctx.recorder.event('desk.pass-over', { afterEnd, left: spentAll.left, running: spentAll.running, inTime: asked });
      assert.deepEqual([afterEnd, spentAll.left, spentAll.running, asked.filter(a => a.startsWith('collect')).length], [0, 1, 2, 2]);

      // C2 while one pass runs, a second one ends at once and starts nothing, also when it asks from another process
      const root = join(ctx.universeRoot, 'two'), lock = join(deskRoot(root), 'locks', 'one-pass.lock');
      submit(liveDeskStore(root), kinds, { by: 'land-train', kind: 'cheap-check', params: { pr: '8', head: sha(8), main: sha(99) } }, now);
      let launches = 0;
      const second = () => liveDispatch(root, now, { room: () => [{ host: 'sim-a', free: 1 }], launch: () => { launches++; return process.pid; } });
      const during = onePass(root, () => second());
      assert.deepEqual([during?.skipped, launches], ['another pass is running', 0]);
      // E3 a pass killed in the middle leaves nothing behind: its lock goes with it. Three that come at that moment: one runs, two end
      const holder = `const { tryAdvisoryFileLock } = await import(${JSON.stringify(join(repo, 'src/storage/advisory-file-lock.ts'))}); console.log(tryAdvisoryFileLock(${JSON.stringify(lock)}) ? 'held' : 'busy'); await Bun.sleep(600_000);`;
      const hold = () => { const p = Bun.spawn(['bun', '-e', holder], { stdout: 'pipe', stderr: 'ignore' }); return { p, said: p.stdout.getReader().read().then(r => new TextDecoder().decode(r.value).trim()) }; };
      const first = hold(); assert.equal(await first.said, 'held');
      const whileHeld = second().skipped;
      first.p.kill(9); await first.p.exited;
      const three = [hold(), hold(), hold()], said = (await Promise.all(three.map(t => t.said))).sort();
      for (const t of three) t.p.kill(9);
      await Promise.all(three.map(t => t.p.exited));
      ctx.recorder.event('desk.second-pass', { whileHeld, three: said });
      assert.deepEqual([whileHeld, said], ['another pass is running', ['busy', 'busy', 'held']]);
      // E4 a pass that fails gives the place back, and so does one whose started work still runs
      assert.throws(() => onePass(root, () => { throw new Error('sim'); }));
      const child = onePass(root, () => spawn('sleep', ['600'], { detached: true, stdio: 'ignore' }))!;
      try { assert.equal(second().skipped, undefined); } finally { child.kill('SIGKILL'); }

      // C3 nine new spots: the pass begins one probe for each and waits for none; the next pass begins none again; a spot is in the room once its receipt is back
      const probes = join(ctx.universeRoot, 'spots'), begun: string[] = [];
      const facts = new Map(Array.from({ length: 9 }, (_, i) => [`spot-${i}`, { host: `spot-${i}`, preemptible: true, tags: ['billing:spot'], registryHealthRevision: 1, roles: ['gate'], paid: true,
        paidApproved: true, hq: false, health: 'healthy', priority: 0, ncpu: null, note: null, source: 'ledger' } as HostFact])); // not-policy: fixture
      const never = () => { throw new Error('the pass asked a spot itself'); };
      const room = (at: number, start: (job: { key: string }) => unknown = job => begun.push(job.key)) => spotReceiptRoom([...facts.keys()].map(host => ({ host, free: 1 })), facts, probes, at,
        (r, f, t) => spotReceiptReady(r, f, t, { start, execPregateLight: never }, sha(1))).map(h => h.host);
      assert.deepEqual([room(now), begun.length, room(now + 1000), begun.length], [[], 9, [], 9]);
      const desk = liveDeskStore(probes), answer = (key: string, verdict: string) => {
        const job = desk.read(key)!, receiptPath = join(probes, `${key}.json`);
        writeFileSync(receiptPath, JSON.stringify({ key, attempt: job.attempt, rc: 0, head: job.params.head, main: job.params.main, verdict, failures: [] }));
        desk.write({ ...job, status: 'done', updatedAt: new Date(now + 2000).toISOString(), result: { rc: 0, receiptPath } } as typeof job);
      };
      answer(begun[0]!, 'GREEN'); answer(begun[1]!, 'RED');
      const { timeout, retry } = receiptProbePolicy(), ready = room(now + 3000), late = room(now + timeout + 1);
      // E5 the others never answered: they stay out, and are asked again after the retry time, also when the first process could not be started
      const again = begun.length; room(now + timeout + retry + 2, () => { throw new Error('no process'); });
      const attempts = desk.open().filter(j => j.kind === 'receipt-probe').map(j => j.attempt);
      ctx.recorder.event('desk.probes', { ready, late, again, attempts });
      assert.deepEqual([ready.length, late, again, attempts], [1, ready, 9, Array.from({ length: 7 }, () => 2)]);

      // E6 the probe's own process reads until the receipt is back: one start, two empty reads, then the answer
      let reads = 0; const key = desk.open().find(j => j.kind === 'receipt-probe')!.key;
      const done = await runProbe(probes, key, 2, { execPregateLight: (() => ++reads < 3 ? { kind: 'pending', why: 'not back yet' } : { rc: 0, why: 'ok' }) as never }, 1);
      ctx.recorder.event('desk.probe-process', { reads, status: done?.status });
      assert.deepEqual([reads, done?.status, JSON.parse(readFileSync(join(deskRoot(probes), 'jobs', `${key}.json`), 'utf8')).status], [3, 'done', 'done']);

      // C5 one pass carries the time it began: a probe that came back after that counts now, and nobody asks a second time (the old rule asked again
      // and the spot stayed out). E7 while the next proof runs, a spot whose last one was GREEN keeps its seats; not past one more proof time, and not
      // after a RED one. E8 a new life of the machine (its health changed) needs a new proof at once.
      const { age } = receiptProbePolicy(), before = begun.length, oldPass = room(now), askedAgain = begun.length - before;
      const attemptOf = () => desk.list().find(j => j.key === begun[0])!.attempt;
      const beforeRenewal = attemptOf(), renewing = room(now + 2000 + age), renewal = attemptOf(), tooLong = room(now + 2000 + 2 * age + 1);
      answer(begun[0]!, 'RED');
      const afterRed = room(now + 3000);
      answer(begun[0]!, 'GREEN');
      facts.set('spot-0', { ...facts.get('spot-0')!, registryHealthRevision: 2 } as HostFact);
      const newLife = room(now + 3000);
      ctx.recorder.event('desk.proof-kept', { oldPass, askedAgain, renewing, renewal: renewal - beforeRenewal, tooLong, afterRed, newLife });
      assert.deepEqual([oldPass, askedAgain, renewing, renewal - beforeRenewal, tooLong, afterRed, newLife], [ready, 0, ready, 1, [], [], []]);

      // C4 the same way as at HQ, with nothing put in its place but ssh (six seconds an answer) and the home folder: the desk's own process asks two new
      // spots, waits for neither, and lets in the one whose own check came back; the one that refuses stays out
      const home = join(ctx.universeRoot, 'home'), bin = join(home, 'fake'), log = join(home, 'ssh.log'), hq = join(home, 'elanous-hq/repo.git');
      mkdirSync(bin, { recursive: true }); mkdirSync(hq, { recursive: true });
      writeFileSync(join(bin, 'ssh'), `#!/bin/sh\necho "$*" | grep -o 'sim-spot-[a-z]*' | head -1 >> '${log}'\nsleep 6\ncase "$*" in *sim-spot-off*) exit 255;; esac\nexec sh -s\n`, { mode: 0o755 });
      const state = join(home, 'state'), script = `const { spotReceiptRoom } = await import(${JSON.stringify(join(repo, 'src/kit/host-readiness/receipt-roundtrip.ts'))});
        const facts = new Map(['sim-spot-on', 'sim-spot-off'].map(host => [host, { ...${JSON.stringify(facts.get('spot-0'))}, host }]));
        const ask = () => { const t = performance.now(), hosts = spotReceiptRoom([...facts.keys()].map(host => ({ host, free: 1 })), facts, ${JSON.stringify(state)}, Date.now()).map(h => h.host); return { ms: Math.round(performance.now() - t), hosts }; };
        const first = ask(); let last = first; for (let i = 0; i < 75 && !last.hosts.length; i++) { await Bun.sleep(1000); last = ask(); }
        console.log(JSON.stringify({ first, last }));`;
      const git = (...args: string[]) => { const r = spawnSync('git', ['-C', hq, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', ...args], { encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
      git('init', '-q'); git('commit', '-q', '--allow-empty', '-m', 'sim'); git('update-ref', 'refs/remotes/origin/main', 'HEAD');
      // The one who asks is a program of its own, not `eln` (12-23: the stage graph's node.ts was started as `node.ts job run receipt-probe-…`, and no spot was ever asked)
      const asker = join(home, 'node.ts'); writeFileSync(asker, script);
      const real = Bun.spawn(['bun', asker], { cwd: repo, stdout: 'pipe', stderr: 'pipe', env: { ...process.env, HOME: home, PATH: `${bin}:${process.env.PATH}`, ELANOUS_STATE_DIR: state, ELANOUS_STATE_DIR_SOURCE: 'explicit' } });
      const told = await new Response(real.stdout).text(), err = await new Response(real.stderr).text();
      const jobs = liveDeskStore(state).list().map(j => [j.host, j.status, j.attempt, j.result?.why ?? null]);
      const asks = readFileSync(log, 'utf8').trim().split('\n');
      ctx.recorder.event('desk.own-process', { told: told.trim(), jobs, asks: asks.length });
      const { first: begin, last } = JSON.parse(told.trim().split('\n').at(-1) || (() => { throw new Error(err); })());
      assert.deepEqual([begin.hosts, begin.ms < 6000, last.hosts], [[], true, ['sim-spot-on']], [told, JSON.stringify(jobs), asks.length, ...readFileSync(join(deskRoot(state), 'events.jsonl'), 'utf8').split('\n').slice(-14).map(l => l.slice(-280)), err.slice(-300)].join('\n'));
      assert.ok(new Set(asks).size === 2, asks.join());
      return { ok: true };
    } catch (e) { return simWorldFailure(e instanceof Error ? e.stack ?? e.message : String(e)); }
  },
}];
