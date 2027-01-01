// ONLY-THE-WORK-IS-COMMITTED. S: a light body works in a copied folder; its commit was made by comparing two folders. Q: what else lies in such a folder? Its own
// logs, built files, the key file of a played desktop app: on 2027-01-01 84 pull requests carried `log/latest`, all their repairs waited for one another, and one
// carried seven key files of played apps. A: git's own rules and the list of names no commit may hold are asked before the commit; such a name reserves no file,
// and a head that brings one does not land. Real: git, the copied folder, the commit step, the reservations, the boarding check and the merge door.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { commitCowPlumbing, committableChanges, diffCowTree } from '../../../worker/capsule-cow.js';
import { appendHotRow } from '../../../kit/feature-overlap/hot-record.js';
import { dispatchOverlap } from '../../../kit/feature-overlap/inventory.js';
import { clashWithMain } from '../../../land-graph/train/clash-before-boarding.js';
import { runFilesBrought } from '../../../land-graph/train/parse-before-land.js';
import { FAST_CHECKS } from '../../../land-graph/train/fast-lane.js';
import { fixture } from '../land/BUNDLE-live-fixture.js';
import type { SimWorldScenario } from '../types.js';

const ID = 'ONLY-THE-WORK-IS-COMMITTED', KEY = 'scratch/desktop-secret-812.json';
const put = (root: string, files: Record<string, string>) => {
  for (const [file, text] of Object.entries(files)) { mkdirSync(dirname(join(root, file)), { recursive: true }); writeFileSync(join(root, file), text); }
};

