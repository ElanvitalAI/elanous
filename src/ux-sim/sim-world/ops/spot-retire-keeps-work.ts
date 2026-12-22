import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { Database } from 'bun:sqlite';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { emptyFleet, loadFleet, loadSpotPolicy, nodeGuard, nodeRetire, saveFleet, type SpotDeps } from '../../../res-graphs/spot-workers.js';
import { writeHost } from '../../../resource-ledger/host-registry.js';
import { readResourceLedger } from '../../../resource-ledger/resource-ledger.js';
import { foldWorld } from '../../../resource-ledger/world-registry.js';
import type { SimWorldScenario } from '../types.js';

const HOST = 'spot-sim', NOW = new Date('2026-12-22T02:40:00Z');
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();

/** One spot through the real guard and retire nodes. Its guest runs the shipped check in bash, over a real repository. */
async function world(run: (w: ReturnType<typeof build>) => Promise<void>) {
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
  const s = { ps: '', answer: undefined as string | undefined, terminated: 0, now: NOW, notices: [] as string[] };
  writeHost({ host: HOST, op: 'add', kind: 'vm', by: 'loop:guardian', reason: 'sim', health: 'ready' }, { ledgerPath: ledger });
  const deps = { root, stateRoot: root, get now() { return s.now; }, askOp: (key: string) => { s.notices.push(key); }, policy, worldLedgerPath: ledger, meter() {}, facts: { register() {}, retire() {} }, leases: () => [],
    deskJobs: () => [], placedBatches: () => ({}),
    readiness: { ssh: async (_host: string, script: string) => {
      if (s.answer !== undefined) return { status: 0, stdout: s.answer, stderr: '', startMs: 0, endMs: 0 };
      writeFileSync(join(bin, 'ps'), `#!/bin/sh\ncat <<'ROWS'\n${s.ps}\nROWS\n`, { mode: 0o755 });
      const r = spawnSync('bash', ['-c', script], { encoding: 'utf8', env: { ...process.env, HOME: home, RETIRE_ROOTS: home, PATH: bin + delimiter + process.env.PATH } });
      return { status: r.status, stdout: r.stdout, stderr: r.stderr, startMs: 0, endMs: 0 };
    } },
    spotAsync: async (step: string) => { if (step === 'terminate') s.terminated++; return { status: 0, stdout: '{}', stderr: '' }; } } as unknown as SpotDeps;
  const dir = join(root, 'spot-workers');
  const put = (state: 'ready' | 'draining') => saveFleet(deps, { ...emptyFleet(), workers: [{ host: HOST, offerId: policy.offers.find(o => o.market === 'spot')!.id, provider: 'aws',
    market: 'spot', region: 'r', zone: 'z', type: 't', instanceId: 'i-sim', publicIp: null, tailnetIp: null, hourlyUsd: 0.1, state, stage: 'test',
    launchedAt: '2026-12-21T13:00:00.000Z', stateAt: '2026-12-21T13:30:00.000Z', ...(state === 'draining' ? { burstDraining: true, parkJobs: [] } : {}) } as never] });
  /** Guard, then retire exactly what the guard allowed. */
  const tick = async (plan: object[]) => {
    writeFileSync(join(dir, 'facts.json'), JSON.stringify({ at: s.now.toISOString(), autoscale: null, monthSpendUsd: 0, load: { [HOST]: 0 }, leases: [], placed: {}, desk: {}, runRateUsd: 0,
      hoursLeft: 400, spotMonthUsd: 0, demand: { stageLocal: true, measuredStages: ['test', 'impl'], plan, fleetWant: 0, extra: 0, why: 'sim' } }));
    nodeGuard(deps);
    const allowed = JSON.parse(readFileSync(join(dir, 'candidates.json'), 'utf8')).candidates.find((c: { action: string; allowed: boolean }) => c.action === 'retire' && c.allowed);
    if (!allowed) return null;
    writeFileSync(join(dir, 'decision.json'), JSON.stringify({ choice: 'retire', host: HOST, decidedBy: 'rule', why: allowed.why }));
    return nodeRetire(deps);
  };
  const why = () => readFileSync(join(dir, 'events.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l)).filter(e => e.kind === 'drain-held').at(-1)?.why;
  const registry = () => foldWorld(readResourceLedger(ledger), new Date()).actors.find(a => a.host === HOST)?.meta?.registryState;
  return { root, repo, tree, s, dir, put, tick, why, registry, row: () => loadFleet(root).workers[0]! };
}
const NONE = [{ stage: 'impl', forecast: 0, servable: 0, workers: 0 }];

export const retireScenes: Record<string, () => Promise<void>> = {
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
    const ref = git(w.repo, 'bundle', 'list-heads', join(saved, file!)).split(' ')[1]!;
    const copy = join(w.root, 'copy'); git(w.root, 'clone', '-q', join(w.root, 'origin.git'), copy, '-b', 'main');
    git(copy, 'fetch', '-q', join(saved, file!), ref);
    assert.equal(git(copy, 'show', 'FETCH_HEAD:new'), 'untracked');
    assert.equal(git(copy, 'show', 'FETCH_HEAD:commit'), 'committed');
    assert.equal(git(w.repo, 'for-each-ref', 'refs/elanous'), '');
    assert.equal(git(w.tree, 'status', '--porcelain'), '?? new');
  }),
  'a checkpoint that cannot be made or arrives damaged keeps the machine': () => world(async w => {
    w.put('draining');
    for (const [answer, why] of [['', /no answer/], ['saved 2\nlarge 99999999', /too large/], [`saved 1\nbundle ${'0'.repeat(64)} AAAA`, /damaged/]] as const) {
      w.s.answer = answer;
      assert.equal((await w.tick(NONE))?.outcome, 'fail');
      assert.match(w.why(), why);
    }
    assert.deepEqual([w.s.terminated, w.registry(), existsSync(join(w.dir, 'checkpoints'))], [0, 'active', false]);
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
