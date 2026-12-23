// HAND-WORKSPACE kit — expectations are independent literals (rule 11): paths spelled out, not built from the kit.
import { afterEach, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  assertInsideHandRoot, ensureHandWorkspace, handRootChoice, handWorkspaceStatus, handWorktreePath, HandWorkspaceError, liveHandWorkspaceDeps,
  loadHandWorkspacePolicy, parseHandWorkspacePolicy, remoteEnsureCommand,
} from './index.js';
import { spawnElanousSync } from '../../instance/spawn-elanous.js';
import { resolveHandWorkRoots } from '../../instance/work-root.js';

const temps: string[] = [];
const freshHost = (): string => { const d = realpathSync(mkdtempSync(join(tmpdir(), 'hand-ws-'))); temps.push(d); return d; };
afterEach(() => { while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true }); });

const POLICY = parseHandWorkspacePolicy(`
version: 1
root: hands
host_roots: {}
layout: { work: work, tmp: tmp, logs: logs, worktrees: worktrees }
kinds: { tui: [work, tmp, logs], job: [work, tmp, logs], harness: [work, tmp, logs, worktrees], remote: [work, tmp, logs, worktrees] }
dir_mode: '0755'
min_free_mb: 1024
limits: { max_worktrees_per_seat: 2, max_seat_mb: 100 }
worktree_id_pattern: '^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$'
marker: .hand-workspace.json
legacy_roots: [work, tmp, worktrees]
`);

