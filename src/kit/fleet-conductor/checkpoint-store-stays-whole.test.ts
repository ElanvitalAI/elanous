import { afterEach, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { brokenNames, clearCutFetches, fetchMark, joinPacks, packsToJoin, storeLock } from './checkpoint-roll-up.js';
import { checkpointPass, emptyCheckpointState, liveFetchCheckpoints, intakeState, liveFetchCheckpointsAsync, noIntake } from './spot-checkpoint-hq.js';
import { loadSpotCheckpointPolicy, spotCheckpointPolicyPath } from '../../worker/spot-checkpoint.js';

const policy = loadSpotCheckpointPolicy(spotCheckpointPolicyPath(resolve(import.meta.dir, '../../..'))), P = policy.capsule.refPrefix, KEPT = policy.hq.fetchRefPrefix;
const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

/** Real git: HQ's repository, two servers with work, and the store that borrows from HQ. */
function world() {
  const root = mkdtempSync(join(tmpdir(), 'ckpt-whole-')); dirs.push(root);
  const hq = join(root, 'hq'), store = join(root, 'store');
  const git = (dir: string, ...args: string[]) => {
    const r = spawnSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.test', ...args], { encoding: 'utf8' });
    if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
    return r.stdout.trim();
  };
  mkdirSync(hq); git(hq, 'init', '-q'); git(hq, 'commit', '-q', '--allow-empty', '-m', 'main');
  for (const s of ['a', 'b']) git(root, 'clone', '-q', hq, join(root, s));
  const save = (s: string, goal: string, text: string) => {
    const at = join(root, s); writeFileSync(join(at, goal), text.repeat(50)); git(at, 'add', '.'); git(at, 'commit', '-q', '-m', text); git(at, 'update-ref', `${P}${goal}`, 'HEAD');
    return git(at, 'rev-parse', 'HEAD');
  };
  const input = (s: string) => ({ policy, storeAbs: store, objectsFromAbs: hq, remoteRepo: '', url: () => join(root, s), packs: 10_000 });
  const pull = (s: string) => { const r = liveFetchCheckpoints(s, input(s)); return r.ok ? { heads: Object.fromEntries(r.refs.map(x => [x.goal, x.head])), setAside: r.setAside } : { failed: r.detail }; };
  const packs = () => readdirSync(join(store, 'objects', 'pack')).filter(f => f.endsWith('.pack'));
  return { root, hq, store, git, save, pull, packs, input };
}
const loseObject = (store: string, sha: string) => rmSync(join(store, 'objects', sha.slice(0, 2), sha.slice(2)));

test('one save whose object is gone stops no other server: it is named, written down, and comes in again', () => {
  const w = world();
  const a1 = w.save('a', 'A-1', 'one'), a2 = w.save('a', 'A-2', 'two');
  const b1 = w.save('b', 'B-1', 'one');
  expect(w.pull('a')).toEqual({ heads: { 'A-1': a1, 'A-2': a2 }, setAside: undefined });
  w.pull('b');
  loseObject(w.store, a2);
  const broken = { ref: `${KEPT}a/A-2`, head: a2 };
  expect(brokenNames(w.store)).toEqual([broken]);
  const b2 = w.save('b', 'B-2', 'two');
  // the pull of the other server does not read that name at all (A-PULL-READS-NO-OTHER-NAME)
  expect(w.pull('b')).toEqual({ heads: { 'B-1': b1, 'B-2': b2 }, setAside: undefined });
  expect(w.pull('a')).toEqual({ heads: { 'A-1': a1, 'A-2': a2 }, setAside: [broken] });
  expect(JSON.parse(readFileSync(join(w.store, 'broken-names.jsonl'), 'utf8'))).toMatchObject(broken);
  expect(brokenNames(w.store)).toEqual([]);
});

test('a fetch reads no name of the store: it runs in the repository beside it, and what it brings is whole in the store', () => {
  const w = world(); w.save('a', 'A-1', 'one'); w.pull('a');
  const beside = join(w.store, 'beside.git'), a2 = w.save('a', 'A-2', 'two');
  expect(w.pull('a')).toMatchObject({ heads: { 'A-2': a2 } });
  expect(w.git(beside, 'for-each-ref')).toBe(''); expect(w.git(w.store, 'show', `${a2}:A-2`)).toBe('two'.repeat(50));
  // the store alone holds it: what is beside it can go and is made again
  rmSync(beside, { recursive: true, force: true }); expect(w.git(w.store, 'cat-file', '-t', a2)).toBe('commit');
  const a3 = w.save('a', 'A-3', 'three'); expect(w.pull('a')).toMatchObject({ heads: { 'A-3': a3 } });
});

test('the server that owns the broken save is read as well', () => {
  const w = world();
  w.save('a', 'A-1', 'one'); const a2 = w.save('a', 'A-2', 'two'); w.pull('a');
  loseObject(w.store, a2);
  const a3 = w.save('a', 'A-3', 'three');
  expect(w.pull('a')).toMatchObject({ heads: { 'A-2': a2, 'A-3': a3 }, setAside: [{ head: a2 }] });
});

test('when HQ\'s own repository cannot be read, every name looks broken: none is taken away', () => {
  const w = world();
  w.git(join(w.root, 'a'), 'update-ref', `${P}A-0`, 'HEAD'); w.save('a', 'A-1', 'one'); w.pull('a');
  const names = w.git(w.store, 'for-each-ref');
  const lender = join(w.hq, '.git', 'objects'); writeFileSync(join(w.store, 'objects', 'info', 'alternates'), `${lender}-away\n`);
  w.save('a', 'A-2', 'two');
  expect(w.pull('a')).toHaveProperty('failed');
  writeFileSync(join(w.store, 'objects', 'info', 'alternates'), `${lender}\n`);
  expect(w.git(w.store, 'for-each-ref')).toBe(names);
});

test('the lock of a cut-off fetch on one name goes after an hour; a fresh one stays', () => {
  const w = world(); w.save('a', 'A-1', 'one'); w.pull('a');
  const again = w.save('a', 'A-1', 'again'), lock = join(w.store, `${KEPT}a/A-1.lock`);
  writeFileSync(lock, '');
  expect(w.pull('a')).toHaveProperty('failed'); expect(existsSync(lock)).toBe(true);
  utimesSync(lock, new Date(0), new Date(0));
  expect(w.pull('a')).toMatchObject({ heads: { 'A-1': again } }); expect(existsSync(lock)).toBe(false);
});

test('a roll-up keeps what HQ\'s repository also holds, so a later loss there breaks no name', () => {
  const w = world(); w.save('a', 'A-1', 'one'); w.pull('a'); w.git(w.store, 'config', 'fetch.unpackLimit', '1');
  const heads = [2, 3, 4].map(n => { const h = w.save('a', `A-${n}`, `save ${n}`); w.pull('a'); return h; });
  const lender = join(w.hq, '.git', 'objects');
  w.git(w.hq, '-c', 'fetch.unpackLimit=1', 'fetch', '-q', join(w.root, 'a'), `+${P}*:refs/tmp/*`);   // HQ has them too …
  expect(joinPacks(w.store)).toHaveProperty('joined');
  expect(w.packs().length).toBe(1);
  expect(w.git(w.store, 'count-objects')).toStartWith('0 objects');   // single files of small fetches as well
  for (const f of readdirSync(join(lender, 'pack'))) rmSync(join(lender, 'pack', f), { force: true });    // … and lets them go
  for (const h of heads) expect(w.git(w.store, 'cat-file', '-t', h)).toBe('commit');
  expect(brokenNames(w.store)).toEqual([]);
});

test('old packs step aside only while no fetch runs, and a fetch waits for that moment', async () => {
  const w = world(); w.save('a', 'A-1', 'one'); w.pull('a'); w.git(w.store, 'config', 'fetch.unpackLimit', '1');
  for (const n of [2, 3]) { w.save('a', `A-${n}`, `save ${n}`); w.pull('a'); }
  const before = w.packs();
  const end = fetchMark(w.store);
  expect(joinPacks(w.store, 0)).toEqual({ left: 'no moment without a fetch' });
  expect(before.every(p => w.packs().includes(p))).toBe(true);
  end();
  expect(joinPacks(w.store, 0)).toHaveProperty('joined');
  expect(w.packs().length).toBe(1);
  // the other way round
  const h = w.save('a', 'A-9', 'nine'); writeFileSync(storeLock(w.store), `${process.pid}\n`);
  const pulled = liveFetchCheckpointsAsync('a', w.input('a')); let done = false; void pulled.then(() => { done = true; });
  await new Promise(go => setTimeout(go, 1500)); // wait-reason: the fetch must still wait after its first question to the server
  expect([done, existsSync(join(w.store, `${KEPT}a/A-9`))]).toEqual([false, false]);
  rmSync(storeLock(w.store));
  const r = await pulled; expect(r.ok && r.refs.some(x => x.head === h)).toBe(true);
});

test('what a cut-off fetch left goes after an hour; a mark set by hand and a fresh file stay', () => {
  const w = world(); w.save('a', 'A-1', 'one'); w.pull('a');
  const dir = join(w.store, 'objects', 'pack'), old = new Date(0);
  const put = (name: string, text: string, at?: Date) => { writeFileSync(join(dir, name), text); if (at) utimesSync(join(dir, name), at, at); };
  put('tmp_pack_old', 'x', old); put('tmp_pack_new', 'x'); put('pack-1.keep', 'fetch-pack 99999999 on here\n', old); put('pack-2.keep', 'kept by hand', old); put('pack-3.keep', `fetch-pack ${process.pid} on here`, old);
  expect(clearCutFetches(w.store)).toBe(2);
  expect(readdirSync(dir).filter(f => /tmp_|keep/.test(f)).sort()).toEqual(['pack-2.keep', 'pack-3.keep', 'tmp_pack_new']);
});

test('which packs are joined: the small ones, never a big one for a few small ones', () => {
  const p = (...sizes: number[]) => packsToJoin(sizes.map((bytes, i) => ({ name: `${i}`, bytes }))).length;
  expect([p(), p(5), p(1, 1, 1, 1), p(1, 1, 1000), p(1, 2, 4, 1000, 900)]).toEqual([0, 0, 4, 2, 5]);
});

test('nothing came in from any server for half an hour while bodies run, until the next save', () => {
  const s = emptyCheckpointState(), at = (min: number) => new Date(Date.UTC(2026, 11, 29, 0, min));
  const l = { batches: { b1: { host: 'a', state: 'placed', ship: true, goals: ['G'] }, b2: { host: 'b', state: 'placed', ship: true, goals: [] } }, goals: { G: { status: 'placed', host: 'a' } } };
  let head: string | null = null;
  const pass = (min: number) => {
    const r = checkpointPass({ ledger: l, state: s, policy: policy.hq, now: at(min), ports: { goingAway: () => false, fetchCheckpoints: h =>
      h === 'b' ? { ok: false, detail: 'fetch: bad object' } : { ok: true, refs: head ? [{ goal: 'G', head, base: null, reason: null }] : [] } } });
    return noIntake(l, s, policy.hq, r.events, at(min));
  };
  expect([pass(0), pass(29)]).toEqual([null, null]);
  expect(pass(30)).toEqual({ minutes: 30, servers: 2, failed: 1, why: 'fetch: bad object' });
  head = '1'.repeat(40);
  expect([pass(70), pass(99), pass(100)?.minutes]).toEqual([null, null, 30]);
  s.hosts.b = { pulledAt: at(100).toISOString(), ok: true, refs: 0 };   // all are read, no body wrote anything: no fault
  expect(noIntake(l, s, policy.hq, [], at(101))).toBeNull();
  expect(noIntake({ batches: {}, goals: {} }, s, policy.hq, [], at(200))).toBeNull();
  expect(s.intake).toBeUndefined();
});

test('one word for the whole state: the same fault on another server is no news, another cause or extent is', () => {
  const x = (host: string, why = `fetch: bad object refs/spot-checkpoint/z/G-1 error: ${host}:repo did not send all`) => ({ host, why });
  const one = intakeState([x('spot-a')], 9, false);
  expect(intakeState([x('spot-b')], 9, false)).toBe(one);
  const several = intakeState([x('spot-a'), x('spot-b')], 9, false);
  expect(several).not.toBe(one);
  expect(intakeState([x('spot-a'), x('spot-b'), x('spot-c')], 9, false)).toBe(several);
  expect(new Set([one, several, intakeState([x('spot-a'), x('spot-b')], 2, false), intakeState([x('spot-a', 'timed out')], 9, false), intakeState([x('spot-a')], 9, true), intakeState([], 9, false)]).size).toBe(6);
});
