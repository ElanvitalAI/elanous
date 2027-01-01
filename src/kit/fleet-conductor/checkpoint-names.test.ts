import { afterEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { busyWith, fetchMark, looseNames, packNames, quietTime } from './checkpoint-roll-up.js';
import { loadSpotCheckpointPolicy, spotCheckpointPolicyPath } from '../../worker/spot-checkpoint.js';

const dirs: string[] = [], NOON = new Date('2027-01-01T03:00:00Z'), free = { now: NOON, busy: () => '' };
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const git = (dir: string, ...args: string[]) => { const r = spawnSync('git', ['--git-dir', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.test', ...args], { encoding: 'utf8' }); if (r.status !== 0) throw new Error(r.stderr); return r.stdout.trim(); };
function store(names = 40) {
  const root = mkdtempSync(join(tmpdir(), 'ckpt-names-')), dir = join(root, 'store'); dirs.push(root);
  spawnSync('git', ['init', '-q', '--bare', dir]);
  const tree = git(dir, 'mktree', '--missing'), ids = [0, 1].map(i => git(dir, 'commit-tree', tree, '-m', `c${i}`));
  for (let i = 0; i < names; i++) git(dir, 'update-ref', `refs/spot-checkpoint/s${i % 3}/G-${i}`, ids[i % 2]!);
  return { dir, ids, all: () => git(dir, 'for-each-ref', '--format=%(objectname) %(refname)') };
}
const lists = (dir: string) => readdirSync(dir).filter(f => f.startsWith('names-before-'));

test('all names go into one file and stay the same; the list with every commit is there before', () => {
  const s = store(), before = s.all();
  const r = packNames(s.dir, free);
  expect(r).toMatchObject({ names: 40, loose: { before: 40, after: 0 }, restored: [], wrong: [] });
  expect(s.all()).toBe(before); expect(readFileSync(join(s.dir, lists(s.dir)[0]!), 'utf8').trim()).toBe(before);
  // names go on as before: a new one, one that moves, one that goes
  git(s.dir, 'update-ref', 'refs/spot-checkpoint/s0/G-0', s.ids[1]!); git(s.dir, 'update-ref', '-d', 'refs/spot-checkpoint/s1/G-1'); git(s.dir, 'update-ref', 'refs/spot-checkpoint/s9/NEW', s.ids[0]!);
  expect(s.all().split('\n')).toHaveLength(40); expect(looseNames(s.dir)).toBe(2);
});

test('a name that was lost or moved in the packing is put back from the list and reported', () => {
  const s = store(), before = s.all();
  const r = packNames(s.dir, { ...free, pack: dir => { git(dir, 'pack-refs', '--all'); git(dir, 'update-ref', '-d', 'refs/spot-checkpoint/s0/G-3'); git(dir, 'update-ref', 'refs/spot-checkpoint/s1/G-4', s.ids[1]!); return { status: 0, stderr: '' }; } });
  expect(r).toMatchObject({ restored: ['refs/spot-checkpoint/s0/G-3', 'refs/spot-checkpoint/s1/G-4'], wrong: [] });
  expect(s.all()).toBe(before);
});

test('it waits for the cut, for a land and an install, for a fetch, and for a list of programs it cannot read; then no name is touched and no list written', () => {
  const s = store();
  expect(['2026-12-31T17:29:00Z', '2026-12-31T17:30:00Z', '2026-12-31T21:59:00Z', '2026-12-31T22:00:00Z'].map(t => quietTime(new Date(t)))).toEqual([false, true, true, false]);
  expect(packNames(s.dir, { ...free, now: new Date('2026-12-31T18:00:00Z') })).toMatchObject({ left: expect.stringContaining('02:30') });
  expect(packNames(s.dir, { ...free, busy: () => 'pr land' })).toEqual({ left: '«pr land» runs' });
  expect(packNames(s.dir, { ...free, busy: () => null })).toMatchObject({ left: expect.stringContaining('could not be read') });
  const end = fetchMark(s.dir); expect(packNames(s.dir, { ...free, waitMs: 0 })).toEqual({ left: 'no moment without a fetch' }); end();
  expect([looseNames(s.dir), lists(s.dir)]).toEqual([40, []]);
  const said = (stdout: string, status = 0) => busyWith(() => ({ status, stdout }) as ReturnType<typeof spawnSync> & { stdout: string } as never);
  expect([said('bash\nbun x pr land 12'), said('eln self update'), said('bash\nvim landing.md'), said('', 0), said('x', 1)]).toEqual(['pr land', 'self update', '', null, null]);
});

test('a failed packing says so, three lists stay, and as shipped it is off', () => {
  const s = store(4);
  expect(packNames(s.dir, { ...free, pack: () => ({ status: 128, stderr: 'fatal: Unable to create packed-refs.lock' }) })).toEqual({ left: 'pack-refs: fatal: Unable to create packed-refs.lock' });
  for (let i = 1; i <= 4; i++) packNames(s.dir, { ...free, now: new Date(+NOON + i * 60_000) });
  expect(lists(s.dir)).toHaveLength(3);
  const shipped = resolve(import.meta.dir, '../../..');
  expect(loadSpotCheckpointPolicy(spotCheckpointPolicyPath(shipped)).hq.packNamesFrom).toBe(0);
  mkdirSync(join(s.dir, 'graphs/policies'), { recursive: true });
  const file = join(s.dir, 'graphs/policies/spot-checkpoint.yaml'); writeFileSync(file, readFileSync(spotCheckpointPolicyPath(shipped), 'utf8').replace('pack_names_from: 0', 'pack_names_from: 5000'));
  expect(loadSpotCheckpointPolicy(file).hq.packNamesFrom).toBe(5000);
});
