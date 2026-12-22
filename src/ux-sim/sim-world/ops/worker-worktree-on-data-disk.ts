// Exercise the shipped hand-workspace path and a real Git worktree on synthetic worker disks.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ensureHandWorkspace, handWorkspaceStatus, handWorktreePath, loadHandWorkspacePolicy, type DataDiskProbe } from '../../../kit/hand-workspace/index.js';
import { worldRowsFor } from '../../../kit/hand-workspace/cli.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WORKER-WORKTREE-ON-DATA-DISK',
  title: 'Worker worktrees use the data disk',
  async run({ universeRoot, recorder }) {
    const shipped = loadHandWorkspacePolicy();
    if (!shipped.dataDisk.on || shipped.dataDisk.mount !== '/data' || shipped.dataDisk.dir !== 'elanous-hands') {
      return simWorldFailure('shipped data disk policy does not select /data/elanous-hands');
    }
    for (const host of ['aws5', 'aws6']) {
      for (const disk of ['mounted', 'absent', 'read-only'] as const) {
        const base = join(universeRoot, host, disk);
        const mount = join(base, 'data');
        const hqRoot = join(base, 'home', 'elanous-hq');
        mkdirSync(hqRoot, { recursive: true });
        if (disk !== 'absent') mkdirSync(mount, { recursive: true });
        const dataDisk: DataDiskProbe = { isMountPoint: (p) => p === mount && disk !== 'absent', isWritable: () => disk === 'mounted' };
        const policy = { ...shipped, dataDisk: { ...shipped.dataDisk, mount } };
        const opts = { seat: 'GATE-A', host, hqRoot, policy, dataDisk };
        const made = ensureHandWorkspace({ ...opts, kind: 'harness' });
        const expectedRoot = disk === 'mounted' ? join(base, 'data/elanous-hands') : join(base, 'home/elanous-hq/hands');
        const expectedTree = join(expectedRoot, 'GATE-A/worktrees/cell-20261221');
        const path = handWorktreePath('GATE-A', 'cell', { ...opts, date: new Date('2026-12-21T00:00:00Z') });
        const status = handWorkspaceStatus({ ...opts, tmpStaleHours: 24 });
        const row = worldRowsFor(status, host, '2026-12-21T00:00:00.000Z')[0]!.actor.meta as Record<string, unknown>;
        const state = disk === 'mounted' ? 'used' : disk === 'absent' ? 'absent' : 'not-writable';
        recorder.event('worker-root', { host, disk, root: made.root, state: row.dataDisk });
        if (made.root !== expectedRoot || path !== expectedTree || made.rootChoice.dataDisk !== state || status.root !== expectedRoot || row.dataDisk !== state) {
          return simWorldFailure(`${host}/${disk}: incorrect root or observation`);
        }
        if (disk === 'mounted' && existsSync(join(hqRoot, 'hands'))) return simWorldFailure(`${host}: root disk contains a hand tree`);
        const repo = join(base, 'repo');
        mkdirSync(repo, { recursive: true });
        const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' } });
        git('init', '-q');
        writeFileSync(join(repo, 'tracked.txt'), 'initial\n');
        git('add', 'tracked.txt');
        git('-c', 'user.name=Sim', '-c', 'user.email=sim@example.invalid', 'commit', '-qm', 'initial');
        git('worktree', 'add', '-q', '--detach', path);
        writeFileSync(join(path, 'tracked.txt'), 'worker used this tree\n');
        if (readFileSync(join(path, 'tracked.txt'), 'utf8') !== 'worker used this tree\n' || !git('worktree', 'list', '--porcelain').includes(`worktree ${expectedTree}\n`)) {
          return simWorldFailure(`${host}/${disk}: worktree was not created and used`);
        }
      }
    }
    return { ok: true };
  },
}];
