import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readRecoveryStatus, reclaimRecoveryTargets, runDiskRecovery } from '../../../disk-steward/recovery.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MINIH-DISK-ENOSPC',
  title: 'Recover disk space while preserving uncommitted work and verify hand admission',
  async run(ctx) {
    const fixtures = ['recovered', 'df-read', 'status-read', 'cleanup-write', 'after-df', 'below-minimum'] as const;
    for (const fault of fixtures) {
      const root = join(realpathSync(ctx.universeRoot), fault);
      const tree = join(root, 'dirty');
      const cache = join(root, 'build-cache');
      mkdirSync(tree, { recursive: true });
      mkdirSync(cache);
      const git = (...args: string[]) => execFileSync('git', args, { cwd: tree, stdio: 'pipe' });
      git('init', '--quiet', '--template=');
      writeFileSync(join(tree, 'staged.txt'), 'pending staged work');
      writeFileSync(join(tree, 'untracked.txt'), 'pending untracked work');
      git('add', 'staged.txt');
      let writes = 0;
      let assignmentReads = 0;
      const report = await runDiskRecovery({ volume: root, targets: [
        { path: tree, kind: 'worktree' }, { path: cache, kind: 'tmp' },
      ] }, {
        readDisk() {
          const recovered = !existsSync(cache);
          if (fault === 'df-read' || (fault === 'after-df' && recovered)) return { ok: false, error: 'Injected df read error' };
          const available = !recovered ? '258Mi' : fault === 'below-minimum' ? '9Gi' : '12Gi';
          const freeBytes = !recovered ? 258 * 1024 ** 2 : (fault === 'below-minimum' ? 9 : 12) * 1024 ** 3;
          return { ok: true, value: {
            df: `Filesystem Size Used Avail Capacity Mounted on\nfixture-data 128Gi - ${available} ${recovered ? '91%' : '100%'} ${root}\n`,
            filesystem: 'fixture-data', freeBytes,
          } };
        },
        readStatus: path => fault === 'status-read' ? { ok: false, error: 'Injected git status read error' } : readRecoveryStatus(path),
        readAssignment: () => {
          assignmentReads++;
          return { ok: true, value: existsSync(cache) ? 'stopped' : 'assignable' };
        },
        cleanup: targets => reclaimRecoveryTargets(targets, {
          stateDir: join(root, 'steward'),
          listOpenPrs: () => ({ ok: true, value: { heads: new Set(), shas: new Set() } }),
          listLiveDirectories: () => ({ ok: true, value: [] }),
          protectedRoots: [],
          removeDir(path) {
            writes++;
            if (path !== cache) throw new Error('Unexpected cleanup target');
            if (fault === 'cleanup-write') return { ok: false, error: 'ENOSPC: injected cleanup write failure' };
            rmSync(path, { recursive: true });
            return { ok: true };
          },
        }),
      });
      ctx.recorder.event('disk-recovery-evidence', { fault, writes, assignmentReads, ...report });
      const success = fault === 'recovered';
      const readFailure = fault === 'df-read' || fault === 'status-read' || fault === 'after-df';
      const expectedVerdict = success ? 'pass' : readFailure ? 'unjudgeable' : 'failed';
      const expectedWrites = fault === 'df-read' || fault === 'status-read' ? 0 : 1;
      if (report.verdict !== expectedVerdict || writes !== expectedWrites || report.evidence.before.assignment !== 'stopped' ||
        assignmentReads !== (success ? 2 : 1) ||
        readFileSync(join(tree, 'staged.txt'), 'utf8') !== 'pending staged work' ||
        readFileSync(join(tree, 'untracked.txt'), 'utf8') !== 'pending untracked work') {
        return { ok: false, reason: `Unexpected recovery evidence for ${fault}`, diff: JSON.stringify(report) };
      }
      if (success && (report.evidence.before.status[tree] !== 'A  staged.txt\n?? untracked.txt\n' ||
        report.evidence.after.status[tree] !== report.evidence.before.status[tree] ||
        report.evidence.after.assignment !== 'assignable' || !report.evidence.after.disk?.df.includes('12Gi'))) {
        return { ok: false, reason: 'Missing preservation, free space, or admission evidence', diff: JSON.stringify(report) };
      }
      if (fault === 'cleanup-write' && (!report.reason?.includes('ENOSPC') || !existsSync(cache))) {
        return { ok: false, reason: 'Cleanup write failure must retain the stop and record ENOSPC', diff: JSON.stringify(report) };
      }
    }
    return { ok: true };
  },
}];
