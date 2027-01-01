// SCENE-AUTHOR-6837A75BFA747DE0826AC532 — Prove FU-RECOVERY-B76D5B6811743BE2B1C8-20079-REST-OPEN with synthetic events at the real entry point
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { loadCellDoorPolicy, planCellNew, planSplitProofs } from '../../../kit/cell-door/index.js';
import { salvageCheckout } from '../../../worker/capsule-salvage-push.js';
import type { RepairPrHead } from '../../../worker/capsule-repair-target.js';
import { createChildHarnessFleetDriver, splitShardGap, type ChildHarnessHost } from '../../../worker/fleet-child-harness.js';
import { capsuleCheckouts } from '../../../worker/fleet-child-harness-worktree.js';
import { loadWorkerFleetPolicy } from '../../../worker/fleet.js';
import { currentElanWorkdirFacts, loadElanWorkdirPolicy, resolveElanWorkdirContract } from '../../../worker/workdir-contract.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { exerciseSplitChild } from './fu-20079-driver.js';

const EXPECTED_SHARDS = [
  'src/ux-sim/worlds/packs/supervisors/union-notes-report-acceptance.yaml',
  'src/ux-sim/worlds/expect/supervisors/union-notes-report-acceptance.json',
  'src/ux-sim/sim-world/supervisors/union-notes-report-acceptance.ts',
] as const;