describe('HAND-WORKSPACE kit', () => {
  test('WORKER-WORKTREE-ON-DATA-DISK: shipped policy turns the data disk on, mount read from host-readiness.yaml', () => {
    const p = loadHandWorkspacePolicy();
    expect(p.dataDisk).toEqual({ on: true, dir: 'elanous-hands', mount: '/data' });
  });

  test('WORKER-WORKTREE-ON-DATA-DISK: a scratch HQ never asks the live disk probe; host_roots still wins over the disk', () => {
    const hq = freshHost();
    const p = { ...loadHandWorkspacePolicy(), hostRoots: { pinned: '/srv/hands' } };
    expect(handRootChoice({ hqRoot: hq, policy: p, host: 'other' })).toEqual({ root: `${hq}/hands`, source: 'hq', dataDisk: 'off', mount: '/data' });
    const yes = { isMountPoint: () => true, isWritable: () => true };
    expect(handRootChoice({ hqRoot: hq, policy: p, host: 'pinned', dataDisk: yes }).root).toBe('/srv/hands');
    expect(handRootChoice({ hqRoot: hq, policy: p, host: 'other', dataDisk: yes }).root).toBe('/data/elanous-hands');
    expect(handRootChoice({ hqRoot: hq, policy: POLICY, host: 'other', dataDisk: yes }).dataDisk).toBe('off');
  });

  test('the shipped policy parses: one root «hands» per host, fixed four-folder layout', () => {
    const p = loadHandWorkspacePolicy();
    expect(p.root).toBe('hands');
    expect(p.layout).toEqual({ work: 'work', tmp: 'tmp', logs: 'logs', worktrees: 'worktrees' });
    expect(p.kinds.job).toEqual(['work', 'tmp', 'logs']);
    expect(p.dirMode).toBe(0o755);
  });

  test('fresh host (no folders): a job child and a tui child start with rc 0 inside the seat\'s hand folder', () => {
    const home = freshHost();
    const work = `${home}/elanous-hq/hands/HAND-A/work`;
    expect(existsSync(`${home}/elanous-hq`)).toBe(false);
    // job: the GATE-DESK launch path (spawnElanousSync) with a cwd nobody made yet.
    // TEST-UNIVERSE-NO-OPS-ELN redirects installed executables to the tree bin in an isolated universe.
    // A shell's -c is therefore obsolete here: inject only the child device, keeping the real spawn/workspace path.
    const probe = `${home}/child-probe.mjs`;
    writeFileSync(probe, 'console.log(JSON.stringify({ cwd: process.cwd(), state: process.env.ELANOUS_STATE_DIR, args: process.argv.slice(2) }));');
    const r = spawnElanousSync(['probe'], { executable: 'eln', bin: probe, stateDir: `${home}/state`, cwd: work,
      env: { PATH: '/usr/bin:/bin', ELANOUS_TRACK: 'HAND-A' }, encoding: 'utf8' });
    expect(r.status).toBe(0);
    expect(JSON.parse(String(r.stdout))).toEqual({ cwd: work, state: `${home}/state`, args: ['--config-dir', `${home}/state`, 'probe'] });
    expect(existsSync(`${home}/elanous-hq/hands/HAND-A/tmp`)).toBe(true);
    expect(existsSync(`${home}/elanous-hq/hands/HAND-A/logs`)).toBe(true);
    // tui: the els tab path (resolver with ensureDirs · kind tui) from an unsafe cwd (HQ root) moves into the made work folder.
    const roots = resolveHandWorkRoots({ seat: 'HAND-T', cwd: `${home}/elanous-hq`, hqRoot: `${home}/elanous-hq`, homeDir: home, ensureDirs: true, kind: 'tui' })!;
    expect(roots.effectiveCwd).toBe(`${home}/elanous-hq/hands/HAND-T/work`);
    const t = spawnSync('/bin/sh', ['-c', 'echo ok'], { cwd: roots.effectiveCwd, encoding: 'utf8' });
    expect(t.status).toBe(0);
    expect(t.stdout.trim()).toBe('ok');
  });

  test('idempotent: a second ensure makes nothing and does not rewrite the marker', () => {
    const home = freshHost();
    const first = ensureHandWorkspace({ seat: 'hand-b', kind: 'job', hqRoot: `${home}/elanous-hq`, policy: POLICY });
    expect(first.seat).toBe('HAND-B');
    expect(first.created).toEqual([
      `${home}/elanous-hq/hands/HAND-B`, `${home}/elanous-hq/hands/HAND-B/work`, `${home}/elanous-hq/hands/HAND-B/tmp`, `${home}/elanous-hq/hands/HAND-B/logs`]);
    expect(first.registeredNow).toBe(true);
    const marker = readFileSync(`${home}/elanous-hq/hands/HAND-B/.hand-workspace.json`, 'utf8');
    const second = ensureHandWorkspace({ seat: 'HAND-B', kind: 'job', hqRoot: `${home}/elanous-hq`, policy: POLICY });
    expect(second.created).toEqual([]);
    expect(second.registeredNow).toBe(false);
    expect(readFileSync(`${home}/elanous-hq/hands/HAND-B/.hand-workspace.json`, 'utf8')).toBe(marker);
    expect(second.worktreesDir).toBe(`${home}/elanous-hq/hands/HAND-B/worktrees`);
  });

  test('no trespass: another seat\'s folder is never touched and paths outside the seat / root are refused', () => {
    const home = freshHost();
    ensureHandWorkspace({ seat: 'HAND-A', kind: 'job', hqRoot: `${home}/elanous-hq`, policy: POLICY });
    writeFileSync(`${home}/elanous-hq/hands/HAND-A/work/note.txt`, 'mine\n');
    ensureHandWorkspace({ seat: 'HAND-B', kind: 'harness', hqRoot: `${home}/elanous-hq`, policy: POLICY });
    expect(readdirSync(`${home}/elanous-hq/hands`).sort()).toEqual(['HAND-A', 'HAND-B']);
    expect(readdirSync(`${home}/elanous-hq/hands/HAND-A/work`)).toEqual(['note.txt']);
    expect(readFileSync(`${home}/elanous-hq/hands/HAND-A/work/note.txt`, 'utf8')).toBe('mine\n');
    expect(readdirSync(`${home}/elanous-hq`)).toEqual(['hands']);
    expect(() => assertInsideHandRoot(`${home}/elanous-hq/hands/HAND-B/work`, { seat: 'HAND-A', hqRoot: `${home}/elanous-hq`, policy: POLICY })).toThrow(HandWorkspaceError);
    expect(() => assertInsideHandRoot(`${home}/elanous-hq/work/HAND-A`, { hqRoot: `${home}/elanous-hq`, policy: POLICY })).toThrow('outside');
    expect(() => ensureHandWorkspace({ seat: '../HAND-A', kind: 'job', hqRoot: `${home}/elanous-hq`, policy: POLICY })).toThrow('invalid seat');
    expect(() => handWorktreePath('HAND-A', '../x', { hqRoot: `${home}/elanous-hq`, policy: POLICY })).toThrow('worktree id');
    expect(handWorktreePath('HAND-A', 'pr-41999', { hqRoot: `${home}/elanous-hq`, policy: POLICY, date: new Date('2026-12-02T03:00:00Z') }))
      .toBe(`${home}/elanous-hq/hands/HAND-A/worktrees/pr-41999-20261202`);
  });

  test('disk low: a clear refusal naming free vs floor, and nothing is made', () => {
    const home = freshHost();
    let err: unknown;
    try { ensureHandWorkspace({ seat: 'HAND-C', kind: 'job', hqRoot: `${home}/elanous-hq`, policy: POLICY }, { ...liveHandWorkspaceDeps, freeMb: () => 10 }); }
    catch (e) { err = e; }
    expect(err).toBeInstanceOf(HandWorkspaceError);
    expect((err as HandWorkspaceError).code).toBe('disk-low');
    expect((err as Error).message).toContain('free 10MB < min_free_mb 1024MB');
    expect(existsSync(`${home}/elanous-hq/hands`)).toBe(false);
  });

  test('status: registered seats · unregistered folders · worktree limit proposals (oldest first) · stale tmp · legacy outside root', () => {
    const home = freshHost();
    const hq = `${home}/elanous-hq`;
    ensureHandWorkspace({ seat: 'HAND-D', kind: 'harness', hqRoot: hq, policy: POLICY });
    mkdirSync(`${hq}/hands/stray-folder`, { recursive: true });
    for (const [n, ageDays] of [['a-20261120', 12], ['b-20261125', 7], ['c-20261201', 1]] as const) {
      mkdirSync(`${hq}/hands/HAND-D/worktrees/${n}`);
      const t = (Date.now() - ageDays * 86_400_000) / 1000; utimesSync(`${hq}/hands/HAND-D/worktrees/${n}`, t, t);
    }
    writeFileSync(`${hq}/hands/HAND-D/tmp/old.txt`, 'x'); const old = (Date.now() - 30 * 3_600_000) / 1000; utimesSync(`${hq}/hands/HAND-D/tmp/old.txt`, old, old);
    writeFileSync(`${hq}/hands/HAND-D/tmp/new.txt`, 'y');
    mkdirSync(`${hq}/work/OLD-1`, { recursive: true }); mkdirSync(`${hq}/work/OLD-2`); mkdirSync(`${hq}/worktrees/x`, { recursive: true });
    const s = handWorkspaceStatus({ tmpStaleHours: 24, hqRoot: hq, homeDir: home, host: 'testhost', policy: POLICY });
    expect(s.root).toBe(`${hq}/hands`);
    expect(s.seats.map((x) => x.seat)).toEqual(['HAND-D']);
    expect(s.unregistered).toEqual([`${hq}/hands/stray-folder`]);
    expect(s.seats[0]!.overWorktreeLimit).toBe(true);
    expect(s.seats[0]!.cleanupProposals).toEqual([`${hq}/hands/HAND-D/worktrees/a-20261120`]);
    expect(s.seats[0]!.staleTmp.map((e) => e.path)).toEqual([`${hq}/hands/HAND-D/tmp/old.txt`]);
    expect(s.outsideRoot).toEqual([{ root: 'work', path: `${hq}/work`, entries: 2 }, { root: 'worktrees', path: `${hq}/worktrees`, entries: 1 }]);
  });

  test('remote one-liner uses the installed CLI to register the workspace', () => {
    expect(remoteEnsureCommand('hand-r', '/home/u/elanous-hq')).toBe(
      "~/.local/share/elanous/bin/eln hand workspace ensure --seat HAND-R --kind remote --hq-root '/home/u/elanous-hq' >/dev/null");
    expect(() => remoteEnsureCommand('HAND-R', "/home/u/x'y")).toThrow('unsafe');
  });

  test('ratchet: no new code outside the kit spells a per-seat hand folder (work/<seat> · tmp/<seat>)', () => {
    const root = join(import.meta.dir, '../../..');
    const r = spawnSync('git', ['-C', root, 'grep', '-nE', String.raw`(/(work|tmp)/\$\{(seat|SEAT|s|input\.seat)\})|(join\([^)]*'(work|tmp)', *(seat|s|SEAT|input\.seat)\))`, '--', 'src', ':!*.test.ts', ':!src/kit/hand-workspace/*'], { encoding: 'utf8' });
    const hits = r.stdout.split('\n').filter(Boolean);
    expect(hits.map((h) => h.split(':')[0])).toEqual([]);
  });
});
