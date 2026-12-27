import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { openDeletionList } from '../../../kit/reap/listed-first.js';
import { DEFAULT_MACROPHAGE_HYGIENE_POLICY_PATH, guardianProcPaths } from '../../../kit/reap/hygiene.js';
import { askHostHandWtAge, parseHandWtAgePolicy, runHandWtAge, sweepHandDisk, type HandWtAgeDeps } from '../../../kit/reap/hand-wt-age.js';
import { readResourceLedger } from '../../../resource-ledger/resource-ledger.js';
import { foldWorld } from '../../../resource-ledger/world-registry.js';
import type { SimWorldScenario } from '../types.js';

// No child is waited on (sync-busy N/A). Guardian hosts are Linux/macOS (Windows N/A).
/** Every folder here holds one commit, and origin has it. */
const SAVED = 'a'.repeat(40);
const gitSays = (args: readonly string[]) => args[0] === 'ls-remote' ? `${SAVED}\trefs/heads/main\n` : args[0] === 'remote' || args[0] === 'rev-parse' ? `${SAVED}\n` : '';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-GUARDIAN-HOST-HYGIENE-CONTINUOUS-PROOF',
  title: 'A disk-reserved worker recovers 15 GiB and returns to placement in one sweep',
  async run(ctx) {
    // Six hours in the shipped file, and six when its value is missing or broken. Another good value is taken as it is.
    const shipped = readFileSync(DEFAULT_MACROPHAGE_HYGIENE_POLICY_PATH, 'utf8');
    const hours = (line: string) => parseHandWtAgePolicy(shipped.replace(/^ {2}mission_idle_hours:.*$/mu, line)).missionIdleHours;
    const read = [parseHandWtAgePolicy(shipped).missionIdleHours, ...['', '  mission_idle_hours:', '  mission_idle_hours: soon', '  mission_idle_hours: -1', '  mission_idle_hours: 0', '  mission_idle_hours: .nan'].map(hours)];
    if (read.some(h => h !== 6) || hours('  mission_idle_hours: 9') !== 9) return { ok: false, diff: `idle hours read as ${read.join(' ')}` };
    const home = realpathSync(ctx.universeRoot);
    const root = join(home, 'hands');
    const stateRoot = join(home, 'state');
    const store = join(stateRoot, 'agent-missions');
    const path = join(home, 'ledger.jsonl');
    const batch = join(home, 'fleet-work', 'batch');
    const tree = (cell: string) => join(batch, cell);
    mkdirSync(store, { recursive: true });
    const done = ['done-a', 'done-b', 'status'];
    const kept = ['blocked', 'detached', 'grandchild', 'inherited', 'unknown', 'running', 'recent', 'mended'];
    for (const cell of [...done, ...kept]) {
      mkdirSync(join(tree(cell), '.git'), { recursive: true });
      if (cell !== 'status' && cell !== 'unknown') writeFileSync(tree(cell) + '.out', `RESULT: ${cell} pr=42 head=abc\n`);
    }
    for (const cell of ['status', 'running']) writeFileSync(join(store, cell + '.json'), JSON.stringify({
      cwd: tree(cell), status: cell === 'status' ? 'completed' : 'running', updatedAt: new Date(Date.now() + 1000).toISOString(),
    }));
    const now = new Date(Date.now() + 24 * 3600_000);
    utimesSync(tree('recent'), now, now);
    // It said its result, its commit is on origin, and its open pull request got one more commit four hours ago.
    const mended = new Date(now.getTime() - 4 * 3600_000);
    writeFileSync(join(tree('mended'), '.git', 'index'), ''); utimesSync(join(tree('mended'), '.git', 'index'), mended, mended);
    const denied = () => { throw Object.assign(new Error('denied'), { code: 'EACCES' }); };
    // Both an independent session and an orphaned grandchild are visible only by cwd.
    const busyPaths = () => guardianProcPaths({
      list: dir => dir === '/proc' ? ['1', '101', '202', '303'] : dir === '/proc/1/fd' ? denied() : dir === '/proc/303/fd' ? ['7'] : [],
      link: file => {
        if (file === '/proc/1/cwd') return denied();
        if (file === '/proc/101/cwd') return tree('detached');
        if (file === '/proc/202/cwd') return join(tree('grandchild'), 'src');
        if (file === '/proc/303/fd/7') return join(tree('inherited'), 'log');
        return '/';
      },
    });
    let free = 16 * 1024;
    const deps: HandWtAgeDeps = {
      now: () => now, freeMb: () => free, busyPaths, git: args => ({ status: 0, stdout: gitSays(args) }),
      removeDir: dir => {
        if (dir === tree('blocked')) throw new Error('busy mount');
        rmSync(dir, { recursive: true });
        free += 5 * 1024;
        return true;
      },
    };
    const host = 'sim-worker';
    const options = { path, isLocal: () => false, actorOf: () => ({ id: 'vm:' + host, kind: 'vm' as const }) };
    const meta = () => foldWorld(readResourceLedger(path), now).actors.find(a => a.id === 'vm:' + host)?.meta;
    const prior = runHandWtAge({ root, homeDir: home, stateRoot, apply: true }, { ...deps, busyPaths: () => [batch, ...done.map(tree), ...kept.map(tree)] });
    sweepHandDisk([host], { ...options, now: new Date(now.getTime() - 1000), ask: () => ({
      schema: 'hand-wt-age-answer/1', root, last: prior, freeMbNow: free, running: false, started: true,
    }) });
    if (meta()?.health !== 'reserved') return { ok: false, diff: 'missing initial disk reservation' };
    let reasons: Readonly<Record<string, number>> = {};
    const row = sweepHandDisk([host], { ...options, now, ask: (h, local, held) =>
      askHostHandWtAge(h, local, undefined, held, args => {
        if (!args.includes('--apply') || args.includes('--last')) return { status: 1, stdout: 'stale receipt' };
        const last = runHandWtAge({ root, homeDir: home, stateRoot, apply: true }, deps);
        reasons = last.kept;
        return { status: 0, stdout: JSON.stringify(last) };
      }),
    })?.[0];
    const after = meta();
    ctx.recorder.event('mission-reap', { row, reasons });
    if (row?.change !== 'released' || after?.health !== 'healthy' || after.diskHold !== null
      || (after.diskGc as { freedBytes: number }).freedBytes !== 15 * 1024 ** 3
      || done.some(c => existsSync(tree(c))) || kept.some(c => !existsSync(tree(c)))
      || reasons.busy !== 3 || reasons.recent !== 2 || reasons['mission-status-unreadable'] !== 1 || reasons['mission-reap-failed'] !== 1) {
      return { ok: false, diff: JSON.stringify({ row, reasons, after }) };
    }
    // The next passes, and the same for a finished capsule: quiet for four hours it stays, for seven it goes. Under 20 GB free its tree goes without the
    // quiet time, but never with files nobody saved or with its launcher alive. Its records remain.
    const HOUR = 3600_000, GB = 1024, seen: string[] = [];
    for (const [hours, freeGb, state, left] of [[4, 100, 'clean', true], [7, 100, 'clean', false], [4, 10, 'clean', false], [7, 10, 'unsaved', true], [7, 10, 'alive', true]] as const) {
      const house = join(home, `${state}-${hours}h-${freeGb}`), fc = join(house, 'fleet-work', 'fc-1'), cell = join(house, 'fleet-work', 'batch', 'mended');
      const repo = join(house, 'source'), capsuleTree = join(fc, 'tree');
      mkdirSync(repo, { recursive: true }); mkdirSync(fc, { recursive: true }); mkdirSync(join(cell, '.git'), { recursive: true });
      const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
      git(repo, 'init'); git(repo, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '--allow-empty', '-m', 'test');
      git(repo, 'worktree', 'add', '--detach', capsuleTree);
      if (state === 'unsaved') writeFileSync(join(capsuleTree, 'notes.md'), 'unsaved');
      writeFileSync(join(fc, 'launch.pid'), state === 'alive' ? String(process.pid) : '999999999'); writeFileSync(`${cell}.out`, 'RESULT: mended pr=42 head=abc\n');
      const at = new Date(Date.now() + hours * HOUR), listPath = join(house, 'deletion-list.json');
      const deps: HandWtAgeDeps = {
        now: () => at, freeMb: () => freeGb * GB, busyPaths: () => [], removeDir: dir => { rmSync(dir, { recursive: true }); return true; },
        git: (args, cwd) => {
          if (cwd !== capsuleTree) return { status: 0, stdout: args.includes('status') && state === 'unsaved' ? '?? notes.md\0' : gitSays(args) };
          if (args[0] === 'remote') return { status: 0, stdout: 'https://github.com/example/repo.git\n' };
          if (args[0] === 'ls-remote') return { status: 0, stdout: `${git(repo, 'rev-parse', 'HEAD').trim()}\trefs/heads/main\n` };
          try { return { status: 0, stdout: git(cwd, ...args) }; } catch { return { status: 1, stdout: '' }; }
        },
      };
      const options = { root: join(house, 'hands'), homeDir: house, stateRoot: join(house, 'state'), apply: true, fleetBelowMb: 200 * GB };
      const firstList = openDeletionList(listPath, at, 0);
      runHandWtAge({ ...options, list: firstList }, deps); firstList.save();
      const list = openDeletionList(listPath, at, 0);
      const last = runHandWtAge({ ...options, list }, deps); list.save();
      seen.push(`${state} ${hours}h ${freeGb}GB: capsule tree ${existsSync(capsuleTree)} cell ${existsSync(cell)} ${JSON.stringify(last.kept)}`);
      if (existsSync(capsuleTree) !== left || !existsSync(fc) || existsSync(cell) !== (hours < 6 || state === 'unsaved')) return { ok: false, diff: seen.join('\n') };
    }
    ctx.recorder.event('finished-folders', { seen });
    return { ok: true };
  },
}];
