import { execFileSync, spawnSync } from 'node:child_process';
import { runSelfImplement } from '../../../self-implement/orchestrator.js';
import { seams } from '../../../self-implement/test-seams.js';
import { graphTerminalStatus, judgeGraphRunEnd, parseGraphRunEnd } from '../../../worker/child-harness-graph.js';
import { endAfterShip, shipLocal } from '../../../worker/capsule-ship-to-hq.js';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { defaultSeams } from '../../../self-implement/seams.js';
import { runHeadlessGoalLoopPty } from '../../../self-implement/headless-elanous-driver.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-CASE-REPAIR-F975DF61-24855-1-PROOF',
  title: 'Incomplete changed children are not shipped as complete',
  async run(ctx) {
    const cwd = join(ctx.universeRoot, 'child-worktree');
    mkdirSync(cwd, { recursive: true });
    const init = spawnSync('git', ['init', cwd], { encoding: 'utf8' });
    if (init.status !== 0) return simWorldFailure('Could not initialize child worktree');
    const git = (args: readonly string[]) => execFileSync('git', ['-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    writeFileSync(join(cwd, 'base.txt'), 'base\n');
    git(['add', 'base.txt']);
    git(['commit', '-qm', 'base']);
    const base = git(['rev-parse', 'HEAD']).trim();
    git(['update-ref', 'refs/remotes/origin/main', base]);
    writeFileSync(join(cwd, 'work.txt'), 'partial work\n');
    const run = (name: 'failed' | 'complete') => {
      let executionId = '';
      return defaultSeams({
        ptyAvailable: () => true,
        runHeadlessGoalLoopPty: (opts) => runHeadlessGoalLoopPty({
          ...opts, stateDir: ctx.universeRoot, ptyAvailable: () => true,
          readPublisherStateDir: () => ctx.universeRoot,
          readLifecycle: () => [{ id: 1, record: {
            runId: 'sim-child-terminal', ptyId: executionId, subjectPtyId: executionId, depth: 1, role: 'child', seq: 1, at: 1,
            class: 'progress', name, payload: name === 'failed' ? { reason: 'Dependency unavailable' } : { summary: 'done', changedFiles: [] }, truncated: false,
          } }] as never,
          spawn: ((options: { id: string }) => {
            executionId = options.id;
            return { id: options.id, write: () => {}, renderScreen: async () => '', renderScreenPng: async () => null,
              snapshot: () => 'Quoted BLOCKED is not a verdict', drainDelta: () => '', isAlive: () => false, exitCode: 0, kill: () => {} };
          }) as never,
        }),
      }).implement({ cwd, feature: 'Implement the goal', runId: 'sim-child-terminal' });
    };
    const blocked = await run('failed');
    if (blocked.terminalStatus?.changed !== true || blocked.ok !== false || !blocked.summary.includes('Dependency unavailable')) {
      return simWorldFailure('Changed blocked child must remain incomplete with its reason');
    }
    const completed = await run('complete');
    if (completed.ok !== true || completed.terminalStatus?.changed !== true) {
      return simWorldFailure('Changed completed child must succeed');
    }
    const result = await runSelfImplement({
      feature: 'Implement the goal', maxReworkRounds: 0,
      seams: seams({
        createWorktree: async ({ branch, base: requested }) => ({ path: cwd, branch, base: requested, resolvedBase: base, invokedHead: base }),
        implement: async () => run('failed'),
        preservationHasChanges: () => false,
      }),
    });
    if (result.ok !== false || result.stage !== 'aborted' || !result.detail?.includes('Dependency unavailable')) {
      return simWorldFailure('Orchestrator must abort with the blocked reason');
    }
    const terminals = graphTerminalStatus('graphs/units/si-pipeline/si-pipeline.yaml', process.cwd());
    const end = judgeGraphRunEnd(parseGraphRunEnd(JSON.stringify(result)), 0, terminals, null);
    if (end.state !== 'blocked' || !end.reply.includes('Dependency unavailable')) {
      return simWorldFailure('Child harness must keep the aborted result blocked');
    }
    const shipped = shipLocal({ id: 'sim-child', goalId: 'SIM-CHILD', goal: 'Implement the goal', baseSha: base, end,
      policy: { env: 'SHIP', value: '1', from: 'a', runtime: 'b', branchPrefix: 'capsule/' }, git });
    const final = endAfterShip(end, shipped);
    if (!shipped.line.startsWith('CAPSULE_KEPT ') || !shipped.branch || final.state !== 'blocked' || !final.reason.includes('CAPSULE_KEPT') || final.reply.includes('CAPSULE_SHIP')) {
      return simWorldFailure('Blocked work must be kept, not shipped');
    }
    if (git(['show', `${shipped.branch}:work.txt`]) !== 'partial work\n') return simWorldFailure('Kept branch must contain the work');
    ctx.recorder.event('child-terminal', { blocked: 'incomplete', reason: 'Dependency unavailable', completed: 'success' });
    return { ok: true };
  },
}];