export async function workScene(root: string) {
  const f = fixture(join(root, 'land')), base = { '.gitignore': 'log/\n*.pyc\n!widgets/log/\n', 'src/a.ts': 'export const a = 1;\n', 'src/old.ts': 'export const old = 1;\n', 'kept/list.pyc': 'held by main\n' };
  f.git('checkout', '-qB', 'start', f.main); put(f.repo, base); f.git('add', '-f', '.'); f.git('commit', '-qm', 'start'); const start = f.git('rev-parse', 'HEAD');
  const lower = join(root, 'lower'), cow = join(root, 'copy'); put(lower, base); put(cow, base);
  const noise = { 'log/latest': 'x', 'log/debug-1.log': 'x', 'tools/x.pyc': 'x', [KEY]: '{}', '\\tmp\\played\\.elanous\\desktop-secret-9.json': '{}' };
  const work = { 'src/a.ts': 'export const a = 2;\n', 'src/new.ts': 'export const b = 1;\n', 'widgets/log/view.ts': 'export const v = 1;\n', 'kept/list.pyc': 'changed by the body\n' };
  put(cow, { ...noise, ...work }); rmSync(join(cow, 'src/old.ts'));
  const raw = diffCowTree(lower, cow);
  assert.ok(Object.keys(noise).every(name => raw.added.includes(name)));

  // What is committed: the work, a file of main that happens to match a rule, a deletion; nothing else, also when the caller hands over everything.
  const change = committableChanges(f.repo, cow, raw);
  assert.deepEqual([...change.leftOut].sort(), Object.keys(noise).sort());
  const made = commitCowPlumbing({ repo: f.repo, baseSha: start, branch: 'capsule/one', cowDir: cow, changes: raw, message: 'work' });
  assert.deepEqual(f.git('diff', '--name-only', '--no-renames', start, made.commit).split('\n').sort(), [...Object.keys(work), 'src/old.ts'].sort());
  assert.deepEqual([...made.changedFiles].sort(), [...Object.keys(work), 'src/old.ts'].sort());
  // A body that left only such files behind has changed nothing.
  const idle = join(root, 'idle'); put(idle, { ...base, ...noise });
  const none = committableChanges(f.repo, idle, diffCowTree(lower, idle));
  assert.equal(none.added.length + none.modified.length + none.deleted.length, 0);
  // Git that cannot answer: no commit.
  assert.throws(() => committableChanges(join(root, 'no-repository'), cow, raw));

  // Two open pull requests hold the same log; only the source file they share keeps their repairs apart.
  const state = join(root, 'state'), at = '2027-01-01T04:00:00.000Z';
  appendHotRow(state, { at, kind: 'actual', cell: 'pr:71', pr: 71, head: 'a'.repeat(40), files: ['log/latest', KEY, 'src/a.ts'] });
  appendHotRow(state, { at, kind: 'actual', cell: 'pr:72', pr: 72, head: 'b'.repeat(40), files: ['log/latest', 'src/b.ts'] });
  appendHotRow(state, { at, kind: 'predict', cell: 'batch:1', pid: process.pid, files: ['log/latest', 'src/c.ts'] });
  const lanes = dispatchOverlap(state);
  assert.deepEqual([lanes.files({}, 71), lanes.files({}, 72), lanes.batchPaths], [['src/a.ts'], ['src/b.ts'], ['src/c.ts']]);

  // The door: a head made by the old commit step does not land, at boarding and under the merge lock; one with the work alone does.
  const bring = (name: string, files: Record<string, string>): string => {
    f.git('checkout', '-qB', name, f.main); put(f.repo, files); f.git('add', '-f', '.'); f.git('commit', '-qm', name); return f.git('rev-parse', 'HEAD');
  };
  const door = async (pr: number, files: Record<string, string>) => {
    const head = bring(`door-${pr}`, files), names = Object.keys(files); f.git('update-ref', `refs/pull/${pr}/head`, head);
    const landed = await f.ports.land({ ...f.cars[pr - 1]!, head, files: names }, { main: f.main, commit: head, prs: { [pr]: head }, checks: FAST_CHECKS });
    return { boarding: clashWithMain({ stateRoot: state, repo: f.repo }, pr, head), landed: landed.landed, detail: landed.detail };
  };
  const logs = await door(1, { 'src/one.ts': 'export const one = 1;\n', 'log/latest': 'x' });
  assert.match(logs.boarding!.join(), /1 file\(s\) that belong to no change, take them out: "log\/latest": log of the work folder/u);
  assert.equal(logs.landed, false); assert.match(logs.detail, /log\/latest/u);
  const key = await door(2, { [KEY]: '{}' });
  assert.equal(key.landed, false); assert.match(key.boarding!.join(), /desktop secret filename/u);
  const dots = clashWithMain({ stateRoot: state, repo: f.repo }, 4, bring('dots', { 'src/four.ts': 'export const four = 4;\n', '.played-build/a.json': '{}', '.played-build/b.json': '{}' }));
  assert.match(dots!.join(), /2 file\(s\) that belong to no change, take them out: "\.played-build\/a\.json": new dot folder at the top of the repository/u);
  // A dot folder that main has takes new files, and a dot file or a dot folder further down is no such folder.
  f.git('checkout', '-qB', 'dot-main', f.main); put(f.repo, { '.rules/a.md': 'a\n' }); f.git('add', '-f', '.'); f.git('commit', '-qm', 'main with a dot folder');
  const held = f.git('rev-parse', 'HEAD'); put(f.repo, { '.rules/b.md': 'b\n', '.editorconfig': 'x\n', 'apps/.kept/c.md': 'c\n' }); f.git('add', '-f', '.'); f.git('commit', '-qm', 'more rules');
  assert.deepEqual(runFilesBrought(args => spawnSync('git', [...args], { cwd: f.repo, encoding: 'utf8' }), held, f.git('rev-parse', 'HEAD')), []);
  const clean = await door(3, { 'three.txt': 'three\n', 'widgets/log/three.txt': 'three\n' });
  assert.deepEqual([clean.boarding, clean.landed], [null, true]);
  return { leftOut: change.leftOut.length, committed: made.changedFiles.length, refused: 2, landed: 1 };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: ID, title: 'A light body commits its work only, and a log or a key file neither holds up a repair nor lands',
  async run(ctx) { ctx.recorder.event('only-the-work', await workScene(ctx.universeRoot)); return { ok: true }; },
}];
