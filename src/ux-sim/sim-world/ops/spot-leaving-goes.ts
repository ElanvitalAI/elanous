import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleet, nodeDecide, saveFleet } from '../../../res-graphs/spot-workers.js';
import { HOST, NONE, NOW, git, world } from './spot-retire-keeps-work.js';
import { drainSpotJobs } from '../../../worker/spot-park.js';
import type { SimWorldScenario } from '../types.js';

const demand = (workers: number) => [{ stage: 'test', forecast: 45, servable: 45, workers }];
type World = Parameters<Parameters<typeof world>[0]>[0];
const burst = (w: World, extra: object = {}) => {
  w.put('draining');
  const f = loadFleet(w.root);
  Object.assign(f.workers[0]!, { why: 'Burst retirement', burstDraining: true, launchedAt: new Date(+NOW - 3600000).toISOString(), stage: 'test', roles: ['test', 'gate'], firstWorkAt: NOW.toISOString(), ...extra });
  saveFleet(w.deps, f);
};
const broken = (w: World) => {
  const repo = join(w.home, 'broken'); git(w.root, 'clone', '-q', w.repo, repo);
  writeFileSync(join(repo, '.git/packed-refs'), 'not a valid ref\n');
  writeFileSync(join(repo, 'unsaved-work.txt'), 'unique uncommitted work\n');
  writeFileSync(join(repo, '.env'), 'never archive this secret\n');
  return repo;
};
const tarNames = (w: World) => { const at = join(w.dir, 'checkpoints', HOST); return readdirSync(at).filter(f => f.endsWith('.tar')).flatMap(f => spawnSync('tar', ['-tf', join(at, f)], { encoding: 'utf8' }).stdout.split('\n')); };
const later = (w: World, n: number) => { w.s.now = new Date(+NOW + n * 61 * 60_000); };

