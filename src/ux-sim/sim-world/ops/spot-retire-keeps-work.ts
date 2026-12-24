import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { Database } from 'bun:sqlite';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { observeMachine } from '../../../res-graphs/machine-live.js';
import { keepDoors } from '../../../res-graphs/spot-retire-guard.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import { emptyFleet, loadFleet, loadSpotPolicy, nodeGuard, nodeLaunch, nodeRetire, saveFleet, type SpotDeps } from '../../../res-graphs/spot-workers.js';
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
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'spot-retire-'))), policy = loadSpotPolicy();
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
  'an overloaded HQ neither launches nor retires': () => world(async w => {
    const overloaded = [{ stage: 'impl', forecast: 3752, servable: 0, workers: 0, reason: 'HQ overloaded' }];
    w.put('ready');
    assert.equal(await w.tick(overloaded), null);
    assert.equal(w.row().state, 'ready');
    w.put('draining');
    assert.equal(await w.tick(overloaded), null);
    assert.equal(w.s.terminated, 0);
  }),
  'an overload past two hours is reported once and still removes nothing': () => world(async w => {
    const overloaded = [{ stage: 'impl', forecast: 9, servable: 0, workers: 0, reason: 'HQ overloaded' }];
    w.put('ready');
    const at = async (min: number, plan: object[]) => { w.s.now = new Date(+NOW + min * 60_000); return w.tick(plan); };
    for (const min of [0, 60, 110]) await at(min, overloaded);
    assert.equal(w.s.notices.length, 0);
    for (const min of [120, 130, 300]) assert.equal(await at(min, overloaded), null);
    assert.deepEqual([w.s.notices.length, w.s.terminated, w.row().state], [1, 0, 'ready']);
    w.put('draining'); w.s.answer = 'work bun';   // the overload ends: a new one starts its own clock
    await at(310, NONE); await at(320, overloaded); await at(400, overloaded);
    assert.equal(w.s.notices.length, 1);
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
  'goals inside a live residence keep the machine; an unreadable registry is unknown, not idle': () => world(async w => {
    w.put('draining');
    const dir = join(w.root, 'home/.elanous/nexus'), file = join(dir, 'worker-registry.sqlite'); mkdirSync(dir, { recursive: true });
    const row = (active: number, updated: Date) => { const db = new Database(file); db.run('create table if not exists workers (id text primary key, updated_at text, capabilities_json text)');
      db.run('insert or replace into workers values (?, ?, ?)', ['residence:a', updated.toISOString(), JSON.stringify({ active })]); db.close(); };
    row(2, new Date());
    assert.equal((await w.tick(NONE))?.outcome, 'fail');
    assert.match(w.why(), /residence:2/);
    writeFileSync(file, 'not a database, only text that is long enough to be read as a header');
    assert.equal((await w.tick(NONE))?.outcome, 'fail');
    assert.match(w.why(), /could not be read/);
    assert.equal(w.s.terminated, 0);
    w.s.now = new Date(+NOW + 61 * 60_000);
    rmSync(file); row(2, new Date(Date.now() - 120_000));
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
        spot: () => ({ status: 0, stdout: JSON.stringify({ usd: 0.01, score: 9, instanceId: 'i-' + stage.length }), stderr: '' }) } as unknown as SpotDeps, offer);
      assert.equal(r.outcome, 'ok', JSON.stringify(r));
      const row = loadFleet(w.root).workers.find(x => x.host === host)!;
      return [row.transport, row.roles];
    };
    assert.deepEqual(await launched('drill'), ['gateway', policy.onboard.registerRoles.filter(r => r !== policy.onboard.hand!.role)]);
    assert.deepEqual(await launched('test'), ['gateway', ['test']]);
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
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SPOT-RETIRE-KEEPS-WORK',
  title: 'A spot is removed only without demand, running work or unsaved work, and the registry changes with it',
  async run(ctx) {
    for (const [name, scene] of Object.entries(retireScenes)) { await scene(); ctx.recorder.event('spot-retire', { scene: name }); }
    return { ok: true };
  },
}];
