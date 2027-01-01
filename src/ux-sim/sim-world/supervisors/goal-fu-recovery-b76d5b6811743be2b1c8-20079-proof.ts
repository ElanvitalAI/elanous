// GOAL-FU-RECOVERY-B76D5B6811743BE2B1C8-20079-PROOF — Split child worktree-completed with CAPSULE_KEPT resolves kept head and verifies proof shards
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { salvageCheckout } from '../../../worker/capsule-salvage-push.js';
import { splitShardGap } from '../../../worker/fleet-child-harness.js';
import { capsuleCheckouts } from '../../../worker/fleet-child-harness-worktree.js';
import { exerciseSplitChild } from './fu-20079-driver.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-FU-RECOVERY-B76D5B6811743BE2B1C8-20079-PROOF',
    title: 'Split child worktree-completed with CAPSULE_KEPT resolves kept head and verifies proof shards',
    async run(ctx) {
      const root = mkdtempSync(join(tmpdir(), 'fu-20079-'));
      const repo = join(root, 'repo');
      const git = (cwd: string, args: readonly string[]): string =>
        execFileSync('git', ['-c', 'user.name=sim', '-c', 'user.email=sim@localhost', ...args], {
          cwd,
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'ignore'],
        });
      const shards = [
        'src/ux-sim/worlds/packs/supervisors/union-notes-report-acceptance.yaml',
        'src/ux-sim/worlds/expect/supervisors/union-notes-report-acceptance.json',
        'src/ux-sim/sim-world/supervisors/union-notes-report-acceptance.ts',
      ];
      try {
        mkdirSync(repo, { recursive: true });
        git(repo, ['init', '-q']);
        writeFileSync(join(repo, 'README.md'), 'base\n');
        git(repo, ['add', '-A']);
        git(repo, ['commit', '-qm', 'base']);
        const baseSha = git(repo, ['rev-parse', 'HEAD']).trim();

        // Kept capsule branch with all proof shards committed (PR creation skipped)
        git(repo, ['checkout', '-qb', 'capsule/a8fd879d-cff']);
        for (const shard of shards) {
          mkdirSync(dirname(join(repo, shard)), { recursive: true });
          writeFileSync(join(repo, shard), `// ${shard}\n`);
        }
        git(repo, ['add', '-A']);
        git(repo, ['commit', '-qm', 'complete with proof shards']);
        const keptHead = git(repo, ['rev-parse', 'HEAD']).trim();

        // Kept branch missing one proof shard
        git(repo, ['checkout', '-qb', 'capsule/missing-shard', baseSha]);
        mkdirSync(dirname(join(repo, shards[0]!)), { recursive: true });
        writeFileSync(join(repo, shards[0]!), '// only one\n');
        git(repo, ['add', '-A']);
        git(repo, ['commit', '-qm', 'partial shards']);
        const partialHead = git(repo, ['rev-parse', 'HEAD']).trim();

        // Return main worktree to baseSha; create nested self-implement worktree with shards committed
        git(repo, ['checkout', '-q', baseSha]);
        const nested = `${repo}.worktrees/self-impl-1`;
        mkdirSync(`${repo}.worktrees`, { recursive: true });
        git(repo, ['worktree', 'add', '-q', '--detach', nested, keptHead]);

        const worktreeCompletedReply = [
          'graph worktree-completed · engine graph · run run-de6564d7-c820-4bf4-beb4-3d1f162df623 · graph-run si-run-de6564d7-c820-4bf4-beb4-3d1f162df623-2 · kinds agent 1 · gate 2 · git 1 · judge 1 · worktree-only completion: PR creation skipped',
          `CAPSULE_KEPT UNION-NOTES-ARE-NOT-CODE-1 branch=capsule/a8fd879d-cff head=${keptHead}`,
        ].join('\n');

        // C1 + W1: worktree-completed + CAPSULE_KEPT resolves kept head and verifies all proof shards
        const keptVerified = splitShardGap(shards, worktreeCompletedReply, null, repo, { git });

        // W1 (nested graph checkout): salvageCheckout resolves nested worktree and verifies shards
        const resolvedOwn = salvageCheckout(repo, capsuleCheckouts(repo, git), baseSha, 'origin', git);
        const nestedVerified = splitShardGap(
          shards,
          'graph worktree-completed · worktree-only completion: PR creation skipped',
          null,
          repo,
          { git },
          resolvedOwn,
        );

        // W2: PR read fails / no PR ref and no matching kept capsule head -> blocks and reports unconfirmed
        const noPrNoKept = splitShardGap(
          shards,
          'graph worktree-completed · worktree-only completion: PR creation skipped',
          null,
          repo,
          { git, prHead: () => { throw new Error('gh offline'); } },
        );
        const missingBranch = splitShardGap(
          shards,
          `worktree-only completion: PR creation skipped\nCAPSULE_KEPT UNION-NOTES-ARE-NOT-CODE-1 branch=capsule/does-not-exist head=${keptHead}`,
          null,
          repo,
          { git },
        );
        const mismatchedHead = splitShardGap(
          shards,
          'worktree-only completion: PR creation skipped\nCAPSULE_KEPT UNION-NOTES-ARE-NOT-CODE-1 branch=capsule/a8fd879d-cff head=0000000000000000000000000000000000000000',
          null,
          repo,
          { git },
        );
        const missingShard = splitShardGap(
          shards,
          `worktree-only completion: PR creation skipped\nCAPSULE_KEPT UNION-NOTES-ARE-NOT-CODE-1 branch=capsule/missing-shard head=${partialHead}`,
          null,
          repo,
          { git },
        );

        // A named PR must be read; a failed read and a missing remote ref cannot verify a claimed SHA.
        let prReads = 0;
        let remoteReads = 0;
        const unreadPr = splitShardGap(shards, `worktree-completed · sha ${keptHead}`, '#42', repo, {
          prHead: () => { prReads++; throw new Error('PR read unavailable'); },
          git: (cwd, args) => {
            if (args[0] === 'ls-remote') { remoteReads++; return ''; }
            return git(cwd, args);
          },
        });

        const completed = await exerciseSplitChild(ctx.universeRoot, false);
        const noPrHead = await exerciseSplitChild(ctx.universeRoot, true);
        const incomplete = await exerciseSplitChild(ctx.universeRoot, false, true);
        const checks: [string, boolean][] = [
          ['W1: driver rejects a kept commit missing a scaffolded shard', incomplete.end.state === 'blocked' && incomplete.end.reason.includes('missing its proof shards') && incomplete.end.reason.includes('union-notes-report-acceptance.yaml')],
          ['W1: driver accepts completed kept child after reading its three scaffolded shard paths', completed.end.state === 'done' && completed.end.reply.includes(`head=${completed.head}`) && completed.treeRead === 'HEAD' && JSON.stringify(completed.files) === JSON.stringify(completed.expected)],
          ['W2: driver blocks when named PR read and remote ref fail', noPrHead.end.state === 'blocked' && noPrHead.prReads === 1 && noPrHead.remoteReads === 1 && noPrHead.end.reason.includes('head unconfirmed') && noPrHead.end.reason.includes('proof shards unverified')],
          ['W2: named PR read fails and absent PR ref blocks verification', prReads === 1 && remoteReads === 1 && unreadPr?.includes('head unconfirmed') === true && unreadPr?.includes('proof shards unverified') === true],
          ['C1/W1: worktree-completed with CAPSULE_KEPT verifies proof shards (returns null)', keptVerified === null],
          ['W1: nested self-implement checkout resolves and verifies proof shards', resolvedOwn === nested && nestedVerified === null],
          ['W2: no PR ref and no CAPSULE_KEPT reports unconfirmed', noPrNoKept?.includes('split child PR head unconfirmed') === true && noPrNoKept?.includes('proof shards unverified') === true],
          ['W2: missing kept capsule branch reports unconfirmed', missingBranch?.includes('split child PR head unconfirmed') === true && missingBranch?.includes('proof shards unverified') === true],
          ['W2: mismatched kept capsule head reports unconfirmed', mismatchedHead?.includes('split child PR head unconfirmed') === true && mismatchedHead?.includes('proof shards unverified') === true],
          ['W2: kept capsule head missing proof shards reports missing shards', missingShard?.includes('is missing its proof shards') === true],
        ];
        for (const [name, ok] of checks) ctx.recorder.event('fu-20079.check', { name, ok });
        const failed = checks.filter(([, ok]) => !ok).map(([name]) => name);
        return failed.length === 0
          ? { ok: true as const }
          : simWorldFailure(failed.join('; '), JSON.stringify({ keptVerified, resolvedOwn, nestedVerified, noPrNoKept, missingBranch, mismatchedHead, missingShard }));
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
  },
  {
    id: 'GOAL-LAND-REPAIR-64413-PROOF',
    title: 'Split-child proof verification remains correct after the type repair',
    async run(ctx) {
      return simWorldScenarios[0]!.run(ctx);
    },
  },
];