async function runDriverWithPr(
  root: string,
  opts: {
    readonly replyPr: string | null;
    readonly prExists: () => boolean | null;
    readonly prHead: (pr: number, actualHead: string) => RepairPrHead | null;
    readonly remoteRefSha?: string;
    readonly omitShard?: boolean;
  },
) {
  const folder = mkdtempSync(join(root, 'fu20079-pr-'));
  const repo = join(folder, 'repo');
  const git = (cwd: string, args: readonly string[]) =>
    execFileSync('git', [...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  try {
    mkdirSync(repo);
    git(repo, ['init', '-q', '-b', 'main']);
    git(repo, ['config', 'user.name', 'sim']);
    git(repo, ['config', 'user.email', 'sim@example.invalid']);
    writeFileSync(join(repo, 'README.md'), 'base\n');
    git(repo, ['add', '.']);
    git(repo, ['commit', '-qm', 'base']);
    git(folder, ['clone', '-q', '--bare', repo, 'origin.git']);
    git(repo, ['remote', 'add', 'origin', join(folder, 'origin.git')]);
    git(repo, ['fetch', '-q', 'origin']);

    const contract = planCellNew(
      { id: 'UNION-NOTES-REPORT-ACCEPTANCE', claims: ['union notes report'], edges: ['boundary'] },
      loadCellDoorPolicy(),
      new Map(),
    ).contract;
    const files = planSplitProofs(contract, repo, loadCellDoorPolicy()).files;
    let head = '';
    const host: ChildHarnessHost = {
      git: (cwd, args) => {
        if (args[0] === 'ls-remote' && args.some((a) => a.includes('refs/pull/'))) {
          return opts.remoteRefSha ? `${opts.remoteRefSha}\trefs/pull/42/head\n` : '';
        }
        return git(cwd, args);
      },
      start: () => {
        throw new Error('body simulated in process');
      },
      rssBytes: () => null,
      prExists: opts.prExists,
      prHead: (pr) => opts.prHead(pr, head),
    };

    const driver = createChildHarnessFleetDriver(host, {
      afterDone: null,
      salvagePushPolicy: null,
      env: {},
      runBody: async (body) => {
        if (opts.omitShard) rmSync(join(body.cwd!, EXPECTED_SHARDS[0]));
        git(body.cwd!, ['add', '.']);
        git(body.cwd!, ['commit', '-qm', 'proof shards']);
        head = git(body.cwd!, ['rev-parse', 'HEAD']).trim();
        // Push the commit to repo's origin bare remote so repo can ls-tree the head SHA when prHead returns it.
        git(body.cwd!, ['push', '-q', 'origin', `${head}:refs/heads/sim-pr-42`]);
        git(repo, ['fetch', '-q', 'origin', 'sim-pr-42']);
        const reply = [
          'graph worktree-completed · engine graph · run run-de6564d7-c820-4bf4-beb4-3d1f162df623 · worktree-only completion: PR creation skipped',
          `CAPSULE_KEPT UNION-NOTES-ARE-NOT-CODE-1 branch=capsule/a8fd879d-cff head=${head}`,
          opts.replyPr ? `${opts.replyPr}\nsha ${head}` : '',
        ]
          .filter(Boolean)
          .join('\n');
        return { state: 'done', turns: 1, sessionId: 'sim', reply, reason: 'terminal worktree-completed (done)' };
      },
    });

    const policy = loadWorkerFleetPolicy();
    const stateRoot = join(folder, 'state');
    mkdirSync(stateRoot, { recursive: true });
    const workdir = resolveElanWorkdirContract(
      {
        ...currentElanWorkdirFacts({ run: 'fu20079-rest-open', repo }),
        universe: 'sim',
        stateRoot,
        configDir: stateRoot,
        prodRoot: join(folder, 'prod'),
        stateDirSource: 'sim',
      },
      loadElanWorkdirPolicy(),
    );
    const capsule = await driver.spawn(
      { goal: 'split child', owner: 'test', params: { repo, workdir, splitChild: { contract, files } } },
      policy.drivers['child-harness']!,
      () => {},
      policy,
    );
    await driver.cleanup!(capsule.ref, policy.drivers['child-harness']!);
    return { end: driver.end(capsule.ref)!, head };
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'FU-RECOVERY-B76D5B6811743BE2B1C8-20079-REST-OPEN',
    title: 'FU-RECOVERY-B76D5B6811743BE2B1C8-20079-REST-OPEN: split child recovery through shipped entry keeps unconfirmed PR heads and unverified proof shards blocked',
    async run(ctx) {
      const root = mkdtempSync(join(ctx.universeRoot, 'fu20079-rest-open-'));
      const repo = join(root, 'repo');
      const git = (cwd: string, args: readonly string[]): string =>
        execFileSync('git', ['-c', 'user.name=sim', '-c', 'user.email=sim@localhost', ...args], {
          cwd,
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'ignore'],
        });
      try {
        // E1: Pinned main behavior through shipped createChildHarnessFleetDriver entry (fu-20079-driver)
        const shippedComplete = await exerciseSplitChild(root, false);
        const shippedNoPrHead = await exerciseSplitChild(root, true);
        const shippedMissingShard = await exerciseSplitChild(root, false, true);

        // U1 / C1: Non-shipped driver paths through createChildHarnessFleetDriver
        const nonShippedNoPr = await runDriverWithPr(root, {
          replyPr: null,
          prExists: () => null,
          prHead: () => null,
        });
        const nonShippedConfirmedPr = await runDriverWithPr(root, {
          replyPr: 'https://example.invalid/a/b/pull/42',
          prExists: () => true,
          prHead: (_pr, actualHead) => ({ branch: 'sim-pr-42', head: actualHead, state: 'OPEN', crossRepository: false }),
        });
        const nonShippedUnconfirmedPrHead = await runDriverWithPr(root, {
          replyPr: 'https://example.invalid/a/b/pull/42',
          prExists: () => true,
          prHead: () => ({ branch: 'sim-pr-42', head: 'deadbeef'.repeat(5), state: 'OPEN', crossRepository: false }),
        });
        const nonShippedMismatchedRemote = await runDriverWithPr(root, {
          replyPr: 'https://example.invalid/a/b/pull/42',
          prExists: () => true,
          prHead: () => null,
          remoteRefSha: 'f'.repeat(40),
        });
        const nonShippedMissingShardOnPr = await runDriverWithPr(root, {
          replyPr: 'https://example.invalid/a/b/pull/42',
          prExists: () => true,
          prHead: () => null,
          omitShard: true,
        });

        // Direct splitShardGap & salvageCheckout checks for remaining recovery edge cases
        mkdirSync(repo, { recursive: true });
        git(repo, ['init', '-q']);
        writeFileSync(join(repo, 'README.md'), 'base\n');
        git(repo, ['add', '-A']);
        git(repo, ['commit', '-qm', 'base']);
        const baseSha = git(repo, ['rev-parse', 'HEAD']).trim();

        git(repo, ['checkout', '-qb', 'capsule/a8fd879d-cff']);
        for (const shard of EXPECTED_SHARDS) {
          mkdirSync(dirname(join(repo, shard)), { recursive: true });
          writeFileSync(join(repo, shard), `// ${shard}\n`);
        }
        git(repo, ['add', '-A']);
        git(repo, ['commit', '-qm', 'complete with proof shards']);
        const keptHead = git(repo, ['rev-parse', 'HEAD']).trim();

        git(repo, ['checkout', '-qb', 'capsule/missing-shard', baseSha]);
        mkdirSync(dirname(join(repo, EXPECTED_SHARDS[0])), { recursive: true });
        writeFileSync(join(repo, EXPECTED_SHARDS[0]), '// only one\n');
        git(repo, ['add', '-A']);
        git(repo, ['commit', '-qm', 'partial shards']);
        const partialHead = git(repo, ['rev-parse', 'HEAD']).trim();

        git(repo, ['checkout', '-q', baseSha]);
        const nested = `${repo}.worktrees/self-impl-1`;
        mkdirSync(`${repo}.worktrees`, { recursive: true });
        git(repo, ['worktree', 'add', '-q', '--detach', nested, keptHead]);

        const c1Reply = [
          'graph worktree-completed · engine graph · run run-de6564d7-c820-4bf4-beb4-3d1f162df623 · graph-run si-run-de6564d7-c820-4bf4-beb4-3d1f162df623-2 · kinds agent 1 · gate 2 · git 1 · judge 1 · worktree-only completion: PR creation skipped',
          `CAPSULE_KEPT UNION-NOTES-ARE-NOT-CODE-1 branch=capsule/a8fd879d-cff head=${keptHead}`,
        ].join('\n');

        const keptOk = splitShardGap(EXPECTED_SHARDS, c1Reply, null, repo, { git });
        const resolvedNested = salvageCheckout(repo, capsuleCheckouts(repo, git), baseSha, 'origin', git);
        const nestedOk = splitShardGap(EXPECTED_SHARDS, 'graph worktree-completed · worktree-only completion: PR creation skipped', null, repo, { git }, resolvedNested);
        const prConfirmedOk = splitShardGap(EXPECTED_SHARDS, `done · sha ${keptHead}`, '#42', repo, {
          git,
          prHead: () => ({ branch: 'capsule/a8fd879d-cff', head: keptHead, state: 'OPEN', crossRepository: false }),
        });
        const prMissingShard = splitShardGap(EXPECTED_SHARDS, `done · sha ${partialHead}`, '#42', repo, {
          git,
          prHead: () => ({ branch: 'capsule/missing-shard', head: partialHead, state: 'OPEN', crossRepository: false }),
        });
        const noPrNoKept = splitShardGap(EXPECTED_SHARDS, 'graph worktree-completed · worktree-only completion: PR creation skipped', null, repo, {
          git,
          prHead: () => {
            throw new Error('gh offline');
          },
        });
        const unsafeFlagBranch = splitShardGap(
          EXPECTED_SHARDS,
          `worktree-only completion: PR creation skipped\nCAPSULE_KEPT UNION-NOTES-ARE-NOT-CODE-1 branch=-evil head=${keptHead}`,
          null,
          repo,
          { git },
        );
        const traversalBranch = splitShardGap(
          EXPECTED_SHARDS,
          `worktree-only completion: PR creation skipped\nCAPSULE_KEPT UNION-NOTES-ARE-NOT-CODE-1 branch=capsule/a..b head=${keptHead}`,
          null,
          repo,
          { git },
        );
        const mismatchedHead = splitShardGap(
          EXPECTED_SHARDS,
          'worktree-only completion: PR creation skipped\nCAPSULE_KEPT UNION-NOTES-ARE-NOT-CODE-1 branch=capsule/a8fd879d-cff head=0000000000000000000000000000000000000000',
          null,
          repo,
          { git },
        );
        const missingShardKept = splitShardGap(
          EXPECTED_SHARDS,
          `worktree-only completion: PR creation skipped\nCAPSULE_KEPT UNION-NOTES-ARE-NOT-CODE-1 branch=capsule/missing-shard head=${partialHead}`,
          null,
          repo,
          { git },
        );

        const checks: [string, boolean][] = [
          [
            'E1: shipped driver accepts completed CAPSULE_KEPT child with all 3 scaffolded shards',
            shippedComplete.end.state === 'done' &&
              shippedComplete.treeRead === 'HEAD' &&
              JSON.stringify(shippedComplete.files) === JSON.stringify(EXPECTED_SHARDS),
          ],
          [
            'E1: shipped driver blocks kept child missing a scaffolded proof shard',
            shippedMissingShard.end.state === 'blocked' &&
              shippedMissingShard.end.reason.includes('missing its proof shards') &&
              shippedMissingShard.end.reason.includes('union-notes-report-acceptance.yaml'),
          ],
          [
            'E1: shipped driver blocks named PR when prHead and ls-remote both fail',
            shippedNoPrHead.end.state === 'blocked' &&
              shippedNoPrHead.prReads === 1 &&
              shippedNoPrHead.remoteReads === 1 &&
              shippedNoPrHead.end.reason.includes('head unconfirmed') &&
              shippedNoPrHead.end.reason.includes('proof shards unverified'),
          ],
          [
            'C1/U1: non-shipped driver without PR stays blocked instead of counting worktree-completed as done',
            nonShippedNoPr.end.state === 'blocked' && nonShippedNoPr.end.reason.includes('no PR named'),
          ],
          [
            'C1/U1: non-shipped driver with confirmed PR head and all 3 shards completes as done',
            nonShippedConfirmedPr.end.state === 'done',
          ],
          [
            'C1/U1: non-shipped driver with unconfirmed PR head (bad sha != commit) stays blocked',
            nonShippedUnconfirmedPrHead.end.state === 'blocked' &&
              nonShippedUnconfirmedPrHead.end.reason.includes('unreadable') &&
              nonShippedUnconfirmedPrHead.end.reason.includes('proof shards unverified'),
          ],
          [
            'C1/U1: non-shipped driver blocks when reply sha does not match PR #42 remote ref',
            nonShippedMismatchedRemote.end.state === 'blocked' &&
              nonShippedMismatchedRemote.end.reason.includes('is not the PR #42 head') &&
              nonShippedMismatchedRemote.end.reason.includes('proof shards unverified'),
          ],
          [
            'C1/U1: non-shipped driver blocks when named PR head cannot be read and shard was omitted',
            nonShippedMissingShardOnPr.end.state === 'blocked' &&
              nonShippedMissingShardOnPr.end.reason.includes('head unconfirmed') &&
              nonShippedMissingShardOnPr.end.reason.includes('proof shards unverified'),
          ],
          [
            'C1: CAPSULE_KEPT worktree-completed with matching local branch and 3 proof shards verifies (null)',
            keptOk === null,
          ],
          [
            'E1: nested self-implement worktree resolves via salvageCheckout and verifies proof shards',
            resolvedNested === nested && nestedOk === null,
          ],
          [
            'U1: confirmed prHead with all 3 proof shards verifies (null)',
            prConfirmedOk === null,
          ],
          [
            'C1: confirmed prHead missing proof shards reports missing shards',
            prMissingShard?.includes('is missing its proof shards') === true &&
              prMissingShard?.includes('union-notes-report-acceptance.ts') === true,
          ],
          [
            'C1: worktree-completed without PR ref or CAPSULE_KEPT remains unconfirmed',
            noPrNoKept?.includes('split child PR head unconfirmed') === true &&
              noPrNoKept?.includes('proof shards unverified') === true,
          ],
          [
            'C1: unsafe flag-like CAPSULE_KEPT branch is rejected as unconfirmed',
            unsafeFlagBranch?.includes('split child PR head unconfirmed') === true &&
              unsafeFlagBranch?.includes('proof shards unverified') === true,
          ],
          [
            'C1: traversal CAPSULE_KEPT branch with .. is rejected as unconfirmed',
            traversalBranch?.includes('split child PR head unconfirmed') === true &&
              traversalBranch?.includes('proof shards unverified') === true,
          ],
          [
            'C1: mismatched CAPSULE_KEPT head is rejected as unconfirmed',
            mismatchedHead?.includes('split child PR head unconfirmed') === true &&
              mismatchedHead?.includes('proof shards unverified') === true,
          ],
          [
            'C1: CAPSULE_KEPT branch missing proof shards reports missing shards',
            missingShardKept?.includes('is missing its proof shards') === true,
          ],
        ];

        for (const [name, ok] of checks) {
          ctx.recorder.event('fu-20079-rest-open.check', { name, ok });
        }
        const failed = checks.filter(([, ok]) => !ok).map(([name]) => name);
        return failed.length === 0
          ? { ok: true as const }
          : simWorldFailure(failed.join('; '), JSON.stringify({ failed }));
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
  },
  {
    id: 'GOAL-LAND-REPAIR-64937-PROOF',
    title: 'Split child recovery continues to verify PR heads and proof shards',
    async run(ctx) {
      return simWorldScenarios[0]!.run(ctx);
    },
  },
];
