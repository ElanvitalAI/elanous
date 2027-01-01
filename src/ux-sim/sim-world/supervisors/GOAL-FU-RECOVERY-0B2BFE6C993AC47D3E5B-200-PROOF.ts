import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fleetMissionCheckoutScript } from '../../../kit/fleet-conductor/index.js';
import { proposalGoalText } from '../../../kit/fleet-conductor/foreign-pr.js';
import { loadFleetConductorPolicy, missionLaunchScript, nodeHarvest, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { failures } from '../../../kit/failure-inbox/index.js';
import { causeOf, loadCausePolicy } from '../../../kit/fleet-conductor/failure-causes.js';
import { failedGoalPlacedAgainThenHarvested } from '../fleet/failed-goal-placed-again.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const fail = (reason: string, data?: unknown): SimWorldScenarioOutcome =>
    ({ ok: false, reason, diff: JSON.stringify(data ?? reason) });
  const root = mkdtempSync(join(ctx.universeRoot ?? tmpdir(), 'fu-recovery-200-'));
  try {
    const policy = loadFleetConductorPolicy();
    const remote = join(root, 'remote.git');
    const seed = join(root, 'seed');
    const git = (...args: string[]) => execFileSync('git', args, { cwd: seed, encoding: 'utf8' }).trim();
    mkdirSync(seed, { recursive: true });
    git('init', '-q', '-b', 'main');
    git('config', 'user.name', 'sim');
    git('config', 'user.email', 'sim@example.invalid');
    git('commit', '-qm', 'base', '--allow-empty');
    git('branch', 'owner');
    writeFileSync(join(seed, 'fresh'), 'main');
    mkdirSync(join(seed, 'scripts'));
    writeFileSync(join(seed, 'scripts/ci-typecheck-changed.ts'), 'process.exit(0);\n');
    git('add', '.');
    git('commit', '-qm', 'advance main');
    git('clone', '-q', '--bare', '.', remote);
    git('switch', '-q', 'owner');
    writeFileSync(join(seed, 'target'), 'owner');
    git('add', '.');
    git('commit', '-qm', 'owner');
    const head = git('rev-parse', 'HEAD');
    const proposal = 'fleet/proposal-7-' + head.slice(0, 12);
    git('push', '-q', remote, 'HEAD:refs/pull/7/head');
    const guard = { pr: 7, owner: 'sim', branch: 'owner', proposal, head };
    const prompt = proposalGoalText('', 7, { ...guard, right: 'proposal', why: 'sim' }, policy.foreignPr);
    const publish = prompt.match(/`(git push [^`]+)`/)![1]!;
    const checkout = fleetMissionCheckoutScript({
      ...policy,
      placement: { ...policy.placement, remoteRepo: join(root, 'checkout'), repoUrl: remote },
    }, 7, join(root, 'absent'));

    for (const mode of ['stale', 'outside', 'moved'] as const) {
      if (mode !== 'stale') git('push', '-q', remote, ':refs/heads/' + proposal);
      const work = join(root, mode);
      mkdirSync(work, { recursive: true });
      const script = missionLaunchScript({
        pathEnv: '',
        work,
        checkout,
        guard,
        command: `
          test -f fresh && test -f target || exit 2
          gh() { echo "$@" > "$w/opened"; }
          ${mode === 'stale' ? 'git checkout -q --detach "$repair_head"' : ''}
          ${mode === 'outside' ? 'touch a b c d' : 'echo fixed >> target'}
          git add . && git -c user.name=sim -c user.email=sim@example.invalid commit -qm fix || exit 3
          ${mode === 'moved' ? 'git update-ref refs/remotes/origin/main "$(git -c user.name=sim -c user.email=sim@example.invalid commit-tree -p origin/main -m landed origin/main^{tree})"' : ''}
          ${publish} || exit 4
          touch "$w/receipt.tmp"`,
      });
      const res = spawnSync('sh', ['-c', script], { encoding: 'utf8' });
      ctx.recorder.event('proposal.push', { mode, status: res.status });
      const accepted = mode !== 'outside';
      if (res.status !== (accepted ? 0 : 4)) return fail(`mode-${mode}-status`, { expected: accepted ? 0 : 4, observed: res.status, stderr: res.stderr });
      if (existsSync(join(work, 'opened')) !== accepted) return fail(`mode-${mode}-opened`);
    }

    if (existsSync(join(root, 'stale/diff-refused'))) return fail('stale-repair-refused');
    // The historical incident must still reach the retry classification.
    const recorded = 'incomplete blocked · repair-diff-refused — push refused. Repair diff refused for 989c6cc22b3b9e8355bdb2366bdd16d7a0bee53f at f9956c696ba12c3250588bebfd03285ad9916a04: Error: pinned repair base is not an ancestor of the proposed head Fix these errors, commit and retry the push.';
    const causePolicy = loadCausePolicy();
    for (const reason of [recorded]) {
      const cause = causeOf({ class: 'agent-fail', failureClass: 'repair-diff-refused', reason }, causePolicy);
      if (cause.cause !== 'repair-base-moved') return fail('recorded-ancestry-classification', cause);
    }
    const unreadable = causeOf({ class: 'agent-fail', failureClass: 'repair-diff-refused', reason: 'repair-diff-refused Error: could not check pinned repair base ancestry (git status 128)' }, causePolicy);
    if (unreadable.cause !== 'unnamed') return fail('unreadable-ancestry-classification', unreadable);
    const outsideRefusal = readFileSync(join(root, 'outside/diff-refused'), 'utf8');
    if (!outsideRefusal.includes('outside target 4/3')) return fail('outside-refusal-text', outsideRefusal);

    // Harvest two different goals/commits/hosts with the same merge-base cause, and two with outside-target cause.
    // The product must register ONE cell per cause, not one per commit or host.
    const dir = join(root, 'agents', 'fleet');
    mkdirSync(dir, { recursive: true });
    const goals: Record<string, { id: string; batch: string; status: string; attempts: number }> = {
      'G-ANC-1': { id: 'G-ANC-1', batch: 'b1', status: 'placed', attempts: 0 },
      'G-ANC-2': { id: 'G-ANC-2', batch: 'b2', status: 'placed', attempts: 0 },
      'G-OUT-1': { id: 'G-OUT-1', batch: 'b3', status: 'placed', attempts: 0 },
      'G-OUT-2': { id: 'G-OUT-2', batch: 'b4', status: 'placed', attempts: 0 },
    };
    const batches = {
      b1: { id: 'b1', goals: ['G-ANC-1'], executionPath: 'mission', state: 'placed', host: 'spot-1' },
      b2: { id: 'b2', goals: ['G-ANC-2'], executionPath: 'mission', state: 'placed', host: 'spot-2' },
      b3: { id: 'b3', goals: ['G-OUT-1'], executionPath: 'mission', state: 'placed', host: 'spot-3' },
      b4: { id: 'b4', goals: ['G-OUT-2'], executionPath: 'mission', state: 'placed', host: 'spot-4' },
    };
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals, batches }));
    const sha = (ch: string) => ch.repeat(40);
    const summaries: Record<string, string> = {
      b1: `repair-diff-refused Repair diff refused for ${sha('1')} at ${sha('2')}: Error: Command failed: git merge-base --is-ancestor ${sha('3')} ${sha('2')}`,
      b2: `repair-diff-refused Repair diff refused for ${sha('4')} at ${sha('5')}: Error: Command failed: git merge-base --is-ancestor ${sha('6')} ${sha('5')}`,
      b3: `repair-diff-refused Repair diff refused for ${sha('7')} at ${sha('8')}: Error: files 7/60, outside target 4/3`,
      b4: `repair-diff-refused Repair diff refused for ${sha('9')} at ${sha('a')}: Error: files 5/60, outside target 4/3: a, b, c, d`,
    };
    const ports: Partial<ConductorPorts> = {
      hosts: () => ['spot-1', 'spot-2', 'spot-3', 'spot-4'],
      proposalSnapshot: () => [],
      readMission: (_host, batchId) => ({ status: 'failed', summary: summaries[batchId]! }),
    };
    nodeHarvest({ dir, policy, runId: 'sim', now: new Date(), ports: ports as ConductorPorts });
    const rows = failures(root);
    ctx.recorder.event('failure-inbox.rows', { count: rows.length, counts: rows.map(r => r.count) });
    if (rows.length !== 2) return fail('expected-one-cell-per-cause', { count: rows.length, rows: rows.map(r => ({ id: r.id, count: r.count, line: r.line })) });
    if (!rows.every(r => r.count === 2)) return fail('expected-count-2-per-cause', rows.map(r => ({ id: r.id, count: r.count })));
    // Its own rows E1 and U1: this goal is placed again after its first capsule failed, and its open PR is harvested.
    try { failedGoalPlacedAgainThenHarvested(ctx, 'FU-RECOVERY-0B2BFE6C993AC47D3E5B-200'); } catch (error) { return fail('not-placed-again-or-not-harvested', String(error)); }
    return { ok: true };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-RECOVERY-0B2BFE6C993AC47D3E5B-200-PROOF',
  title: 'Repair diff refusals distinguish honest from wrong and fold one cell per cause',
  run,
}];
