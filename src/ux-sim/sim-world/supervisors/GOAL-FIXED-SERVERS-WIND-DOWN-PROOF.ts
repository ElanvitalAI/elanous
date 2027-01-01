// FIXED-SERVERS-WIND-DOWN · test universe: the real wind-down pass, fleet file, host registry and operating values over a synthetic cloud.
// S: 12-23 nine fixed servers run and five are wanted. C: turning the count down must not power off four at once, cut a running check,
//    or lose files that exist only on a server. Q: does the count fall one server at a time, and go back up when checks wait again?
import assert from 'node:assert/strict';
import { inspect } from 'node:util';
import { join } from 'node:path';
import { mkdirSync, writeFileSync, unlinkSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { setOpsValue } from '../../../kit/ops-values/door.js';
import { resourceFacts } from '../../../kit/resource-facts/facts.js';
import { windDownDoors } from '../../../res-graphs/machine-live.js';
import { askOnlyHere, readOnlyHere, windDown } from '../../../res-graphs/wind-down.js';
import { editFactsPolicy, emptyFleet, loadFleet, saveFleet } from '../../../res-graphs/spot-workers.js';
import { writeHost } from '../../../resource-ledger/host-registry.js';
import { resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { spotWorld } from '../fleet/guardian-spot-workers.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const MIN = 60_000; // not-policy: a minute in ms
const FIXED = 9, TARGET = 5, PASS = 5, HOUR = 60; // not-policy: the servers of 12-23, the wanted count, minutes between passes
const name = (n: number) => `server-${n}`;

async function world(root: string, target: number, ordered = 6) {
  mkdirSync(root, { recursive: true });
  const ledgerPath = resourceLedgerPath(root), policyFile = join(root, 'facts.json'), asked: string[] = [], cloud: Record<string, string> = {}, aws: string[] = [];
  const w = spotWorld(root, { now: new Date(), worldLedgerPath: ledgerPath, placedBatches: () => ({}) }), d = w.deps(), start = Date.now();
  const s = { queue: 4 as number | null, busy: new Set<string>(), files: {} as Record<string, string>, onSpots: true };
  d.askOp = key => { asked.push(key); };
  d.stageSlots = () => ({ at: d.now.toISOString(), stages: { test: s.queue === null ? { blocked: 'no-signal' } : { queueDepth: s.queue }, 'cheap-check': { queueDepth: 0 } } });
  d.deskJobs = () => [...[...s.busy].map(host => ({ status: 'running', host })), ...(s.onSpots ? [{ status: 'done', host: 'spot-1', endedAt: d.now.toISOString() }] : [])] as never;
  d.resAsync = async () => ({ status: 0, stdout: '0.1 0.1 0.1 1/9 1\n8\n', stderr: '' });
  d.readiness = { policyFile, ssh: async host => ({ status: 0, stdout: (s.files[host] ?? '') + 'SEARCHED\n', stderr: '', startMs: 0, endMs: 0 }) };
  const offer = [...d.policy.replaceOffers, ...d.policy.offers].find(o => o.market === 'on-demand' && o.provider === 'aws')!, at = d.now.toISOString();
  const names = Array.from({ length: FIXED }, (_, i) => name(i + 1));
  saveFleet(d, { ...emptyFleet(), workers: names.map(host => ({ ...offer, offerId: offer.id, host, instanceId: 'i-' + host, publicIp: null, tailnetIp: null,
    hourlyUsd: 1, state: 'ready' as const, launchedAt: at, stateAt: at, fixed: true })) });
  for (const host of [...names, 'spot-1']) {
    const n = names.indexOf(host) + 1;
    assert.equal(writeHost({ host, op: 'add', kind: 'vm', health: 'ready', by: 'loop:guardian', reason: 'sim', addTags: ['role:gate', n ? 'billing:ondemand' : 'billing:spot'],
      ...(n && n <= ordered ? { capacity: { wind_down_order: n } } : {}) }, { ledgerPath }).result, 'applied', "check writeHost({ host, op: 'add', kind: 'vm', health: 'ready', by: 'loop:guardian', reason: 'sim', addTags: ['role:gate', n ? 'billing:ondemand' : 'billing:spot'], ...(n && n <= ordered ? { capacity: { wind_down_order: n } } : {}) }, { ledgerPath }).result");
    cloud['i-' + host] = 'running';
  }
  editFactsPolicy(policyFile, rows => { for (const host of names) rows[host] = { paid: true, paidApproved: true, roles: ['gate'] }; rows['spot-1'] = { paid: true, paidApproved: true, preemptible: true, roles: ['gate'] }; });
  if (target) assert.equal((await setOpsValue({ key: 'machine-lifecycle.yaml#wind_down_to', value: target, by: 'OP', why: 'SimKit' }, { stateRoot: root })).ok, true, "check (await setOpsValue({ key: 'machine-lifecycle.yaml#wind_down_to', value: target, by: 'OP', why: 'SimKit' }, { stateRoot: root })).ok");
  const run = async (_bin: string, ...args: string[]) => {
    const id = args[args.indexOf('--instance-ids') + 1]!; aws.push(`${args[1]} ${args[1] === 'wait' ? args[2] : id}`);
    if (args[1] === 'stop-instances') {
      assert.ok(!s.busy.has(id.slice(2)), "check !s.busy.has(id.slice(2))" + ': ' + String('powered off while busy'));
      cloud[id] = 'stopped';
    }
    return JSON.stringify(args[1] === 'describe-instance-types' ? { InstanceTypes: [{ InstanceStorageSupported: false }] }
      : { Reservations: [{ Instances: [{ InstanceId: id, State: { Name: cloud[id] }, InstanceType: 't', BlockDeviceMappings: [{ Ebs: {} }], Tags: [{ Key: 'elanous-host', Value: id.slice(2) }] }] }] });
  };
  const hosts = () => resourceFacts({ ledgerPath, policyFile, fresh: true }).hosts;
  const closed = () => names.filter(h => { const f = hosts().find(x => x.host === h); return !f || f.registryHealth !== 'ready'; });
  let minute = 0;
  return { s, w, asked, aws, hosts, d,
    off: () => names.filter(h => cloud['i-' + h] === 'stopped'), closed,
    /** Passes every five minutes · returns the most servers that newly left work in one pass. */
    async pass(minutes: number) {
      let most = 0;
      for (const end = minute + minutes; minute < end;) {
        minute += PASS; d.now = new Date(start + minute * MIN);
        const before = closed().length;
        await windDown(root, d, hosts(), [], windDownDoors(d, run));
        most = Math.max(most, closed().length - before);
        // One server at most is closed without being off yet.
        assert.ok(closed().length - names.filter(h => cloud['i-' + h] === 'stopped').length <= 1, "check closed().length - names.filter(h => cloud['i-' + h] === 'stopped').length <= 1" + ': ' + String('more than one server leaving at once'));
      }
      return most;
    },
    fleet: () => loadFleet(d.root).workers };
}

/** The search itself, on real repositories in a home of its own (12-23: 1,700 checkouts, a bare repository, folders inside /tmp). */
function searchFinds(root: string): { repositories: string[]; files: string[] } {
  const home = join(root, 'home'), env = { ...process.env, HOME: home, GIT_CONFIG_GLOBAL: '/dev/null', GIT_AUTHOR_NAME: 'a', GIT_AUTHOR_EMAIL: 'a@a', GIT_COMMITTER_NAME: 'a', GIT_COMMITTER_EMAIL: 'a@a' };
  const git = (cwd: string, ...args: string[]) => { const r = spawnSync('git', ['-C', cwd, ...args], { env, encoding: 'utf8' }); assert.equal(r.status, 0, "check r.status" + ': ' + String(`git ${args.join(' ')}: ${r.stderr}`)); };
  mkdirSync(join(home, 'origin'), { recursive: true });
  git(join(home, 'origin'), 'init', '-q', '-b', 'main'); git(join(home, 'origin'), 'commit', '-q', '--allow-empty', '-m', 'base');
  git(join(home, 'origin'), 'remote', 'add', 'origin', '.'); git(join(home, 'origin'), 'fetch', '-q', 'origin');
  const clone = (at: string, ...more: string[]) => git(home, 'clone', '-q', ...more, join(home, 'origin'), join(home, at));
  clone('clean'); clone('work/a/deep/edited'); clone('work/committed'); clone('bare.git', '--mirror'); clone('node_modules/not-asked');
  writeFileSync(join(home, 'work/a/deep/edited/new.txt'), 'x'); writeFileSync(join(home, 'node_modules/not-asked/new.txt'), 'x');
  writeFileSync(join(home, 'outside.txt'), 'only here');
  git(join(home, 'work/committed'), 'commit', '-q', '--allow-empty', '-m', 'mine');
  git(join(home, 'work/committed'), 'push', '-q', join(home, 'bare.git'), 'HEAD:refs/heads/mine');
  git(join(home, 'clean'), 'worktree', 'add', '-q', '-b', 'side', join(home, 'clean/.trees/side')); writeFileSync(join(home, 'clean/.trees/side/new.txt'), 'x');
  const script = askOnlyHere('2026-12-23T13:00:00Z').replace(' /tmp /var/tmp /mnt /data /srv', '');
  const ask = () => readOnlyHere(spawnSync('bash', ['-c', script], { env, encoding: 'utf8' }));
  assert.equal(ask(), null, "check ask()" + ': ' + String('the first ask starts the search and has no answer'));
  let found = ask();
  for (let i = 0; !found && i < 200; i++) { spawnSync('sleep', ['0.1']); found = ask(); }
  assert.ok(found, "check found" + ': ' + String('the search never finished'));
  const relative = (f: string) => f.slice(f.lastIndexOf('/home/') + 6);
  return {
    repositories: found.filter(f => !f.startsWith('FILE ')).map(relative).sort(),
    files: found.filter(f => f.startsWith('FILE ')).map(relative).sort(),
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FIXED-SERVERS-WIND-DOWN-PROOF', title: 'Fixed servers go down one at a time, after their work, and come back when checks wait',
  async run(ctx) {
    const worlds: { w: { restoreEnv(): void } }[] = [];
    const make = async (id: string, target: number, ordered?: number) => { const x = await world(join(ctx.universeRoot, id), target, ordered); worlds.push(x); return x; };
    try {
      // C1 nine to five: one at a time, in the given order, and it stops at five
      const a = await make('nine', TARGET);
      const early = (await a.pass(HOUR - PASS), a.closed().length), most = await a.pass(4 * HOUR);
      const midway = a.off().length;
      await a.pass(16 * HOUR);
      assert.deepEqual({ early, most, off: a.off(), closed: a.closed().length }, { early: 0, most: 1, off: [1, 2, 3, 4].map(name), closed: FIXED - TARGET }, "check { early, most, off: a.off(), closed: a.closed().length }");
      assert.ok(midway > 0 && midway < FIXED - TARGET, "check midway > 0 && midway < FIXED - TARGET" + ': ' + String(`not gradual: ${midway} after five hours`));
      assert.deepEqual(a.fleet().filter(x => x.endedAt).map(x => x.why), Array(FIXED - TARGET).fill('powered off, disk kept'), "check a.fleet().filter(x => x.endedAt).map(x => x.why)");
      assert.ok(![...a.aws, ...a.w.calls].some(c => /terminate|delete/u.test(c)), "check ![...a.aws, ...a.w.calls].some(c => /terminate|delete/u.test(c))" + ': ' + String('something was deleted'));

      // C2 off by default, and a server without an order is never chosen
      const b = await make('default', 0), c = await make('no-order', TARGET, 0);
      await b.pass(6 * HOUR); await c.pass(6 * HOUR);
      assert.deepEqual([b.closed(), c.closed()], [[], []], "check [b.closed(), c.closed()]");

      // C3 a busy server is closed and never powered off; when checks wait again it goes back to work
      const e = await make('busy', TARGET); e.s.busy.add(name(1));
      await e.pass(5 * HOUR);
      assert.deepEqual([e.closed(), e.off()], [[name(1)], []], "check [e.closed(), e.off()]");
      e.s.queue = 75; await e.pass(PASS);
      assert.deepEqual([e.closed(), e.off()], [[], []], "check [e.closed(), e.off()]");

      // C4 files that exist only there: one message, still on, until a person has read the list
      const f = await make('files', TARGET); f.s.files[name(1)] = 'ONLY\tcommits\t/work/a\n';
      await f.pass(6 * HOUR);
      assert.deepEqual([f.asked, f.off(), f.closed()], [['wind-down:' + name(1)], [], [name(1)]], "check [f.asked, f.off(), f.closed()]");
      writeHost({ host: name(1), op: 'set', by: 'loop:guardian', reason: 'read', capacity: { wind_down_files_read: 1 } }, { ledgerPath: f.d.worldLedgerPath });
      await f.pass(PASS);
      assert.deepEqual(f.off(), [name(1)], "check f.off()");

      // Acknowledging an ordinary file is not a verified off-host copy.
      const ordinary = await make('ordinary-files', TARGET);
      ordinary.s.files[name(1)] = 'FILE\t9\t/tmp/note.txt\n';
      await ordinary.pass(6 * HOUR);
      assert.deepEqual([ordinary.asked, ordinary.off()], [['wind-down:' + name(1)], []], "check [ordinary.asked, ordinary.off()]");
      writeHost({ host: name(1), op: 'set', by: 'loop:guardian', reason: 'read', capacity: { wind_down_files_read: 1 } }, { ledgerPath: ordinary.d.worldLedgerPath });
      await ordinary.pass(PASS);
      assert.deepEqual(ordinary.off(), [], "check ordinary.off()");

      const unreadable = await make('unreadable-path', TARGET);
      unreadable.s.files[name(1)] = 'ERROR\tunreadable\t/home/user/private\n';
      await unreadable.pass(6 * HOUR);
      assert.deepEqual([unreadable.asked, unreadable.off()], [['wind-down:' + name(1)], []], "check [unreadable.asked, unreadable.off()]");
      writeHost({ host: name(1), op: 'set', by: 'loop:guardian', reason: 'read', capacity: { wind_down_files_read: 1 } }, { ledgerPath: unreadable.d.worldLedgerPath });
      await unreadable.pass(PASS);
      assert.deepEqual(unreadable.off(), [], "check unreadable.off()");

      // Exercise the real asynchronous search through windDown, including a retry in the same attempt.
      const real = await make('real-search', TARGET, 1);
      const home = join(ctx.universeRoot, 'real-search-home'); mkdirSync(home, { recursive: true });
      const env = { ...process.env, HOME: home, GIT_CONFIG_GLOBAL: '/dev/null', GIT_AUTHOR_NAME: 'a', GIT_AUTHOR_EMAIL: 'a@a', GIT_COMMITTER_NAME: 'a', GIT_COMMITTER_EMAIL: 'a@a' };
      const git = (...args: string[]) => { const r = spawnSync('git', args, { cwd: home, env, encoding: 'utf8' }); assert.equal(r.status, 0, "check r.status" + ': ' + String(r.stderr)); };
      // The remote is another computer: inside the searched home it would be a bare repository with commits that are only here.
      const remote = join(ctx.universeRoot, 'real-search-remote.git');
      git('init', '-q', '--bare', remote); git('clone', '-q', remote, 'checkout');
      writeFileSync(join(home, 'checkout', 'tracked.txt'), 'tracked');
      git('-C', 'checkout', 'add', 'tracked.txt'); git('-C', 'checkout', 'commit', '-q', '-m', 'initial'); git('-C', 'checkout', 'push', '-q', 'origin', 'HEAD');
      const note = join(home, 'note.txt'); writeFileSync(note, 'only here');
      real.d.readiness!.ssh = async (_host, command) => {
        const r = spawnSync('bash', ['-c', command.replace(' /tmp /var/tmp /mnt /data /srv', '')], { env, encoding: 'utf8' });
        return { status: r.status, stdout: r.stdout, stderr: r.stderr, startMs: 0, endMs: 0 };
      };
      for (let i = 0; i < 100 && !real.asked.length; i++) { await real.pass(PASS); await new Promise(resolve => setTimeout(resolve, 50)); }
      assert.deepEqual([real.asked, real.off()], [['wind-down:' + name(1)], []], "check [real.asked, real.off()]");
      unlinkSync(note);
      for (let i = 0; i < 100 && !real.off().length; i++) { await real.pass(PASS); await new Promise(resolve => setTimeout(resolve, 50)); }
      assert.deepEqual(real.off(), [name(1)], "check real.off()" + ': ' + String('removed file is re-searched and a clean remote checkout does not block power-off'));

      // C5 an unread line, or spots that did no checks: nobody leaves
      const g = await make('unread', TARGET), h = await make('no-spots', TARGET); g.s.queue = null; h.s.onSpots = false;
      await g.pass(6 * HOUR); await h.pass(6 * HOUR);
      assert.deepEqual([g.closed(), h.closed()], [[], []], "check [g.closed(), h.closed()]");

      // C6 the search: what is only here is named, a finished checkout and installed packages are not
      const found = searchFinds(join(ctx.universeRoot, 'search'));
      assert.deepEqual(found.repositories, ['bare.git (commits)', 'clean (changes)', 'clean/.trees/side (changes)', 'work/a/deep/edited (changes)', 'work/committed (commits)'], "check found.repositories");
      assert.ok(found.files.includes('outside.txt (9 bytes)'), "check found.files.includes('outside.txt (9 bytes)')" + ': ' + String(JSON.stringify(found.files)));
      assert.ok(!found.files.some(file => file.includes('node_modules/not-asked/')), "check !found.files.some(file => file.includes('node_modules/not-asked/'))" + ': ' + String(JSON.stringify(found.files)));
      ctx.recorder.event('machine.wind-down', { off: a.off(), afterFiveHours: midway });
      return { ok: true };
    } catch (error) {
      if (error instanceof assert.AssertionError) {
        // The kernel and receipt retain only the first line; escape embedded newlines in both values.
        const value = (v: unknown) => JSON.stringify(inspect(v, { depth: null, maxArrayLength: null, maxStringLength: null, breakLength: Infinity }));
        return simWorldFailure(`${error.message.split('\n')[0]}: expected ${value(error.expected)}, observed ${value(error.actual)}\n${String(error)}`);
      }
      return simWorldFailure(String(error));
    }
    finally { for (const x of worlds.reverse()) x.w.restoreEnv(); }
  },
}];
