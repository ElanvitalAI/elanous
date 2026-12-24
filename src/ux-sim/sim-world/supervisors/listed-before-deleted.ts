// LISTED-BEFORE-DELETED · test universe, synthetic folders: the real pass, the real list file, a real git repository for the source trees.
// S: 12-23 20:15 the preview of one server showed four finished folders. The clean-up was turned on for it and deleted six.
// Q: the pass is told the disk line and the preview was not. Can a pass still delete a folder that no list has shown?
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, utimesSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { loadHandWtAgePolicy, runHandWtAge } from '../../../kit/reap/hand-wt-age.js';
import { openDeletionList } from '../../../kit/reap/listed-first.js';
import { reclaimWorktrees } from '../../../kit/reap/worktree-reclaim.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const NOW = Date.parse('2026-12-23T11:19:35Z'), MIN = 60_000, GB = 1024; // not-policy: the scene's clock, MB in a GB
const policy = loadHandWtAgePolicy(), WAIT = policy.listedForMin;

function folder(home: string, name: string): string {
  const dir = join(home, 'fleet-work', name), files = ['goals.json', 'batch.rc'].map(f => join(dir, f)), old = new Date(NOW - 9 * 60 * MIN);
  mkdirSync(dir, { recursive: true });
  for (const f of files) writeFileSync(f, '{}');
  for (const f of [...files, dir]) utimesSync(f, old, old);
  return dir;
}
/** What `eln hand workspace gc --worktrees` does with the list: open it, run, and save it when the pass deletes. */
function gc(home: string, afterMin: number, o: { apply: boolean; line?: number; busy?: string[] }) {
  const root = join(home, 'hands'), now = new Date(NOW + afterMin * MIN); mkdirSync(root, { recursive: true });
  const list = openDeletionList(join(home, 'listed.json'), now, WAIT);
  const r = runHandWtAge({ root, homeDir: home, apply: o.apply, policy, list, ...(o.line ? { fleetBelowMb: o.line * GB } : {}) }, {
    now: () => now, freeMb: () => 36 * GB, busyPaths: () => o.busy ?? [], git: () => ({ status: 0, stdout: '' }),
    removeDir: path => { rmSync(path, { recursive: true, force: true }); return true; } });
  if (o.apply) list.save();
  return r;
}

const scenes: Record<string, (dir: string) => void> = {
  'a pass with the disk line deletes nothing that the preview without it did not show': home => {
    const dir = folder(home, 'fc-20261222-1');
    assert.deepEqual(gc(home, 0, { apply: false }).removed, []);
    const first = gc(home, 5, { apply: true, line: 60 });
    assert.deepEqual([first.removed, first.waiting, existsSync(dir)], [[], [dir], true]);
    // It is on the list now, for people to read. A pass soon after still leaves it.
    assert.deepEqual([gc(home, 5 + WAIT - 1, { apply: true, line: 60 }).removed, existsSync(dir)], [[], true]);
    assert.deepEqual([gc(home, 5 + WAIT, { apply: true, line: 60 }).removed, existsSync(dir)], [[dir], false]);
  },
  'the pass after the wait deletes exactly what the pass before it named': home => {
    const dir = folder(home, 'fc-20261222-2');
    assert.deepEqual(gc(home, 0, { apply: true, line: 60 }).waiting, [dir]);
    const later = folder(home, 'fc-20261222-3');   // finished after that pass
    assert.deepEqual([gc(home, WAIT, { apply: true, line: 60 }).removed, existsSync(later)], [[dir], true]);
  },
  'another folder under a listed name was never listed': home => {
    const dir = folder(home, 'fc-20261222-4');
    gc(home, 0, { apply: true, line: 60 });
    renameSync(dir, join(home, 'moved')); folder(home, 'fc-20261222-4');
    assert.deepEqual([gc(home, WAIT, { apply: true, line: 60 }).removed, existsSync(dir)], [[], true]);
  },
  'a listed folder that works again is left, and an unreadable list deletes nothing': home => {
    const dir = folder(home, 'fc-20261222-5');
    gc(home, 0, { apply: true, line: 60 });
    assert.deepEqual(gc(home, WAIT, { apply: true, line: 60, busy: [dir] }).removed, []);
    writeFileSync(join(home, 'listed.json'), '{ half a fi');
    assert.deepEqual([gc(home, WAIT, { apply: true, line: 60 }).removed, existsSync(dir)], [[], true]);
  },
  'the checkouts of the source repository follow the same list': home => {
    const repo = join(home, 'repo'), tree = join(home, 'tree'); mkdirSync(repo, { recursive: true });
    const git = (...a: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=sim', '-c', 'user.email=sim@sim', ...a], { encoding: 'utf8' }).trim();
    git('init', '-q'); writeFileSync(join(repo, 'a'), 'a'); git('add', 'a'); git('commit', '-qm', 'a'); git('worktree', 'add', '-q', '--detach', tree);
    const run = (afterH: number) => {
      const nowMs = Date.now() + afterH * 60 * MIN, list = openDeletionList(join(home, 'listed.json'), new Date(nowMs), WAIT);
      const r = reclaimWorktrees({ repoGit: join(repo, '.git'), originMain: git('rev-parse', 'HEAD'), stateRoot: home, apply: true, nowMs, list, cwds: () => [],
        policy: { minAgeH: 1, maxPerRun: 5, keepPrefixes: [], countMax: 5 } });
      list.save(); return r;
    };
    assert.deepEqual([run(3).kept['not listed before'], existsSync(tree)], [1, true]);
    assert.deepEqual([run(3 + WAIT / 60).removed.length, existsSync(tree)], [1, false]);
  },
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LISTED-BEFORE-DELETED', title: 'A clean-up deletes only what an earlier pass named',
  async run(ctx) {
    try {
      for (const [i, [name, scene]] of Object.entries(scenes).entries()) {
        const dir = join(ctx.universeRoot, `list-${i}`); mkdirSync(dir, { recursive: true });
        try { scene(dir); } catch (error) { throw new Error(`${name}: ${String(error)}`); }
        ctx.recorder.event('deletion-list', { scene: name });
      }
      return { ok: true };
    } catch (error) { return simWorldFailure(String(error)); }
  },
}];
