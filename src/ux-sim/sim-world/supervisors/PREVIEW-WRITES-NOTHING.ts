// PREVIEW-WRITES-NOTHING · test universe, a synthetic home: both commands of `eln hand workspace gc` as they are, on real folders and real git repositories.
// S: 12-24 a preview at headquarters put 22 folders of people at work on the list a pass deletes from an hour later.
// Q: people look when they like. Does a look leave everything as it was, and does a folder still go only after a pass named it?
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { handWorktreeAgeGc } from '../../../kit/hand-workspace/cli.js';
import { liveHandWtAgeDeps, loadHandWtAgePolicy } from '../../../kit/reap/hand-wt-age.js';
import { loadTestFolderPolicy, testFoldersCommand } from '../../../kit/reap/test-folders.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const MIN = 60_000, DAY = 24 * 60 * MIN, LINE_GB = 60, FREE_MB = 36 * 1024; // not-policy: the scene's clock and disk
const WAIT = loadHandWtAgePolicy().listedForMin;

/** Every file under a folder with its bytes and its time. A folder that is not there and an empty one differ. */
function bytesOf(root: string): Record<string, string> {
  if (!existsSync(root)) return { [root]: 'none' };
  return Object.fromEntries((readdirSync(root, { recursive: true }) as string[]).sort().map(name => {
    const s = statSync(join(root, name), { bigint: true });
    return [name, s.isDirectory() ? 'folder' : `${s.mtimeNs} ${s.ino} ${readFileSync(join(root, name)).toString('hex')}`];
  }));
}
/** One line that says both sides: the scene runner shows the first line of a failure. */
const line = (v: unknown) => JSON.stringify(v)?.replace(/"\/[^"]*\/(?:worktrees|test-folders)\/(?=[^"]+")/gu, '"');
const same = (what: string, got: unknown, want: unknown) => assert.ok(Bun.deepEquals(got, want), `${what}: got ${line(got)} want ${line(want)}`);
/** What the command prints. */
async function said(command: () => Promise<void>): Promise<Record<string, any>> {
  const write = process.stdout.write; let text = '';
  process.stdout.write = ((s: string | Uint8Array) => { text += String(s); return true; }) as typeof process.stdout.write;
  try { await command(); } finally { process.stdout.write = write; }
  return JSON.parse(text) as Record<string, any>;
}
const git = (cwd: string, ...a: string[]) => execFileSync('git', ['-C', cwd, '-c', 'user.name=sim', '-c', 'user.email=sim@sim', ...a], { encoding: 'utf8' }).trim();
const plain = (dir: string, ...files: string[]) => { mkdirSync(dir, { recursive: true }); for (const f of files) writeFileSync(join(dir, f), '{}'); return dir; };

interface Command { readonly dirs: string[]; readonly swap: string; readonly later: () => string; readonly run: (apply: boolean, minutes: number) => Promise<string[]> }

