import { atOnce } from '../fleet/guardian-spot-workers.js';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { Database } from 'bun:sqlite';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { observeMachine } from '../../../res-graphs/machine-live.js';
import { keepDoors } from '../../../res-graphs/spot-retire-guard.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import { closedRunsOf, emptyFleet, loadFleet, loadSpotPolicy, nodeGuard, nodeLaunch, nodeRetire, saveFleet, type SpotDeps } from '../../../res-graphs/spot-workers.js';
import { writeHost } from '../../../resource-ledger/host-registry.js';
import { readResourceLedger } from '../../../resource-ledger/resource-ledger.js';
import { foldWorld } from '../../../resource-ledger/world-registry.js';
import type { SimWorldScenario } from '../types.js';

export const HOST = 'spot-sim', NOW = new Date('2026-12-22T02:40:00Z');
export const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();

/** One spot through the real guard and retire nodes. Its guest runs the shipped check in bash, over a real repository. */
export async function world(run: (w: ReturnType<typeof build>) => Promise<void>) {
  const w = build();
  try { await run(w); } finally { rmSync(w.root, { recursive: true, force: true }); }
}
function build() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'spot-retire-'))), policy = atOnce(loadSpotPolicy());
  const home = join(root, 'home'), repo = join(home, 'repo'), tree = join(home, 'tree'), bin = join(root, 'bin'), ledger = join(root, 'world.jsonl');
  for (const p of [repo, bin]) mkdirSync(p, { recursive: true });
  git(root, 'init', '--bare', '-q', 'origin.git');
  git(repo, 'init', '-q', '-b', 'main'); writeFileSync(join(repo, 'a'), 'a'); git(repo, 'add', '-A'); git(repo, 'commit', '-qm', 'base');
  git(repo, 'remote', 'add', 'origin', join(root, 'origin.git')); git(repo, 'push', '-q', 'origin', 'main');
  git(repo, 'worktree', 'add', '-q', '-b', 'work', tree);
  git(home, 'init', '--bare', '-q', 'bare.git'); mkdirSync(join(home, 'dangling')); writeFileSync(join(home, 'dangling/.git'), 'gitdir: /nowhere');
  mkdirSync(join(home, 'nested')); git(root, 'clone', '-q', '--bare', 'origin.git', join(home, 'nested/.git'));
  git(root, 'clone', '-q', '--bare', 'origin.git', 'hq.git');
  const s = { tmp: '', ps: '', cut: false, cards: [] as string[], answer: undefined as string | undefined, terminated: 0, now: NOW, notices: [] as string[], registered: [] as string[] };
  writeHost({ host: HOST, op: 'add', kind: 'vm', by: 'loop:guardian', reason: 'sim', health: 'ready' }, { ledgerPath: ledger });
  const deps = { root, stateRoot: root, get now() { return s.now; }, askOp: (key: string, text: string) => { s.notices.push(key); s.cards.push(text); }, keepWork: keepDoors(() => join(root, 'hq.git'), () => s.now), policy, worldLedgerPath: ledger, meter() {}, facts: { register(host: string) { s.registered.push(host); }, retire() {} }, leases: () => [],
    deskJobs: () => [], placedBatches: () => ({}),
    readiness: { ssh: async (_host: string, script: string, _ms: number, input = '') => {
      assert.ok(Buffer.byteLength(script) < 131_072, 'Linux takes no longer command');
      if (s.cut) return { status: 255, stdout: '', stderr: 'no such host', startMs: 0, endMs: 0 };
      if (s.answer !== undefined) return { status: 0, stdout: s.answer, stderr: '', startMs: 0, endMs: 0 };
      writeFileSync(join(bin, 'ps'), `#!/bin/sh\ncat <<'ROWS'\n${s.ps}\nROWS\n`, { mode: 0o755 });
      const r = spawnSync('bash', ['-c', script], { encoding: 'utf8', input, maxBuffer: 1 << 26, env: { ...process.env, HOME: home, RETIRE_ROOTS: home, RETIRE_TMP: s.tmp, PATH: bin + delimiter + process.env.PATH } });
      return { status: r.status, stdout: r.stdout, stderr: r.stderr, startMs: 0, endMs: 0 };
    } },
    spotAsync: async (step: string) => { if (step === 'terminate') s.terminated++; return { status: 0, stdout: '{}', stderr: '' }; } } as unknown as SpotDeps;
  const dir = join(root, 'spot-workers');
  /** The door the three spots of 12-24 went through: a ready idle one goes to the machine lifecycle, which takes its network name away before it ends it. */
  const lifecycle = () => Object.assign(deps, { lifecycleIdle: async (host: string) => {
    const fact = { host, paid: true, paidApproved: true, preemptible: true, hq: false, roles: ['test'], health: 'healthy', priority: 1, ncpu: 8, note: null, source: 'ledger', registryHealth: 'ready' } as unknown as HostFact;
    await observeMachine(root, fact, { measuredAt: s.now.toISOString(), outcome: 'idle' }, deps, {
      network: async () => ({ lookup: async () => ({ id: 'd', name: host + '.test', addresses: ['100.0.0.9'] }), remove: async () => { s.cut = true; }, rename: async () => {} }),
      hosts: () => [fact], run: async () => '{}', inventory: async () => ({ providers: [], hosts: [] }) } as never);
  } });
  const put = (state: 'ready' | 'draining') => saveFleet(deps, { ...emptyFleet(), workers: [{ host: HOST, offerId: policy.offers.find(o => o.market === 'spot' && o.provider === 'gcp')!.id, provider: 'gcp',
    market: 'spot', region: 'r', zone: 'z', type: 't', instanceId: 'i-sim', publicIp: null, tailnetIp: '100.0.0.9', hourlyUsd: 0.1, state, stage: 'test',
    launchedAt: '2026-12-21T13:00:00.000Z', stateAt: '2026-12-21T13:30:00.000Z', ...(state === 'draining' ? { burstDraining: true, parkJobs: [] } : {}) } as never] });
  /** Guard, then retire exactly what the guard allowed. */
  const tick = async (plan: object[], factAt = s.now.toISOString(), more: object = {}) => {
    writeFileSync(join(dir, 'facts.json'), JSON.stringify({ at: factAt, autoscale: null, monthSpendUsd: 0, load: { [HOST]: 0 }, leases: [], placed: {}, desk: {}, runRateUsd: 0,
      hoursLeft: 400, spotMonthUsd: 0, demand: { stageLocal: true, measuredStages: ['test', 'impl'], plan, fleetWant: 0, extra: 0, why: 'sim' }, ...more }));
    nodeGuard(deps);
    const allowed = JSON.parse(readFileSync(join(dir, 'candidates.json'), 'utf8')).candidates.find((c: { action: string; allowed: boolean }) => c.action === 'retire' && c.allowed);
    if (!allowed) return null;
    writeFileSync(join(dir, 'decision.json'), JSON.stringify({ choice: 'retire', host: HOST, decidedBy: 'rule', why: allowed.why }));
    return nodeRetire(deps);
  };
  const why = () => readFileSync(join(dir, 'events.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l)).filter(e => e.kind === 'drain-held').at(-1)?.why;
  const registry = () => foldWorld(readResourceLedger(ledger), new Date()).actors.find(a => a.host === HOST)?.meta?.registryState;
  /** what HQ holds of this machine, by the name of what it was */
  const kept = () => git(join(root, 'hq.git'), 'for-each-ref', '--format=%(objectname) %(refname)', 'refs/op-keep/spot').split('\n').filter(Boolean);
  return { root, repo, tree, s, dir, put, tick, why, registry, lifecycle, kept, home, deps, ledger, row: () => loadFleet(root).workers[0]! };
}
/** The work repository at its place on a server, commits in it that nothing names, and the last row about them. */
function looseWorld(w: ReturnType<typeof build>) {
  mkdirSync(join(w.home, 'elanous-hq')); symlinkSync(join(w.repo, '.git'), join(w.home, 'elanous-hq/repo.git'));
  const commit = (name: string, files: Record<string, string>, on = 'main') => {
    const at = join(w.root, `loose-${name}`); git(w.repo, 'worktree', 'add', '-q', '--detach', at, on);
    for (const [file, text] of Object.entries(files)) { mkdirSync(dirname(join(at, file)), { recursive: true }); writeFileSync(join(at, file), text); }
    git(at, 'add', '-fA'); git(at, 'commit', '-qm', name);
    const id = git(at, 'rev-parse', 'HEAD'); git(w.repo, 'worktree', 'remove', '--force', at); return id;
  };
  const last = () => readFileSync(join(w.dir, 'events.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l)).filter(e => e.kind.startsWith('loose-commits')).at(-1);
  return { commit, last };
}
export const NONE = [{ stage: 'impl', forecast: 0, servable: 0, workers: 0 }];

export const retireScenes: Record<string, () => Promise<void>> = {
  'a missing borrowed ref does not hide readable work in another repository': () => world(async w => {
    w.put('draining');
    const borrowed = join(w.home, 'borrowed');
    git(w.root, 'clone', '-q', '--shared', w.repo, borrowed);
    git(borrowed, 'repack', '-a', '-d');
    writeFileSync(join(borrowed, 'also-work'), 'readable here');
    git(borrowed, 'add', 'also-work'); git(borrowed, 'commit', '-qm', 'also here');
    const readable = git(borrowed, 'rev-parse', 'HEAD');
    writeFileSync(join(w.repo, 'new-work'), 'must reach HQ');
    git(w.repo, 'add', 'new-work'); git(w.repo, 'commit', '-qm', 'only here');
    const sha = git(w.repo, 'rev-parse', 'HEAD');
    mkdirSync(join(borrowed, '.git/refs/heads'), { recursive: true });
    writeFileSync(join(borrowed, '.git/refs/heads/missing'), sha + '\n');
    rmSync(join(borrowed, '.git/objects/info/alternates'));
    assert.equal((await w.tick(NONE))?.outcome, 'ok');
    assert.equal(git(join(w.root, 'hq.git'), 'cat-file', '-t', sha), 'commit');
    assert.equal(git(join(w.root, 'hq.git'), 'cat-file', '-t', readable), 'commit');
  }),
  'busy HQ and no relay seats do not keep an idle spot': () => world(async w => {
    const plan = [{ stage: 'impl', forecast: 3752, servable: 0, workers: 0, reason: 'Relay capacity', hqOverloaded: true }];
    w.put('ready');
    assert.equal((await w.tick(plan))?.outcome, 'ok');
    assert.equal(w.s.terminated, 1);
  }),
  'no demand still retires, and the registry changes in the same action': () => world(async w => {
    w.put('draining');
    assert.equal(w.registry(), 'active');
    assert.equal((await w.tick(NONE))?.outcome, 'ok');
    assert.deepEqual([w.s.terminated, w.row().state, w.registry()], [1, 'retired', 'retired']);
  }),
  'work started over ssh keeps the machine until it ends': () => world(async w => {
    w.put('draining'); w.s.ps = '10 1 900 sshd\n11 10 900 bash\n12 11 900 bun';
    assert.equal((await w.tick(NONE))?.outcome, 'fail');
    assert.deepEqual([w.s.terminated, w.registry()], [0, 'active']);
    assert.match(w.why(), /outside the ledgers: bash, bun/);
    w.s.ps = '10 1 900 sshd';
    assert.equal((await w.tick(NONE))?.outcome, 'ok');
    assert.equal(w.s.terminated, 1);
  }),
  // 12-29: six spots were told to leave and stayed 12 hours; three were kept by processes that cut-off tests had left 35 to 110 hours before.
  'what a cut-off test left running does not keep the machine, and its files still reach HQ': () => world(async w => {
    // A real process with its folder in the work tree: it waits for a line that never comes, and is ended below.
    const script = join(w.root, 'cut-off.sh'); writeFileSync(script, 'read -r _\n');
    const left = spawn('bash', [script, '--key=made-up-1', 'made-up-2', 'made up 3.ts'], { cwd: w.tree, stdio: ['pipe', 'ignore', 'ignore'] });
    try {
      w.put('draining');
      writeFileSync(join(w.tree, 'commit'), 'the only copy'); git(w.tree, 'add', '-A'); git(w.tree, 'commit', '-qm', 'the only copy');
      const only = git(w.tree, 'rev-parse', 'HEAD'), h = 3600, limit = w.deps.policy.retireCheck.leftoverH * h;
      let hour = 0;
      const held = async (ps: string, why: RegExp) => {
        w.s.ps = ps; w.s.now = new Date(+NOW + hour++ * 61 * 60_000);
        assert.equal((await w.tick(NONE))?.outcome, 'fail', ps); assert.equal(w.s.terminated, 0); assert.match(w.why(), why);
      };
      await held(`${left.pid} 1 ${limit - 1} bun`, /outside the ledgers: bun/);                                   // not old enough
      await held(`${left.pid} 1 ${limit + h} bun\n7 ${left.pid} 30 sh`, /outside the ledgers: bun/);               // it still starts things
      await held(`5 1 ${limit * 2} sshd\n${left.pid} 5 ${limit + h} bun`, /outside the ledgers: bun/);             // somebody's login
      await held(`${left.pid} 99 ${limit + h} bun`, /outside the ledgers: bun/);                                   // whose child it is could not be read
      w.s.ps = `5 1 ${limit * 2} sshd\n${left.pid} 1 ${limit + h} bun`; w.s.now = new Date(+NOW + hour * 61 * 60_000);
      assert.equal((await w.tick(NONE))?.outcome, 'ok');
      assert.equal(w.s.terminated, 1);
      assert.ok(w.kept().some(l => l.startsWith(only)), 'its commits are at HQ');
      const events = readFileSync(join(w.dir, 'events.jsonl'), 'utf8'), named = process.platform === 'linux' ? 'cut-off.sh, ' : ''; // elsewhere there is no /proc to read
      assert.ok(events.includes(`"kind":"leftover-not-work","host":"${HOST}","processes":["bun 1 (${named}oldest ${limit / h + 1} h)"]`), events);
      assert.ok(!events.includes('made-up') && !events.includes('made up'), 'what the program was given stays there');
    } finally { left.kill('SIGKILL'); }
  }),
  // 12-30: two apps a cut-off scene had started, 7 hours old, kept a leaving spot for 8 hours and would have for 24.
  'a program forgotten in a test folder is ended after an hour, never while a check runs and never outside such a folder': () => world(async w => {
    const test = join(w.tree, '.elanous-test/run/.universe/app'), plain = join(w.tree, 'app'), hour = 3600;
    mkdirSync(test, { recursive: true }); mkdirSync(plain, { recursive: true });
    writeFileSync(join(test, 'made'), 'by the scene');
    const start = (cwd: string, script = 'read -r _') => spawn('bash', ['-c', `${script}; :`], { cwd, stdio: ['pipe', 'ignore', 'ignore'] });
    const app = start(test), stubborn = start(test, "trap '' TERM; read -r _"), work = start(plain), check = start(test);
    const up = (p: { exitCode: number | null; signalCode: string | null }) => p.exitCode === null && p.signalCode === null;
    let round = 0;
    const tick = async (ps: string) => { w.s.ps = ps; w.s.now = new Date(+NOW + round++ * 61 * 60_000); return (await w.tick(NONE))?.outcome; };
    try {
      w.put('draining');
      if (process.platform !== 'linux') return; // there is no /proc to read, so nothing is ever called forgotten
      const old = [app, stubborn].map(p => `${p.pid} 1 ${hour + 5} bun`).join('\n');
      for (const [why, ps] of [
        ['not an hour old', `${app.pid} 1 ${hour - 5} bun`], ['still starts things', `${app.pid} 1 ${hour + 5} bun\n7 ${app.pid} 30 sh`],
        ['outside a test folder', `${old}\n${work.pid} 1 ${hour * 5} bun`], ['a login holds it', `5 1 ${hour * 9} sshd\n${app.pid} 5 ${hour + 5} bun`],
        ['a check stands beside it', `${old}\n${check.pid} 1 10 bun`], ['a check runs over ssh', `${old}\n5 1 ${hour * 9} sshd\n8 5 90 bun`],
      ] as const) {
        assert.equal(await tick(ps), 'fail', why); assert.match(w.why(), /outside the ledgers: bun/, why);
        assert.ok([app, stubborn, work, check].every(up), `${why}: nothing is ended`);
      }
      assert.equal(await tick(old), 'ok');
      await Bun.sleep(200); // wait-reason: the exit of a child that was just ended reaches this process
      assert.deepEqual([up(app), up(stubborn), up(work), up(check), w.s.terminated], [false, false, true, true, 1]);
      const events = readFileSync(join(w.dir, 'events.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l));
      assert.deepEqual(events.find(e => e.kind === 'forgotten-test-program-ended')?.processes.sort(), [`${app.pid} TERM`, `${stubborn.pid} KILL`].sort());
      assert.equal(readFileSync(join(test, 'made'), 'utf8'), 'by the scene');
    } finally { for (const p of [app, stubborn, work, check]) p.kill('SIGKILL'); }
  }),
  // 12-31: two test commands of a run HQ had closed 14 hours before stood in its work folder and kept a leaving server.
  'a program in the work folder of a run HQ has closed keeps no server after an hour, and each doubt keeps it': () => world(async w => {
    if (process.platform !== 'linux') return; // there is no /proc to read
    const folder = (id: string) => { const p = join(w.home, 'fleet-work', id, 'tree'); mkdirSync(join(w.home, 'fleet-work', id), { recursive: true }); git(w.repo, 'worktree', 'add', '-q', '-b', id, p); return p; };
    const start = (cwd: string) => spawn('bash', ['-c', 'read -r _; :'], { cwd, stdio: ['pipe', 'ignore', 'ignore'] });
    const closed = folder('fc-closed'), left = start(closed), young = start(closed), elsewhere = start(folder('fc-open')), hour = 3600, old = `${left.pid} 1 ${hour + 5} bun`;
    writeFileSync(join(closed, 'unsaved'), 'only here');
    const state = join(w.root, 'hq-state'), file = join(state, 'loop-agents/fleet-conductor/ledger.json'); mkdirSync(join(file, '..'), { recursive: true });
    const run = (row: object = {}) => JSON.stringify({ batches: { 'fc-closed': { host: HOST, state: 'harvested', finishedAt: new Date(+NOW - 2 * hour * 1000).toISOString(), ...row }, 'fc-open': { host: HOST, state: 'placed' } } });
    w.deps.closedRuns = host => closedRunsOf(state, host, w.s.now, w.deps.policy.retireCheck.testLeftoverH);
    let round = 0;
    const tick = async (record: string | null, ps: string) => { rmSync(file, { force: true }); if (record !== null) writeFileSync(file, record); w.s.ps = ps; w.s.now = new Date(+NOW + round++ * 61 * 60_000); return (await w.tick(NONE))?.outcome; };
    try {
      w.put('draining');
      for (const [why, record, ps] of [
        ['no record at HQ', null, old], ['a record that cannot be read', '{"batches":', old], ['the run is open', run({ state: 'placed' }), old], ['HQ lost it and it may still work', run({ state: 'lost' }), old],
        ['a part of it still runs', run({ splitPending: true }), old], ['closed on another server', run({ host: 'spot-other' }), old],
        ['closed a moment ago', run({ finishedAt: new Date(+NOW + 1e10).toISOString() }), old], ['no hour of its end', run({ finishedAt: undefined }), old],
        ['not an hour old', run(), `${left.pid} 1 ${hour - 5} bun`], ['it still starts things', run(), `${old}\n7 ${left.pid} 30 sh`], ['a login holds it', run(), `5 1 ${hour * 9} sshd\n${left.pid} 5 ${hour + 5} bun`],
        ['whose child it is could not be read', run(), `${left.pid} 99 ${hour + 5} bun`], ['something young stands beside it', run(), `${old}\n${young.pid} 1 10 bun`],
        ['a check runs over ssh', run(), `${old}\n5 1 ${hour * 9} sshd\n8 5 90 bun`], ['in the folder of another run', run(), `${old}\n${elsewhere.pid} 1 ${hour + 5} bun`],
      ] as const) { assert.equal(await tick(record, ps), 'fail', why); assert.match(w.why(), /outside the ledgers: bun/, why); assert.equal(w.s.terminated, 0, why); }
      assert.equal(await tick(run(), old), 'ok');
      assert.ok(w.kept().some(l => git(join(w.root, 'hq.git'), 'ls-tree', '--name-only', l.split(' ')[0]!).includes('unsaved')), 'what it had not saved is at HQ');
      assert.deepEqual([left.exitCode, left.signalCode, w.s.terminated], [null, null, 1]); // it goes with its server, nothing ends it before
    } finally { for (const p of [left, young, elsewhere]) p.kill('SIGKILL'); }
  }),
  // 12-31: one server stayed 14 hours for a commit that a test's repository called GitHub's.
  'an earlier commit nobody else has comes from the server itself, and when it does not the server stays': () => world(async w => {
    w.put('draining');
    const commit = (name: string) => { writeFileSync(join(w.tree, name), name); git(w.tree, 'add', '-A'); git(w.tree, 'commit', '-qm', name); return git(w.tree, 'rev-parse', 'HEAD'); };
    const earlier = commit('earlier'); git(w.repo, 'update-ref', 'refs/remotes/origin/gone', earlier); const later = commit('later');
    const ssh = w.deps.readiness!.ssh, asked: string[] = [];
    w.deps.readiness!.ssh = async (h, script, ms, input) => { if (!script.includes('echo listed')) return ssh(h, script, ms, input); asked.push(input ?? ''); return { status: 1, stdout: '', stderr: '', startMs: 0, endMs: 0 }; };
    assert.equal((await w.tick(NONE))?.outcome, 'fail'); assert.match(w.why(), /lacks 1 earlier commits/);
    assert.deepEqual([asked.length, w.s.terminated], [1, 0]); assert.match(asked[0]!, new RegExp(`want ${earlier}`));
    w.deps.readiness!.ssh = ssh; w.s.now = new Date(+NOW + 61 * 60_000);
    assert.equal((await w.tick(NONE))?.outcome, 'ok'); assert.equal(w.s.terminated, 1);
    for (const name of ['earlier', 'later']) assert.equal(git(join(w.root, 'hq.git'), 'show', `${later}:${name}`), name);
    assert.ok(w.kept().some(l => l.startsWith(earlier)), 'it has a name of its own'); assert.equal(git(w.repo, 'for-each-ref', 'refs/elanous'), '');
  }),
  // 12-31: a test's commit held the whole source, 46,661 objects; HQ lacked two of them, 3 KB, and the server stayed because the whole was too large.
  'of an earlier commit only what HQ lacks travels, and a part that does not arrive keeps the server': () => world(async w => {
    w.put('draining');
    writeFileSync(join(w.repo, 'big'), randomBytes(300_000)); git(w.repo, 'add', '-A'); git(w.repo, 'commit', '-qm', 'big, on main'); git(w.repo, 'push', '-q', 'origin', 'main');
    git(join(w.root, 'hq.git'), 'fetch', '-q', join(w.root, 'origin.git'), '+main:refs/remotes/origin/main');
    git(w.tree, 'checkout', '-q', '--orphan', 'alone'); git(w.tree, 'rm', '-rqf', '.'); copyFileSync(join(w.repo, 'big'), join(w.tree, 'big')); writeFileSync(join(w.tree, 'own'), 'own');
    git(w.tree, 'add', '-A'); git(w.tree, 'commit', '-qm', 'the same source without its history'); const earlier = git(w.tree, 'rev-parse', 'HEAD'); git(w.repo, 'update-ref', 'refs/remotes/origin/gone', earlier);
    writeFileSync(join(w.tree, 'later'), 'later'); git(w.tree, 'add', '-A'); git(w.tree, 'commit', '-qm', 'later');
    const ssh = w.deps.readiness!.ssh, said: string[] = []; let cut = true;
    w.deps.readiness!.ssh = async (h, script, ms, input) => { const a = await ssh(h, script, ms, input); if (!script.startsWith('RETIRE_STEP=send')) return a; said.push(a.stdout); return cut ? { ...a, stdout: a.stdout.replace(/^(pack \w+ .{40})/m, '$1x') } : a; };
    assert.equal((await w.tick(NONE))?.outcome, 'fail'); assert.match(w.why(), /lacks 1 earlier commits/); assert.equal(w.s.terminated, 0);
    cut = false; w.s.now = new Date(+NOW + 61 * 60_000);
    assert.equal((await w.tick(NONE))?.outcome, 'ok'); assert.equal(w.s.terminated, 1);
    assert.ok(said.length === 2 && said[1]!.length < 2_000, `${said[1]?.length} characters for a source of 300 KB`);
    const hq = join(w.root, 'hq.git'); assert.equal(git(hq, 'show', `${earlier}:own`), 'own'); assert.equal(git(hq, 'rev-list', '--objects', '--no-object-names', earlier).split('\n').length, 4);
  }),
  // 12-31: one checkout in /tmp, cloned from a folder beside it, made a leaving server «too large»: 492 MB of history for three commits.
  'a copy whose origin is a folder of the same disk brings its own commits, not the history HQ has': () => world(async w => {
    w.put('draining');
    writeFileSync(join(w.repo, 'big'), randomBytes(300_000)); git(w.repo, 'add', '-A'); git(w.repo, 'commit', '-qm', 'big, on main'); git(w.repo, 'push', '-q', 'origin', 'main');
    const hq = join(w.root, 'hq.git'); git(hq, 'fetch', '-q', join(w.root, 'origin.git'), '+main:refs/remotes/origin/main');
    const copy = join(w.home, 'copy'); git(w.home, 'clone', '-q', w.repo, copy); writeFileSync(join(copy, 'own'), 'only here'); git(copy, 'add', '-A'); git(copy, 'commit', '-qm', 'own');
    const own = git(copy, 'rev-parse', 'HEAD');
    assert.equal((await w.tick(NONE))?.outcome, 'ok');
    assert.deepEqual(w.kept().map(l => l.split(' ')[0]), [own]); assert.equal(git(hq, 'show', `${own}:own`), 'only here');
    const saved = join(w.dir, 'checkpoints', HOST), size = readdirSync(saved).filter(f => f.endsWith('.bundle')).reduce((n, f) => n + statSync(join(saved, f)).size, 0);
    assert.ok(size < 20_000, `${size} bytes`);
  }),
  // 12-31: 900 MB of packages that had been put aside under another name were «work too large to take» on two servers.
  'packages put aside are not work and what lies beside them is; one thing among them that is no package makes the folder work': () => world(async w => {
    if (process.platform !== 'linux') return; // the guest is always Linux: find -printf
    w.put('draining');
    const aside = join(w.tree, 'node_modules.old-1231'), at = new Date('2026-12-23T00:00:00Z');
    const put = (path: string, when = at) => { const p = join(aside, path); mkdirSync(join(p, '..'), { recursive: true }); writeFileSync(p, 'x'); utimesSync(p, when, when); return p; };
    for (const p of ['one/package.json', 'one/index.js', '@s/two/package.json', '@s/two/node_modules/three/package.json', '@s/two/node_modules/three/a.js', 'native/package.json', 'native/binding.gyp', '.bin/one', '.cache/tool/a']) put(p);
    put('native/build/Release/a.node', new Date(+at + 9e8));
    writeFileSync(join(w.repo, '.git/info/exclude'), 'node_modules\n');
    let round = 0;
    const seen = async () => { w.put('draining'); w.s.now = new Date(+NOW + round++ * 61 * 60_000); const before = new Set(w.kept()); assert.equal((await w.tick(NONE))?.outcome, 'ok');
      return w.kept().filter(l => !before.has(l)).flatMap(l => git(join(w.root, 'hq.git'), 'ls-tree', '--name-only', l.split(' ')[0]!).split('\n')); };
    assert.ok((await seen()).includes('node_modules.old-1231'), 'nothing beside it is called node_modules');
    mkdirSync(join(w.tree, 'node_modules')); writeFileSync(join(w.tree, 'note'), 'work');
    assert.deepEqual(await seen(), ['a', 'note']);
    assert.match(readFileSync(join(w.dir, 'events.jsonl'), 'utf8'), /"kind":"packages-not-work".*node_modules\.old-1231/);
    for (const [why, path, when] of [['a file by hand in a package', 'one/mine.ts', new Date(+at + 8e6)], ['a file by hand in the cache', '.cache/mine.ts', new Date(+at + 8e6)], ['one beside the programs', '.bin/mine.sh', new Date(+at + 8e6)], ['one in a folder with the name of a lock', '.package-lock.json/mine.ts', new Date(+at + 8e6)], ['a loose file', 'notes.txt', at], ['a folder that is no package', 'mine/a.ts', at]] as const) {
      const p = put(path, when); writeFileSync(join(w.tree, 'note'), why);
      assert.ok((await seen()).includes('node_modules.old-1231'), why); rmSync(p.includes('/mine/') ? join(p, '..') : p, { recursive: true });
    }
    put('one/.git/HEAD'); w.put('draining'); w.s.now = new Date(+NOW + round * 61 * 60_000); const ended = w.s.terminated;
    assert.deepEqual([(await w.tick(NONE))?.outcome, w.s.terminated], ['fail', ended], 'a repository among them, even one that cannot be read, keeps the server');
  }),
  // 12-30: two servers waited an hour each for «the bundle could not be read», and nothing said why.
  'a bundle HQ was too slow for is told as cut off, with its size': () => world(async w => {
    const bin = join(w.root, 'slow-git'), path = process.env.PATH, file = join(w.root, 'a.bundle');
    mkdirSync(bin); writeFileSync(join(bin, 'git'), '#!/bin/sh\nexec sleep 20\n', { mode: 0o755 }); writeFileSync(file, 'x'.repeat(3000));
    process.env.PATH = bin + delimiter + path;
    try { assert.equal(keepDoors(() => join(w.root, 'hq.git'), () => w.s.now, 1000).store(HOST, [file], []), 'cut off after 1 s (bundle 1 of 1, 3 KB)'); }
    finally { process.env.PATH = path; }
  }),
  'goals inside a live residence keep the machine; an unreadable registry is unknown, not idle': () => world(async w => {
    w.put('draining');
    const dir = join(w.root, 'home/.elanous/nexus'), file = join(dir, 'worker-registry.sqlite'); mkdirSync(dir, { recursive: true });
    const row = (active: number, updated: Date) => { const db = new Database(file); db.run('create table if not exists workers (id text primary key, updated_at text, capabilities_json text)');
      db.run('insert or replace into workers values (?, ?, ?)', ['residence:a', updated.toISOString(), JSON.stringify({ active })]); db.close(); };
    row(2, new Date());
    assert.equal((await w.tick(NONE))?.outcome, 'fail');
    assert.match(w.why(), /residence:2/);
    // Emptied by a repair a moment ago: who runs here has not written again, so an empty list keeps the machine.
    const anew = (at: Date) => { const db = new Database(file); db.run('delete from workers'); db.run('create table if not exists worker_list_anew (at text not null)');
      db.run('delete from worker_list_anew'); db.run('insert into worker_list_anew values (?)', [at.toISOString()]); db.close(); };
    anew(new Date());
    assert.equal((await w.tick(NONE))?.outcome, 'fail');
    assert.match(w.why(), /worker-list-new-since/);
    writeFileSync(file, 'not a database, only text that is long enough to be read as a header');
    assert.equal((await w.tick(NONE))?.outcome, 'fail');
    assert.match(w.why(), /could not be read/);
    assert.equal(w.s.terminated, 0);
    w.s.now = new Date(+NOW + 61 * 60_000);
    rmSync(file); row(2, new Date(Date.now() - 120_000)); anew(new Date(Date.now() - 16 * 60_000));
    assert.equal((await w.tick(NONE))?.outcome, 'ok');
  }),
  'unpushed commits and uncommitted files reach HQ before termination': () => world(async w => {
    w.put('draining');
    writeFileSync(join(w.tree, 'commit'), 'committed'); git(w.tree, 'add', '-A'); git(w.tree, 'commit', '-qm', 'local only');
    writeFileSync(join(w.tree, 'new'), 'untracked');
    assert.equal((await w.tick(NONE))?.outcome, 'ok');
    assert.equal(w.s.terminated, 1);
    const saved = join(w.dir, 'checkpoints', HOST), [file] = readdirSync(saved);
    const ref = git(w.repo, 'bundle', 'list-heads', join(saved, file!)).split('\n').at(-1)!.split(' ')[1]!;
    const copy = join(w.root, 'copy'); git(w.root, 'clone', '-q', join(w.root, 'origin.git'), copy, '-b', 'main');
    git(copy, 'fetch', '-q', join(saved, file!), ref);
    assert.equal(git(copy, 'show', 'FETCH_HEAD:new'), 'untracked');
    assert.equal(git(copy, 'show', 'FETCH_HEAD:commit'), 'committed');
    assert.equal(git(join(w.root, 'hq.git'), 'show', w.kept()[1]!.split(' ')[0] + ':new'), 'untracked');
    assert.equal(git(w.repo, 'for-each-ref', 'refs/elanous'), '');
    assert.equal(git(w.tree, 'status', '--porcelain'), '?? new');
  }),
  'a checkpoint that cannot be made or arrives damaged keeps the machine': () => world(async w => {
    w.put('draining');
    for (const [answer, why] of [['', /no answer/], ['asked\nsaved 2\nlarge 99999999', /too large/], [`asked\nsaved 1\nbundle ${'0'.repeat(64)} AAAA`, /damaged/]] as const) {
      w.s.answer = answer; w.s.now = new Date(+w.s.now + 61 * 60_000);
      assert.equal((await w.tick(NONE))?.outcome, 'fail');
      assert.match(w.why(), why);
    }
    assert.deepEqual([w.s.terminated, w.registry(), existsSync(join(w.dir, 'checkpoints'))], [0, 'active', true]);
    assert.deepEqual(readdirSync(join(w.dir, 'checkpoints')), [HOST + '.held.json']);
  }),
  '12-24 02:32 an idle spot that ends through the machine lifecycle hands its work to HQ first': () => world(async w => {
    w.put('ready'); w.lifecycle();
    writeFileSync(join(w.tree, 'commit'), 'the only copy'); git(w.tree, 'add', '-A'); git(w.tree, 'commit', '-qm', 'the only copy');
    const only = git(w.tree, 'rev-parse', 'HEAD');
    assert.equal((await w.tick(NONE))?.outcome, 'ok');
    assert.deepEqual([w.s.terminated, w.s.cut, w.row().state, w.registry()], [1, true, 'retired', 'retired']);
    assert.deepEqual(w.kept().map(l => l.split(' ')[0]), [only]);
    assert.equal(git(join(w.root, 'hq.git'), 'show', only + ':commit'), 'the only copy');
  }),
  'the lifecycle deletes neither name nor disk while the work cannot be taken, and the spot goes once it can': () => world(async w => {
    w.put('ready'); w.lifecycle(); w.s.answer = '';
    writeFileSync(join(w.tree, 'new'), 'untracked');
    assert.equal((await w.tick(NONE))?.outcome, 'fail');
    assert.deepEqual([w.s.terminated, w.s.cut, w.row().state, w.registry()], [0, false, 'draining', 'active']);
    w.s.answer = undefined; w.s.now = new Date(+NOW + 61 * 60_000);
    assert.equal((await w.tick(NONE))?.outcome, 'ok');
    assert.deepEqual([w.s.terminated, w.row().state, w.kept().length, w.s.notices.length], [1, 'retired', 1, 1]);
  }),
  'a branch nobody has open, a stash and a commit from another machine are work; what HQ or GitHub holds is not': () => world(async w => {
    w.put('draining');
    const commit = (name: string) => { writeFileSync(join(w.repo, name), name); git(w.repo, 'add', '-A'); git(w.repo, 'commit', '-qm', name); return git(w.repo, 'rev-parse', 'HEAD'); };
    git(w.repo, 'checkout', '-qb', 'closed'); const branch = commit('branch'); git(w.repo, 'checkout', '-q', 'main');
    git(w.repo, 'checkout', '-q', '--detach'); const other = commit('from another spot'); git(w.repo, 'update-ref', 'refs/remotes/spot-b/x', other); git(w.repo, 'checkout', '-q', 'main');
    writeFileSync(join(w.repo, 'a'), 'changed'); git(w.repo, 'stash', '-q'); const stash = git(w.repo, 'rev-parse', 'refs/stash');
    // GitHub got this one after the machine last looked, and HQ already holds that one
    git(w.repo, 'checkout', '-qb', 'pushed'); const pushed = commit('pushed'); git(w.repo, 'push', '-q', join(w.root, 'origin.git'), 'pushed'); git(w.repo, 'checkout', '-q', 'main');
    git(w.repo, 'checkout', '-qb', 'taken'); const taken = commit('taken'); git(w.repo, 'push', '-q', join(w.root, 'hq.git'), 'taken:refs/op-keep/hand/taken'); git(w.repo, 'checkout', '-q', 'main');
    assert.equal((await w.tick(NONE))?.outcome, 'ok');
    const kept = w.kept().map(l => l.split(' ')[0]);
    assert.deepEqual([...kept].sort(), [branch, other, stash].sort());
    assert.ok(!kept.includes(pushed) && !kept.includes(taken));
    assert.equal(w.s.terminated, 1);
  }),
  'five thousand commits HQ already has do not stop the one it lacks': () => world(async w => {
    w.put('draining');
    const base = git(w.repo, 'rev-parse', 'HEAD'), many = 5_000;
    const stream = Array.from({ length: many }, (_, i) => `commit refs/elanous/gate/${i}\ncommitter t <t@t> ${1_766_000_000 + i} +0000\ndata 1\nx\nfrom ${base}\n\n`).join('');
    for (const at of [w.repo, join(w.root, 'hq.git')]) assert.equal(spawnSync('git', ['fast-import', '--quiet'], { cwd: at, input: stream }).status, 0);
    assert.equal(git(w.repo, 'for-each-ref', '--format=x', 'refs/elanous/gate').split('\n').length, many);
    writeFileSync(join(w.tree, 'commit'), 'the only copy'); git(w.tree, 'add', '-A'); git(w.tree, 'commit', '-qm', 'the only copy');
    assert.equal((await w.tick(NONE))?.outcome, 'ok');
    assert.deepEqual([w.s.terminated, w.kept().map(l => l.split(' ')[0])], [1, [git(w.tree, 'rev-parse', 'HEAD')]]);
  }),
  'a spot HQ cannot ask gets no body that makes work: checks go to it, a goal\'s spot keeps a line to HQ': () => world(async w => {
    const { policy } = w.deps, offer = policy.offers.find(o => o.provider === 'aws' && o.market === 'spot')!;
    policy.gateway!.transport = 'gateway'; policy.fleet.maxWorkers = 9;
    mkdirSync(w.dir, { recursive: true });
    writeFileSync(join(w.dir, 'facts.json'), JSON.stringify({ at: NOW.toISOString(), monthSpendUsd: 0, spotMonthUsd: 0, leases: [], load: {}, autoscale: null }));
    const launched = async (stage: string) => {
      const host = 'spot-sim-' + stage.replace(/\W/g, '-');
      const r = await nodeLaunch({ ...w.deps, now: NOW, spotAsync: undefined, replacementStage: stage, newHost: () => host, newWorkHold: () => null, ratesTsv: () => '',
        spot: (step: string) => ({ status: 0, stdout: JSON.stringify(step === 'quota' ? { pool: 'spot', available: 100, units: 8 } : { usd: 0.01, score: 9, instanceId: 'i-' + stage.length }), stderr: '' }) } as unknown as SpotDeps, offer);
      assert.equal(r.outcome, 'ok', JSON.stringify(r));
      const row = loadFleet(w.root).workers.find(x => x.host === host)!;
      return [row.transport, row.roles];
    };
    assert.deepEqual(await launched('drill'), ['gateway', policy.onboard.registerRoles.filter(r => r !== policy.onboard.hand!.role)]);
    assert.deepEqual(await launched('test'), ['gateway', ['gate', 'test']]);
    assert.equal((await launched('impl'))[0], 'tailnet');
  }),
  'nothing on the disk is only there: it goes at once, with nothing taken': () => world(async w => {
    w.put('draining');
    assert.equal((await w.tick(NONE))?.outcome, 'ok');
    assert.deepEqual([w.s.terminated, w.kept(), existsSync(join(w.dir, 'checkpoints')), w.s.notices], [1, [], false, []]);
    assert.match(readFileSync(join(w.dir, 'events.jsonl'), 'utf8'), /"kind":"keep-nothing"/, 'the ledger says that the machine was asked');
  }),
  'no answer is not «clean»: an hour later it is asked again, then a person gets the list, and only a yes lets it go': () => world(async w => {
    w.put('draining'); w.s.cut = true;
    const at = async (min: number) => { w.s.now = new Date(+NOW + min * 60_000); return (await w.tick(NONE))?.outcome; };
    assert.deepEqual([await at(0), w.s.notices.length], ['fail', 1]);
    assert.deepEqual([await at(30), w.s.notices.length], ['fail', 1]);
    assert.deepEqual([await at(61), w.s.notices.length], ['fail', 2]);
    assert.match(w.s.cards[1]!, /no answer from the machine.*\$0\.10 an hour.*delete_files_read=1/s);
    assert.deepEqual([await at(130), w.s.notices.length, w.s.terminated], ['fail', 2, 0]);
    writeHost({ host: HOST, op: 'set', by: 'loop:guardian', reason: 'read', capacity: { delete_files_read: 1 } }, { ledgerPath: w.ledger });
    assert.deepEqual([await at(131), w.s.terminated], ['ok', 1]);
  }),
  'a login file is never taken, and does not keep the machine': () => world(async w => {
    w.put('draining');
    writeFileSync(join(w.tree, '.env'), 'x'); writeFileSync(join(w.tree, 'auth.json'), 'x'); writeFileSync(join(w.tree, 'note'), 'work');
    assert.equal((await w.tick(NONE))?.outcome, 'ok');
    assert.equal(git(join(w.root, 'hq.git'), 'ls-tree', '--name-only', w.kept()[0]!.split(' ')[0]!), 'a\nnote');
  }),
  'one machine whose work cannot be taken does not hold another one': () => world(async w => {
    w.put('draining'); w.s.cut = true;
    const fleet = loadFleet(w.root), ssh = w.deps.readiness!.ssh;
    w.s.cut = false;
    w.deps.readiness!.ssh = async (host, script, ms, input) => host === HOST ? { status: 255, stdout: '', stderr: '', startMs: 0, endMs: 0 } : ssh(host, script, ms, input);
    saveFleet(w.deps, { ...fleet, workers: [fleet.workers[0]!, { ...fleet.workers[0]!, host: 'spot-other', instanceId: 'i-other' }] });
    await w.tick(NONE);
    const rows = Object.fromEntries(loadFleet(w.root).workers.map(r => [r.host, r.state]));
    assert.deepEqual([rows[HOST], rows['spot-other'], w.s.terminated], ['draining', 'retired', 1]);
  }),
  // 01-01: 1,581 commits on one server that no name reached: nothing would have kept them, and nobody would have known.
  'commits that no name reaches go to HQ under one name; one with a key-like file and what stands on it stay behind and are counted': () => world(async w => {
    const { commit, last } = looseWorld(w), hq = join(w.root, 'hq.git');
    const plain = commit('plain', { 'one.txt': 'one' }), second = commit('second', { 'two.txt': 'two' }), known = commit('known', { 'three.txt': 'three' });
    git(hq, 'fetch', '-q', '--no-tags', w.repo, `${known}:refs/heads/known`);
    const under = commit('under', { 'four.txt': 'four' }), named = commit('named', { 'pack/.env.local': 'A=1' }, under), above = commit('above', { 'five.txt': 'five' }, named);
    const line = commit('line', { 'notes.md': `it was ${'AKIA' + 'A'.repeat(16)}` });
    git(w.repo, 'worktree', 'prune'); w.put('draining');
    const before = git(w.repo, 'for-each-ref');
    assert.equal((await w.tick(NONE))?.outcome, 'ok');
    assert.equal(w.s.terminated, 1);
    const row = last(), names = w.kept().filter(l => l.endsWith('-loose')), has = (c: string) => { try { git(hq, 'cat-file', '-e', c); return true; } catch { return false; } };
    assert.deepEqual([row.kind, row.commits, row.leftOutForKeys, names.length, names[0]!.split(' ')[0]], ['loose-commits', 3, 3, 1, row.under]);
    const reached = git(hq, 'rev-list', row.under).split('\n');
    assert.deepEqual([plain, second, under].map(c => reached.includes(c)), [true, true, true]);
    assert.deepEqual([named, above, line].map(has), [false, false, false]);
    assert.equal(git(w.repo, 'for-each-ref'), before, 'the server keeps its own names as they were');
    assert.ok(!readFileSync(join(w.dir, 'events.jsonl'), 'utf8').includes('AKIA'));
  }),
  'a server goes also when its loose commits could not be brought, and the row says what was lost': () => world(async w => {
    const { commit, last } = looseWorld(w), lost = [commit('one', { 'one.txt': '1' }), commit('two', { 'two.txt': '2' })].sort(), ssh = w.deps.readiness!.ssh;
    w.deps.readiness!.ssh = async (host, script, ms, input) => script.startsWith('python3 ') && input?.includes('"take"')
      ? { status: null, stdout: '', stderr: '', startMs: 0, endMs: ms } : ssh(host, script, ms, input);
    w.put('draining');
    assert.equal((await w.tick(NONE))?.outcome, 'ok');
    assert.equal(w.s.terminated, 1);
    const row = last();
    assert.deepEqual([row.kind, row.commits, [...row.first].sort()], ['loose-commits-lost', 2, lost]);
    assert.match(row.why, /take: exit timeout/);
  }),
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SPOT-RETIRE-KEEPS-WORK',
  title: 'A spot is removed only without demand, running work or unsaved work, and the registry changes with it',
  async run(ctx) {
    for (const [name, scene] of Object.entries(retireScenes)) { await scene(); ctx.recorder.event('spot-retire', { scene: name }); }
    return { ok: true };
  },
}];
