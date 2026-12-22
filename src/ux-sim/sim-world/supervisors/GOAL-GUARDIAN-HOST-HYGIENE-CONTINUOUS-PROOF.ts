import { existsSync, mkdirSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { guardianProcPaths } from '../../../kit/reap/hygiene.js';
import { askHostHandWtAge, runHandWtAge, sweepHandDisk, type HandWtAgeDeps } from '../../../kit/reap/hand-wt-age.js';
import { readResourceLedger } from '../../../resource-ledger/resource-ledger.js';
import { foldWorld } from '../../../resource-ledger/world-registry.js';
import type { SimWorldScenario } from '../types.js';

// No child is waited on (sync-busy N/A). Guardian hosts are Linux/macOS (Windows N/A).
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-GUARDIAN-HOST-HYGIENE-CONTINUOUS-PROOF',
  title: 'A disk-reserved worker recovers 15 GiB and returns to placement in one sweep',
  async run(ctx) {
    const home = realpathSync(ctx.universeRoot);
    const root = join(home, 'hands');
    const stateRoot = join(home, 'state');
    const store = join(stateRoot, 'agent-missions');
    const path = join(home, 'ledger.jsonl');
    const batch = join(home, 'fleet-work', 'batch');
    const tree = (cell: string) => join(batch, cell);
    mkdirSync(store, { recursive: true });
    const done = ['done-a', 'done-b', 'status'];
    const kept = ['blocked', 'detached', 'grandchild', 'inherited', 'unknown', 'running', 'recent'];
    for (const cell of [...done, ...kept]) {
      mkdirSync(join(tree(cell), '.git'), { recursive: true });
      if (cell !== 'status' && cell !== 'unknown') writeFileSync(tree(cell) + '.out', `RESULT: ${cell} pr=42 head=abc\n`);
    }
    for (const cell of ['status', 'running']) writeFileSync(join(store, cell + '.json'), JSON.stringify({
      cwd: tree(cell), status: cell === 'status' ? 'completed' : 'running', updatedAt: new Date(Date.now() + 1000).toISOString(),
    }));
    const now = new Date(Date.now() + 24 * 3600_000);
    utimesSync(tree('recent'), now, now);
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
      now: () => now, freeMb: () => free, busyPaths, git: args => ({ status: 0, stdout: ['remote', 'rev-parse', 'ls-remote'].includes(args[0]!) ? 'saved\n' : '' }),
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
      || reasons.busy !== 3 || reasons['mission-status-unreadable'] !== 1 || reasons['mission-reap-failed'] !== 1) {
      return { ok: false, diff: JSON.stringify({ row, reasons, after }) };
    }
    return { ok: true };
  },
}];