/** `gc --worktrees`: a hand's tree, a finished fleet folder and a checkout of the source repository. */
function workFolders(home: string, start: number): Command {
  const seed = join(home, 'seed'), hand = join(home, 'elanous-hq/hands/SIM/worktrees/done'), fleet = join(home, 'fleet-work'), source = join(home, 'source/elanous-agent');
  mkdirSync(seed, { recursive: true }); git(seed, 'init', '-q'); git(seed, 'commit', '-q', '--allow-empty', '-m', 'base');
  git(home, 'clone', '-q', '--bare', seed, join(home, 'origin.git')); git(seed, 'remote', 'add', 'origin', join(home, 'origin.git')); git(seed, 'worktree', 'add', '-q', '--detach', hand);
  mkdirSync(join(home, 'source'), { recursive: true }); git(home, 'clone', '-q', seed, source);
  const old = join(home, 'tmp-op-old'); git(source, 'worktree', 'add', '-q', '--detach', old);
  const batch = (n: number) => plain(join(fleet, `fc-20261224-${n}`), 'goals.json', 'batch.rc');
  return { dirs: [hand, batch(1), old], swap: batch(2), later: () => batch(3), run: async (apply, minutes) => {
    const now = () => new Date(start + minutes * MIN);
    const r = await said(() => handWorktreeAgeGc({ json: true, apply, allowedBy: 'host-room.yaml#clean=1', fleetBelowGb: String(LINE_GB), hqHost: 'sim-hq' }, { home, root: join(home, 'elanous-hq/hands'), host: 'sim-worker', source: { openHeads: () => new Set(), cwds: () => [] },
      deps: { ...liveHandWtAgeDeps, now, freeMb: () => FREE_MB, busyPaths: () => [],
        heldAtHq: (state, commit) => { liveHandWtAgeDeps.heldAtHq!(state, commit); return true; } } })); // HQ holds everything here; asking it is the real step, and it writes nothing either
    same('refused', r.refused, undefined);
    return [...r.removed, ...r.sourceWorktrees.flatMap((x: { removed: string[] }) => x.removed)].map((p: string) => p.replace('(dry) ', ''));
  } };
}
/** `gc --test-folders`. */
function testFolders(home: string, start: number): Command {
  const tmp = join(home, 'tmp'), make = (name: string) => plain(join(tmp, `elanous-test-${name}`), 'a.txt');
  return { dirs: [make('one'), make('two')], swap: make('swap'), later: () => make('later'), run: async (apply, minutes) => {
    const r = await said(() => testFoldersCommand({ json: true, apply }, { stateRoot: join(home, '.elanous'), policy: { ...loadTestFolderPolicy(), roots: [tmp], work_roots: [], sim_roots: [] },
      deps: { now: () => start + minutes * MIN, uid: process.getuid!(), inUse: () => '', freeBytes: () => 0 } }));
    same('refused', r.refused, undefined);
    return r.folders;
  } };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PREVIEW-WRITES-NOTHING', title: 'A preview of a clean-up leaves the state folder as it was, and only a pass names a folder',
  async run(ctx) {
    try {
      for (const [name, build] of Object.entries({ worktrees: workFolders, 'test-folders': testFolders })) {
        const home = join(ctx.universeRoot, name); mkdirSync(home, { recursive: true });
        const state = join(home, '.elanous'), c = build(home, Date.now() + 10 * DAY), all = [...c.dirs, c.swap].sort(), stand = () => all.filter(d => existsSync(d));
        /** A look at `minutes`: what it shows, and that not one byte or time of the state folder moved. */
        const look = async (minutes: number) => {
          const before = bytesOf(state), shown = (await c.run(false, minutes)).sort();
          same(`${name}: the state folder after a preview at ${minutes} min`, bytesOf(state), before);
          return shown;
        };
        // C1 the look shows every folder. A pass after the wait finds no name on the list: it names them and deletes none.
        same(`${name} C1 look`, await look(0), all);
        same(`${name} C1 pass`, [await c.run(true, WAIT + 1), stand()], [[], all]);
        // C2 a later look, now that a list and a receipt are there, shows a folder that finished since. It names nothing either.
        const late = c.later();
        same(`${name} C2 look`, await look(WAIT + 2), [...all, late].sort());
        // C3 a pass the wait later deletes what the first pass named, and nothing else: not the folder only the look showed, not another one under a listed name.
        renameSync(c.swap, `${c.swap}.moved`); mkdirSync(c.swap); for (const f of readdirSync(`${c.swap}.moved`)) writeFileSync(join(c.swap, f), '{}');
        const gone = (await c.run(true, 2 * WAIT + 2)).sort();
        ctx.recorder.event('preview.scene', { command: name, removed: gone.length, stands: [c.swap, late].map(d => existsSync(d)) });
        same(`${name} C3 pass`, [gone, c.dirs.filter(d => existsSync(d)), existsSync(c.swap), existsSync(late)], [[...c.dirs].sort(), [], true, true]);
      }
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error)); }
  },
}];