export const leavingScenes: Record<string, () => Promise<void>> = {
  'covered demand lets a leaving spot go': () => world(async w => {
    burst(w); assert.equal((await w.tick(demand(0)))?.outcome, 'ok'); assert.equal(w.s.terminated, 1);
  }),
  'uncovered demand returns and registers the spot without buying': () => world(async w => {
    burst(w, { stage: 'review', roles: ['review'] }); const f = loadFleet(w.root); f.workers.push({ ...f.workers[0]!, host: 'other-ready', state: 'ready', stage: 'test', roles: ['test'] }); saveFleet(w.deps, f); await w.tick([{ stage: 'review', forecast: 45, servable: 45, workers: 1 }]);
    assert.equal(w.row().state, 'ready'); assert.ok(w.s.registered.includes(HOST));
    const candidates = JSON.parse(readFileSync(join(w.dir, 'candidates.json'), 'utf8')).candidates;
    assert.equal(candidates.some((c: { action: string; allowed: boolean }) => c.action === 'launch' && c.allowed), false);
  }),
  'one that never worked, one with a notice and one past its life are not taken back': () => world(async w => {
    for (const extra of [{ firstWorkAt: undefined }, { notice: { goneBy: new Date(+NOW + 120000).toISOString() } }, { launchedAt: new Date(+NOW - 10000 * 3600000).toISOString() }]) {
      burst(w, extra); await w.tick(demand(1)); assert.notEqual(w.row().state, 'ready');
    }
  }),
  'stale demand still holds': () => world(async w => {
    burst(w); assert.equal(await w.tick(demand(0), '2020-01-01T00:00:00Z'), null); assert.equal(w.s.terminated, 0);
  }),
  'relay hand hold does not keep a leaving spot': () => world(async w => {
    burst(w, { handHeld: 'relay: unreachable' }); assert.equal((await w.tick(NONE))?.outcome, 'ok'); assert.equal(w.s.terminated, 1);
  }),
  'dead alternates do not hide readable work': () => world(async w => {
    burst(w); const borrowed = join(w.home, 'borrowed'); git(w.root, 'clone', '-q', '--shared', w.repo, borrowed);
    git(borrowed, 'repack', '-a', '-d'); writeFileSync(join(borrowed, 'other'), 'other'); git(borrowed, 'add', 'other'); git(borrowed, 'commit', '-qm', 'other');
    const readable = git(borrowed, 'rev-parse', 'HEAD');
    writeFileSync(join(w.repo, 'only'), 'only'); git(w.repo, 'add', 'only'); git(w.repo, 'commit', '-qm', 'only'); const only = git(w.repo, 'rev-parse', 'HEAD');
    writeFileSync(join(borrowed, '.git/refs/heads/missing'), only + '\n'); writeFileSync(join(borrowed, '.git/objects/info/alternates'), '/no/such/objects\n');
    assert.equal((await w.tick(NONE))?.outcome, 'ok');
    for (const sha of [readable, only]) assert.equal(git(join(w.root, 'hq.git'), 'cat-file', '-t', sha), 'commit');
  }),
  'damaged folder holds twice, other work is saved, then a checked tar arrives': () => world(async w => {
    burst(w); const bad = broken(w); writeFileSync(join(w.repo, 'only'), 'only'); git(w.repo, 'add', 'only'); git(w.repo, 'commit', '-qm', 'only'); const only = git(w.repo, 'rev-parse', 'HEAD');
    for (let i = 0; i < 2; i++) { later(w, i); assert.equal((await w.tick(NONE))?.outcome, 'fail'); assert.equal(w.s.terminated, 0); }
    assert.equal(git(join(w.root, 'hq.git'), 'cat-file', '-t', only), 'commit');
    later(w, 2); assert.equal((await w.tick(NONE))?.outcome, 'ok'); assert.equal(w.s.terminated, 1);
    const files = readdirSync(join(w.dir, 'checkpoints', HOST)); const name = files.find(f => f.endsWith('.tar')); assert.ok(name);
    const archive = join(w.dir, 'checkpoints', HOST, name); const sha = createHash('sha256').update(readFileSync(archive)).digest('hex'); assert.equal(name, `${sha.slice(0, 16)}.tar`);
    const list = spawnSync('tar', ['-tf', archive], { encoding: 'utf8' }); assert.equal(list.status, 0); const work = list.stdout.split('\n').find(x => x.endsWith('/unsaved-work.txt')); assert.ok(work); assert.ok(list.stdout.includes('/.git/packed-refs')); assert.ok(!list.stdout.split('\n').some(x => x.endsWith('/.env')));
    const extracted = spawnSync('tar', ['-xOf', archive, work], { encoding: 'utf8' }); assert.equal(extracted.status, 0); assert.equal(extracted.stdout, 'unique uncommitted work\n');
    const events = readFileSync(join(w.dir, 'events.jsonl'), 'utf8'); assert.ok(events.includes('keep-unread-archived')); assert.ok(events.includes(bad));
  }),
  'one broken work tree of a repository does not lose the others': () => world(async w => {
    burst(w); const bad = join(w.home, 'main/.worktrees/bad'), good = join(w.home, 'main/.worktrees/good'), repo = join(w.home, 'main'); git(w.root, 'clone', '-q', w.repo, repo);
    for (const [name, at] of [['bad', bad], ['good', good]] as const) git(repo, 'worktree', 'add', '-q', '-b', name, at);
    writeFileSync(join(good, 'only-good'), 'unsaved in the good tree'); writeFileSync(join(bad, 'only-bad'), 'unsaved in the bad tree');
    git(repo, 'commit', '-q', '--allow-empty', '-m', 'unpushed in the shared repository'); const tip = git(repo, 'rev-parse', 'HEAD');
    writeFileSync(join(repo, '.git/worktrees/bad/index'), 'not an index');
    assert.equal((await w.tick(NONE))?.outcome, 'fail'); assert.equal(git(join(w.root, 'hq.git'), 'cat-file', '-t', tip), 'commit');
    const saved = w.kept().map(l => l.split(' ')[0]!); assert.ok(saved.some(sha => git(join(w.root, 'hq.git'), 'ls-tree', '--name-only', sha).split('\n').includes('only-good')));
    for (const i of [1, 2]) { later(w, i); await w.tick(NONE); } assert.equal(w.s.terminated, 1);
    assert.ok(tarNames(w).some(x => x.endsWith('bad/only-bad')), 'the tar of a tree below .worktrees is not empty');
  }),
  'two repositories with a branch of the same name both keep it': () => world(async w => {
    burst(w); const tips: string[] = [];
    for (const name of ['one', 'two']) { const repo = join(w.home, name); git(w.root, 'clone', '-q', w.repo, repo); git(repo, 'commit', '-q', '--allow-empty', '-m', name); tips.push(git(repo, 'rev-parse', 'HEAD')); }
    assert.equal((await w.tick(NONE))?.outcome, 'ok'); for (const tip of tips) assert.ok(w.kept().some(l => l.startsWith(tip)), 'HQ names it by a ref');
  }),
  'a damaged repository also hands over its linked trees': () => world(async w => {
    burst(w); const bad = broken(w), tree = join(w.home, 'elsewhere'); rmSync(join(bad, '.git/packed-refs')); git(bad, 'worktree', 'add', '-q', '-b', 'linked', tree);
    writeFileSync(join(tree, 'linked-work'), 'unsaved'); writeFileSync(join(bad, '.git/HEAD'), 'nonsense\n');
    for (const i of [0, 1, 2]) { later(w, i); await w.tick(NONE); } assert.equal(w.s.terminated, 1);
    assert.ok(tarNames(w).some(x => x.endsWith('elsewhere/linked-work'))); assert.ok(tarNames(w).some(x => x.endsWith('broken/unsaved-work.txt')));
  }),
  'a damaged pack is unread, not gone': () => world(async w => {
    burst(w); const repo = join(w.home, 'packed'); git(w.root, 'clone', '-q', w.repo, repo); git(repo, 'commit', '-q', '--allow-empty', '-m', 'only in this pack'); git(repo, 'repack', '-a', '-d', '-q');
    const at = join(repo, '.git/objects/pack'), idx = join(at, readdirSync(at).find(f => f.endsWith('.idx'))!); chmodSync(idx, 0o600); writeFileSync(idx, 'damaged');
    assert.equal((await w.tick(NONE))?.outcome, 'fail'); assert.equal(w.s.terminated, 0);
  }),
  'oversize unread tar stays and sends one escalation': () => world(async w => {
    burst(w); const bad = broken(w); w.deps.policy.retireCheck.maxCheckpointMb = 1;
    writeFileSync(join(bad, 'large'), Buffer.alloc(2 * 1024 * 1024, 7));
    for (let i = 0; i < 4; i++) { later(w, i); assert.equal((await w.tick(NONE))?.outcome, 'fail'); }
    assert.equal(w.s.terminated, 0); assert.equal(w.s.notices.filter(n => n.startsWith('spot-keep-ask:')).length, 1);
  }),
  // 12-24 11:49-12:09: three leavers were held, the answer was «retire» every round, and 22 of 24 machines served 80 waiting checks.
  'a leaver that is still held lets a new machine come on the next round': () => world(async w => {
    burst(w); const why = 'drained (goneBy now)', leave = { action: 'retire', host: HOST, allowed: true, why }, come = { action: 'launch', host: null, allowed: true, why: 'want 24' };
    const round = async (...candidates: object[]) => {
      writeFileSync(join(w.dir, 'candidates.json'), JSON.stringify({ ts: w.s.now.toISOString(), candidates }));
      return (await nodeDecide({ ...w.deps, now: w.s.now, jev: async () => ({ ok: true, probabilities: { retire: 0.98 }, threshold: 0.7 }) } as never)).outcome;
    };
    assert.deepEqual([await round(leave, come), await round(leave, come), await round(leave, come)], ['retire', 'launch', 'retire'], 'they take turns');
    assert.equal(await round(leave), 'retire', 'no new machine is wanted');
    await round(leave, come); const f = loadFleet(w.root); f.workers[0]!.state = 'ready'; saveFleet(w.deps, f);
    writeFileSync(join(w.dir, 'decision.json'), JSON.stringify({ choice: 'retire' }));
    assert.equal(await round(leave, come), 'retire', 'one that is not leaving yet is asked about as before');
  }),
  // 12-24 11:55: a86009b9 was held by /var/tmp/pr-land-scope-revert-*, whose origin https://github.com/example/repo.git was made up by a test.
  'only a made-up address in a temporary folder is left out': () => world(async w => {
    const tmp = join(w.home, 'tmp'); mkdirSync(tmp); w.s.tmp = tmp;
    const made = (at: string, url: string | null, more = 1) => { git(w.root, 'init', '-q', '-b', 'main', at); git(at, 'commit', '-q', '--allow-empty', '-m', at); if (url) { git(at, 'remote', 'add', 'origin', url); git(at, 'update-ref', 'refs/remotes/origin/main', 'HEAD'); }
      for (let i = 0; i < more; i++) git(at, 'commit', '-q', '--allow-empty', '-m', 'only here ' + i); return git(at, 'rev-parse', 'HEAD'); };
    const at = async (name: string, url: string | null, inTmp: boolean, more?: number) => {
      burst(w); w.s.terminated = 0; rmSync(join(w.dir, 'checkpoints'), { recursive: true, force: true });
      const folder = join(inTmp ? tmp : w.home, name), tip = made(folder, url, more), out = await w.tick(NONE);
      const kept = spawnSync('git', ['--git-dir=' + join(w.root, 'hq.git'), 'cat-file', '-e', tip]).status === 0;
      const why = out?.outcome === 'fail' ? w.why() : ''; rmSync(folder, { recursive: true, force: true }); return { gone: w.s.terminated === 1, kept, why };
    };
    const fake = 'https://github.com/example/repo.git';
    // A made-up remote is not proof of disposable work, even in a temporary folder. HQ cannot fetch the base it names,
    // so the server brings that base itself (LEAVING-HAS-A-WAY-OUT): it may go, and every commit is at HQ.
    for (const r of [await at('fake', fake, true), await at('fake-home', fake, false), await at('fake-long', fake, true, 21), await at('unknown', 'https://github.com/someone/else.git', true)]) {
      assert.deepEqual(r, { gone: true, kept: true, why: '' });
    }
    // No address: the work is taken whole, even for short temporary repositories.
    assert.deepEqual(await at('none-tmp', null, true), { gone: true, kept: true, why: '' });
    assert.deepEqual(await at('none-long', null, true, 21), { gone: true, kept: true, why: '' });
    assert.deepEqual(await at('none', null, false), { gone: true, kept: true, why: '' });
    // Relative or temp-path origins do not make work disposable, regardless of history length.
    assert.deepEqual(await at('rel-dot-short', './origin', true), { gone: true, kept: true, why: '' });
    assert.deepEqual(await at('rel-dot-long', './origin', true, 21), { gone: true, kept: true, why: '' });
    assert.deepEqual(await at('rel-sub-short', 'sub/origin', true), { gone: true, kept: true, why: '' });
    assert.deepEqual(await at('rel-sub-long', 'sub/origin', true, 21), { gone: true, kept: true, why: '' });
    assert.deepEqual(await at('tmp-long', join(tmp, 'other.git'), true, 21), { gone: true, kept: true, why: '' });
    burst(w); w.s.terminated = 0; rmSync(join(w.dir, 'checkpoints'), { recursive: true, force: true });
    const sh = join(tmp, 'rel-shallow'), shTip = made(sh, './origin', 1); writeFileSync(join(sh, '.git/shallow'), shTip + '\n');
    const shOut = await w.tick(NONE);
    assert.equal(shOut?.outcome, 'fail');
    assert.equal(w.s.terminated, 0);
    assert.match(w.why() ?? '', /HQ does not hold what it took/);
    rmSync(sh, { recursive: true, force: true });
    rmSync(join(w.dir, 'checkpoints'), { recursive: true, force: true });
    git(w.repo, 'commit', '-q', '--allow-empty', '-m', 'ours, only here'); const ours = git(w.repo, 'rev-parse', 'HEAD');
    burst(w); w.s.terminated = 0; assert.equal((await w.tick(NONE))?.outcome, 'ok'); assert.equal(git(join(w.root, 'hq.git'), 'cat-file', '-t', ours), 'commit');
  }),
  'one held for half an hour stands in the red rows, once it is that long': () => world(async w => {
    const told: { key: string; detail: string }[] = []; Object.assign(w.deps, { incident: { raise: (r: { key: string; detail: string }) => { told.push(r); return 'raised'; } } });
    burst(w, { leftReadyAt: new Date(+NOW - 29 * 60_000).toISOString() }); w.s.ps = '100 1 9000 sshd\n101 100 300 bun';
    assert.equal((await w.tick(NONE))?.outcome, 'fail'); assert.equal(told.length, 0);
    w.s.now = new Date(+NOW + 2 * 60_000); await w.tick(NONE);
    assert.equal(told[0]?.key, 'spot-leave-held:' + HOST); assert.match(told[0]!.detail, /31 min .*work running outside the ledgers: bun/); assert.equal(w.s.terminated, 0);
  }),
  // 12-29: three spots ordered to end stayed 12 hours. Each held a goal that was done, with a shipment nobody would try again.
  'the shipment of a goal that ended does not keep a leaving spot, and its commits still reach HQ': () => world(async w => {
    const at = join(w.root, 'loop-agents/fleet-conductor'); mkdirSync(at, { recursive: true });
    const goal = (status: string) => writeFileSync(join(at, 'ledger.json'), JSON.stringify({ goals: { G: { id: 'G', status, cls: 'hq-ship', ship: { host: HOST, branch: 'capsule/x', tries: 3 } } }, batches: {}, pregates: {} }));
    git(w.repo, 'checkout', '-qb', 'capsule/x'); writeFileSync(join(w.repo, 'only'), 'only'); git(w.repo, 'add', 'only'); git(w.repo, 'commit', '-qm', 'only');
    const only = git(w.repo, 'rev-parse', 'HEAD'); git(w.repo, 'checkout', '-q', 'main');
    w.deps.drainJobs = (root, host, now) => drainSpotJobs(root, host, now, { dir: at, now: w.s.now, policy: {} } as never);   // no shipping round in this world
    burst(w); goal('ship'); assert.equal((await w.tick(NONE))?.outcome, 'fail');
    assert.equal(w.s.terminated, 0); assert.equal(w.why(), 'Pending spot handoff');
    goal('done'); assert.equal((await w.tick(NONE))?.outcome, 'ok');
    assert.equal(w.s.terminated, 1); assert.equal(git(join(w.root, 'hq.git'), 'show', only + ':only'), 'only');
  }),
  'five unanswered checks never terminate': () => world(async w => {
    burst(w); w.s.cut = true; for (let i = 0; i < 5; i++) { later(w, i); assert.equal((await w.tick(NONE))?.outcome, 'fail'); }
    assert.equal(w.s.terminated, 0); assert.ok(!existsSync(join(w.dir, 'checkpoints', HOST)));
  }),
  // 12-24 11:49: 80 checks waited, the plan had no row for them, and spots past their life were let go.
  'waiting checks keep a spot past its life when the plan has no row for them': () => world(async w => {
    const old = () => { w.put('ready'); const f = loadFleet(w.root); Object.assign(f.workers[0]!, { stage: 'pregate', roles: ['gate', 'test'], firstWorkAt: '2026-12-21T14:00:00.000Z' }); saveFleet(w.deps, f); };
    const said = () => JSON.parse(readFileSync(join(w.dir, 'candidates.json'), 'utf8')).candidates.find((c: { action: string }) => c.action === 'retire');
    old(); assert.equal(await w.tick(NONE, undefined, { deskChecksQueued: 80 }), null);
    assert.equal(w.s.terminated, 0); assert.equal(w.row().state, 'ready'); assert.match(said().deny, /80 checks wait/);
    // One machine is enough for one check: a second free one past its life may go.
    const f = loadFleet(w.root); f.workers.push({ ...f.workers[0]!, host: 'second', instanceId: 'i-2' }); saveFleet(w.deps, f);
    await w.tick(NONE, undefined, { deskChecksQueued: 1 }).catch(() => null);
    const all = JSON.parse(readFileSync(join(w.dir, 'candidates.json'), 'utf8')).candidates.filter((c: { action: string }) => c.action === 'retire');
    assert.deepEqual(all.map((c: { allowed: boolean }) => c.allowed).sort(), [false, true]);
  }),
  'no waiting check, or a line that could not be read, lets a spot past its life go as before': () => world(async w => {
    for (const more of [{ deskChecksQueued: 0 }, {}]) {
      w.put('ready'); const f = loadFleet(w.root); Object.assign(f.workers[0]!, { stage: 'pregate', roles: ['gate', 'test'], firstWorkAt: '2026-12-21T14:00:00.000Z' }); saveFleet(w.deps, f);
      const before = w.s.terminated; assert.equal((await w.tick(NONE, undefined, more))?.outcome, 'ok'); assert.equal(w.s.terminated, before + 1);
    }
  }),
  'ready supply with demand stays': () => world(async w => {
    w.put('ready'); assert.equal(await w.tick(demand(1)), null); assert.equal(w.s.terminated, 0);
  }),
};
export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'SPOT-LEAVING-GOES', title: 'A leaving spot works again or goes away with its work', async run(ctx) {
  for (const [name, scene] of Object.entries(leavingScenes)) { await scene(); ctx.recorder.event('spot-leaving', { scene: name }); }
  return { ok: true };
} }];
