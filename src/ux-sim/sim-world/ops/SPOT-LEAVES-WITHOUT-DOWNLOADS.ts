import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, statSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { snapshotCheckpoint } from '../../../worker/spot-checkpoint.js';
import { downloadPaths } from '../../../worker/spot-downloads.js';
import { checkBeforeRetire, keepBeforeDelete } from '../../../res-graphs/spot-retire-guard.js';
import type { SimWorldScenario } from '../types.js';
import { HOST, git, world } from './spot-retire-keeps-work.js';

const runtime = '.local-browser-runtime', zip = runtime + '/electron.zip', ref = 'refs/elanous-checkpoint/run';
type World = Parameters<Parameters<typeof world>[0]>[0];
async function check(w: World, drop = false) {
  const events: Record<string, unknown>[] = [];
  const hold = await keepBeforeDelete({ dir: w.dir, now: w.s.now, doors: w.deps.keepWork!, limit: w.deps.policy.retireCheck,
    event: row => events.push(row), ssh: async (...args) => {
      const result = await w.deps.readiness!.ssh(...args);
      return drop ? { ...result, stdout: result.stdout.replace(/^downloads .+$/m, '') } : result;
    } }, HOST);
  return { hold, row: (kind: string) => events.find(e => e.kind === kind)! };
}
function empty(w: World) {
  w.s.tmp = join(w.home, 'tmp');
  const folder = join(w.s.tmp, 'excl-test');
  mkdirSync(join(folder, '.git'), { recursive: true });
  return folder;
}
function checkpoint(w: World, mb = 0) {
  const file = join(w.repo, zip);
  mkdirSync(join(w.repo, runtime), { recursive: true });
  writeFileSync(file, 'runtime');
  if (mb) truncateSync(file, mb * 1024 * 1024);
  writeFileSync(join(w.repo, 'source'), 'only here');
  git(w.repo, 'add', '-A');
  const tip = git(w.repo, 'commit-tree', git(w.repo, 'write-tree'), '-p', 'HEAD', '-m', 'snapshot');
  git(w.repo, 'update-ref', ref, tip);
  git(w.repo, 'restore', '--staged', '--worktree', '.');
  return tip;
}
export const cases = {
  'empty temporary git folder': () => world(async w => {
    const folder = empty(w), r = await check(w);
    assert.equal(r.hold, null);
    assert.equal(r.row('empty-git').folder, folder);
  }),
  'sibling reaches HQ': () => world(async w => {
    writeFileSync(join(empty(w), 'note'), 'unique');
    const r = await check(w);
    assert.equal(r.hold, null);
    const archives = r.row('keep-unread-archived').archives as { file: string }[];
    assert.equal(execFileSync('tar', ['-xOf', archives[0]!.file, 'excl-test/note'], { encoding: 'utf8' }), 'unique');
  }),
  'a git folder that holds anything stays': () => world(async w => {
    writeFileSync(join(empty(w), '.git/config'), '[core]');
    assert.match((await check(w)).hold!, /could not be read/);
  }),
  'a committed file with a download name stays in the snapshot': () => world(async w => {
    const base = git(w.repo, 'rev-parse', 'HEAD');
    mkdirSync(join(w.repo, runtime));
    writeFileSync(join(w.repo, zip), 'committed');
    git(w.repo, 'add', '-A'); git(w.repo, 'commit', '-qm', 'ours');
    writeFileSync(join(w.repo, 'more'), 'work');
    const snap = snapshotCheckpoint({ goalId: 'run', baseSha: base, refPrefix: 'refs/elanous-checkpoint/',
      reason: 'interval', tmpIndex: join(w.root, 'idx'), git: (args, env) => execFileSync('git', [...args], { cwd: w.repo, env: { ...process.env, ...env }, encoding: 'utf8' }) });
    assert.ok(snap.head, snap.line);
    assert.equal(git(w.repo, 'show', snap.head + ':' + zip), 'committed');
    assert.equal((await check(w)).hold, null);
    assert.equal(git(join(w.root, 'hq.git'), 'show', snap.head + ':' + zip), 'committed');
  }),
  'broken object store stays': () => world(async w => {
    mkdirSync(join(empty(w), '.git/objects'));
    assert.match((await check(w)).hold!, /could not be read/);
  }),
  '340 MiB checkpoint is copied and accounted for': () => world(async w => {
    const original = checkpoint(w, 340), r = await check(w), hq = join(w.root, 'hq.git');
    assert.equal(r.hold, null);
    const list = JSON.parse(readFileSync(String(r.row('downloads-listed').file), 'utf8'));
    assert.equal(list.original, original);
    assert.deepEqual(list.files, [{ path: zip, size: 340 * 1024 * 1024, blob: git(w.repo, 'rev-parse', original + ':' + zip) }]);
    assert.equal(git(hq, 'show', list.copy + ':source'), 'only here');
    assert.equal(git(hq, 'ls-tree', list.copy, zip), '');
    assert.equal(git(hq, 'log', '-1', '--format=%P %B', list.copy), git(w.repo, 'log', '-1', '--format=%P %B', original));
    assert.ok(statSync((r.row('checkpoint').files as string[])[0]!).size < 32 * 1024 * 1024);
  }),
  // 12-25: the note a run leaves stands on its checkpoint and brought the 340 MB back in.
  'a note on the checkpoint does not bring the downloads back': () => world(async w => {
    const original = checkpoint(w, 340);
    const note = git(w.repo, 'commit-tree', original + '^{tree}', '-p', original, '-m', '{"v":1}');
    git(w.repo, 'update-ref', ref + '.note', note);
    const r = await check(w), hq = join(w.root, 'hq.git');
    assert.equal(r.hold, null);
    const lists = readFileSync(String(r.row('downloads-listed').file), 'utf8').trim().split('\n').map(l => JSON.parse(l));
    assert.deepEqual(lists.map(l => l.original).sort(), [original, note].sort());
    const copy = (sha: string) => lists.find(l => l.original === sha).copy as string;
    assert.equal(git(hq, 'rev-parse', copy(note) + '^'), copy(original));
    assert.equal(git(hq, 'log', '-1', '--format=%B', copy(note)), '{"v":1}');
    assert.equal(git(hq, 'show', copy(note) + ':source'), 'only here');
    assert.ok(statSync((r.row('checkpoint').files as string[])[0]!).size < 32 * 1024 * 1024);
  }),
  'a linked .git is read as before': () => world(async w => {
    w.s.tmp = join(w.home, 'tmp');
    mkdirSync(w.s.tmp, { recursive: true });
    mkdirSync(join(w.home, 'linked'));
    symlinkSync(join(w.repo, '.git'), join(w.home, 'linked/.git'));
    assert.equal((await check(w)).hold, null);
  }),
  // 12-27: a cut-off test left a commit with the whole source, by nobody's address. It is not work, and it kept idle machines.
  'a copy of the source that a test made does not keep the spot, the work beside it is saved': () => world(async w => {
    const mine = checkpoint(w), author = (mail: string) => ['-c', 'user.name=Release Fixture', '-c', 'user.email=' + mail];
    writeFileSync(join(w.repo, 'source.bin'), randomBytes(33 * 1024 * 1024));
    git(w.repo, 'add', '-A');
    const tree = git(w.repo, 'write-tree');
    git(w.repo, 'restore', '--staged', '.'); rmSync(join(w.repo, 'source.bin'));
    const root = git(w.repo, ...author('release-fixture@example.invalid'), 'commit-tree', tree, '-m', 'fixture');
    git(w.repo, 'update-ref', 'refs/heads/census-source', git(w.repo, ...author('test@example.com'), 'commit-tree', tree, '-p', root, '-m', 'version'));
    const r = await check(w), hq = join(w.root, 'hq.git');
    assert.equal(r.hold, null);
    assert.equal((r.row('test-made-left').commits as string[]).length, 1);
    // Without its downloads the commit has another number at HQ; the list says which.
    const listed = readFileSync(String(r.row('downloads-listed').file), 'utf8').trim().split('\n').map(l => JSON.parse(l)).find(l => l.original === mine);
    assert.equal(git(hq, 'show', listed.copy + ':source'), 'only here');
  }),
  "a person's commit and a person's open file on top of a test's copy are both saved": () => world(async w => {
    const by = (mail: string) => ['-c', 'user.name=N', '-c', 'user.email=' + mail];
    const tree = git(w.repo, 'rev-parse', 'HEAD^{tree}');
    const root = git(w.repo, ...by('release-fixture@example.invalid'), 'commit-tree', tree, '-m', 'fixture');
    const mine = git(w.repo, ...by('p@person.test'), 'commit-tree', tree, '-p', root, '-m', 'by a person');
    git(w.repo, 'update-ref', 'refs/heads/mine', mine);
    const open = join(w.home, 'open');
    git(w.repo, 'worktree', 'add', '-q', '--detach', open, root);
    writeFileSync(join(open, 'note'), 'not committed');
    const r = await check(w), hq = join(w.root, 'hq.git');
    assert.equal(r.hold, null);
    assert.equal(git(hq, 'log', '-1', '--format=%B', mine), 'by a person');
    const tips = git(hq, 'for-each-ref', '--format=%(objectname)').split('\n');
    assert.ok(tips.some(tip => { try { return git(hq, 'show', tip + ':note') === 'not committed'; } catch { return false; } }));
  }),
  'the same large commit by a person keeps the spot': () => world(async w => {
    writeFileSync(join(w.repo, 'source.bin'), randomBytes(33 * 1024 * 1024));
    git(w.repo, 'add', '-A');
    const tree = git(w.repo, 'write-tree');
    git(w.repo, 'restore', '--staged', '.'); rmSync(join(w.repo, 'source.bin'));
    git(w.repo, 'update-ref', 'refs/heads/mine', git(w.repo, '-c', 'user.name=P', '-c', 'user.email=p@example.com', 'commit-tree', tree, '-m', 'mine'));
    assert.match((await check(w)).hold!, /too large/);
  }),
  'oversize work stays with the five largest names': () => world(async w => {
    checkpoint(w);
    writeFileSync(join(w.repo, 'unique.bin'), randomBytes(33 * 1024 * 1024));
    for (let i = 1; i <= 5; i++) writeFileSync(join(w.repo, 'small'+i), 'x'.repeat(i));
    const r = await check(w);
    assert.match(r.hold!, /too large/);
    const left = r.row('keep-held').left as string[];
    assert.match(left[0]!, /^34603008 blob unique.bin$/);
    assert.equal(left.filter(l => l.includes(' blob ')).length, 5);
  }),
  'an install without the list keeps the spot and still saves everything': () => world(async w => {
    const missing = () => downloadPaths(join(w.root, 'no-policies')), limit = { ...w.deps.policy.retireCheck, downloads: missing };
    let asked = 0;
    const r = await checkBeforeRetire(async (...a) => { asked++; return w.deps.readiness!.ssh(...a); }, HOST, w.dir, limit, w.deps.keepWork!);
    assert.match('hold' in r ? r.hold : '', /list of downloads could not be read.*ENOENT/);
    assert.equal(asked, 0);
    mkdirSync(join(w.root, 'old'));
    writeFileSync(join(w.root, 'old/guardian-spot-workers.yaml'), 'retire_check: { max_checkpoint_mb: 32 }');
    assert.throws(() => downloadPaths(join(w.root, 'old')), /Invalid retire_check.downloads/);
    mkdirSync(join(w.repo, runtime));
    writeFileSync(join(w.repo, zip), 'runtime');
    const snap = snapshotCheckpoint({ goalId: 'run', baseSha: git(w.repo, 'rev-parse', 'HEAD'), refPrefix: 'refs/elanous-checkpoint/', downloads: missing,
      reason: 'interval', tmpIndex: join(w.root, 'idx'), git: (args, env) => execFileSync('git', [...args], { cwd: w.repo, env: { ...process.env, ...env }, encoding: 'utf8' }) });
    assert.ok(snap.head, snap.line);
    assert.equal(git(w.repo, 'show', snap.head + ':' + zip), 'runtime');
  }),
  // 12-25: b30825cd left with 33 commits in five bundles, and one of the 33 had a name at HQ.
  'two repositories keep their names at an HQ that prunes': () => world(async w => {
    const hq = join(w.root, 'hq.git'), tips = ['repo', 'second'].map(name => {
      const at = join(w.home, name);
      if (name === 'second') git(w.home, 'clone', '-q', join(w.root, 'origin.git'), name);
      writeFileSync(join(at, 'mine'), name);
      git(at, 'add', '-A'); git(at, 'commit', '-qm', name);
      return git(at, 'rev-parse', 'HEAD');
    });
    git(hq, 'config', 'fetch.prune', 'true');
    const r = await check(w);
    assert.equal(r.hold, null);
    assert.ok((r.row('checkpoint').files as string[]).length >= 2);
    for (const tip of tips) assert.match(git(hq, 'for-each-ref', '--points-at', tip, 'refs/op-keep/spot'), /refs\/op-keep/);
  }),
  'lost manifest keeps the spot': () => world(async w => {
    checkpoint(w);
    assert.match((await check(w, true)).hold!, /list missing/);
  }),
  'tracked edit survives both writers and untracked runtime is listed': () => world(async w => {
    mkdirSync(join(w.repo, runtime));
    writeFileSync(join(w.repo, zip), 'base');
    git(w.repo, 'add', '.'); git(w.repo, 'commit', '-qm', 'base');
    writeFileSync(join(w.repo, zip), 'edited');
    writeFileSync(join(w.repo, runtime, 'run.AppImage'), 'download');
    const snap = snapshotCheckpoint({ goalId: 'run', baseSha: git(w.repo, 'rev-parse', 'HEAD'), refPrefix: 'refs/elanous-checkpoint/',
      reason: 'interval', tmpIndex: join(w.root, 'idx'), git: (args, env) => execFileSync('git', [...args], { cwd: w.repo, env: { ...process.env, ...env }, encoding: 'utf8' }) });
    assert.ok(snap.head, snap.line);
    assert.equal(git(w.repo, 'ls-tree', '-r', '--name-only', ref, runtime), zip);
    const r = await check(w), hq = join(w.root, 'hq.git');
    assert.equal(r.hold, null);
    assert.equal(git(hq, 'show', snap.head + ':' + zip), 'edited');
    const list = JSON.parse(readFileSync(String(r.row('downloads-listed').file), 'utf8'));
    assert.equal(list.files[0].path, runtime + '/run.AppImage');
    assert.equal(git(hq, 'show', list.copy + ':' + zip), 'edited');
  }),
  'ordinary branch sharing a checkpoint stays whole': () => world(async w => {
    const original = checkpoint(w);
    git(w.repo, 'branch', 'ordinary', original);
    assert.equal((await check(w)).hold, null);
    assert.equal(git(join(w.root, 'hq.git'), 'show', original + ':' + zip), 'runtime');
  }),
};
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SPOT-LEAVES-WITHOUT-DOWNLOADS', title: 'Retire only after HQ verifies all unique work and the download list',
  async run(ctx) {
    for (const [name, scene] of Object.entries(cases)) { await scene(); ctx.recorder.event('spot-retire', { scene: name }); }
    return { ok: true };
  },
}];
