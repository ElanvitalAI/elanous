import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { loadCellDoorPolicy, planCellNew, planSplitProofs } from '../../../kit/cell-door/index.js';
import { loadShipToHqPolicy } from '../../../worker/capsule-ship-to-hq.js';
import { createChildHarnessFleetDriver, type ChildHarnessHost } from '../../../worker/fleet-child-harness.js';
import { loadWorkerFleetPolicy } from '../../../worker/fleet.js';
import { currentElanWorkdirFacts, loadElanWorkdirPolicy, resolveElanWorkdirContract } from '../../../worker/workdir-contract.js';

/** The external child is simulated; the split-child driver, scaffold and git tree are real. */
export async function exerciseSplitChild(root: string, namedPr: boolean, missingShard = false) {
  const folder = mkdtempSync(join(root, 'fu20079-driver-'));
  const repo = join(folder, 'repo');
  const git = (cwd: string, args: readonly string[]) => execFileSync('git', [...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  try {
    mkdirSync(repo);
    git(repo, ['init', '-q', '-b', 'main']);
    git(repo, ['config', 'user.name', 'sim']);
    git(repo, ['config', 'user.email', 'sim@example.invalid']);
    writeFileSync(join(repo, 'README.md'), 'base\n');
    git(repo, ['add', '.']); git(repo, ['commit', '-qm', 'base']);
    git(folder, ['clone', '-q', '--bare', repo, 'origin.git']);
    git(repo, ['remote', 'add', 'origin', join(folder, 'origin.git')]);
    git(repo, ['fetch', '-q', 'origin']);
    const contract = planCellNew({ id: 'UNION-NOTES-REPORT-ACCEPTANCE', claims: ['union notes report'], edges: ['boundary'] }, loadCellDoorPolicy(), new Map()).contract;
    const files = planSplitProofs(contract, repo, loadCellDoorPolicy()).files;
    const expected = [
      'src/ux-sim/worlds/packs/supervisors/union-notes-report-acceptance.yaml',
      'src/ux-sim/worlds/expect/supervisors/union-notes-report-acceptance.json',
      'src/ux-sim/sim-world/supervisors/union-notes-report-acceptance.ts',
    ];
    const ship = loadShipToHqPolicy(resolve(import.meta.dir, '../../../../graphs/policies/worker-fleet.yaml'));
    let prReads = 0, remoteReads = 0, treeRead = '', head = '';
    const host: ChildHarnessHost = {
      git: (cwd, args) => {
        if (args[0] === 'ls-remote' && args.some(a => a.includes('refs/pull/'))) { remoteReads++; return ''; }
        if (args[0] === 'ls-tree' && args.includes('--') && expected.every(f => args.includes(f))) treeRead = args[3] ?? '';
        return git(cwd, args);
      },
      start: () => { throw new Error('body simulated in process'); }, rssBytes: () => null,
      prExists: () => null,
      prHead: () => { prReads++; throw new Error('PR read unavailable'); },
    };
    const driver = createChildHarnessFleetDriver(host, {
      afterDone: null, salvagePushPolicy: null,
      env: { [ship.env]: ship.value },
      runBody: async body => {
        if (missingShard) rmSync(join(body.cwd!, expected[0]!));
        git(body.cwd!, ['add', '.']); git(body.cwd!, ['commit', '-qm', 'proof shards']);
        head = git(body.cwd!, ['rev-parse', 'HEAD']).trim();
        git(body.cwd!, ['branch', 'capsule/a8fd879d-cff', head]);
        const reply = `graph worktree-completed · worktree-only completion: PR creation skipped\nCAPSULE_KEPT UNION-NOTES-ARE-NOT-CODE-1 branch=${namedPr ? 'capsule/not-present' : 'capsule/a8fd879d-cff'} head=${head}${namedPr ? `\nhttps://example.invalid/a/b/pull/42\nsha ${head}` : ''}`;
        return { state: 'done', turns: 1, sessionId: 'sim', reply, reason: 'terminal worktree-completed (done)' };
      },
    });
    const policy = loadWorkerFleetPolicy();
    const stateRoot = join(folder, 'state');
    mkdirSync(stateRoot, { recursive: true });
    const workdir = resolveElanWorkdirContract({ ...currentElanWorkdirFacts({ run: 'fu20079', repo }), universe: 'sim', stateRoot, configDir: stateRoot, prodRoot: join(folder, 'prod'), stateDirSource: 'sim' }, loadElanWorkdirPolicy());
    const capsule = await driver.spawn({ goal: 'split child', owner: 'test', params: { repo, workdir, splitChild: { contract, files } } }, policy.drivers['child-harness']!, () => {}, policy);
    await driver.cleanup!(capsule.ref, policy.drivers['child-harness']!);
    const end = driver.end(capsule.ref)!;
    return { end, files, expected, head, treeRead, prReads, remoteReads };
  } finally { rmSync(folder, { recursive: true, force: true }); }
}
