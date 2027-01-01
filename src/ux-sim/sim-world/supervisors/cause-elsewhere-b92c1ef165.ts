// CAUSE-ELSEWHERE-B92C1EF165 — knownTestTick admits synthetic test files in isolated roots, closes landed PRs without gh, and keeps neverOnMain when git is supplied
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gitAt } from '../../../git-fs/smart-run.js';
import { failures } from '../../../kit/failure-inbox/index.js';
import { readLedger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { loadPipelineCheckPolicy } from '../../../kit/pipeline-check/index.js';
import { knownTestTick } from '../../../land-graph/train/known-test-repair.js';
import { reportTests } from '../../../land-graph/train/known-tests.js';
import { simWorldScenarios as mainRepairKindAndUnread } from './MAIN-REPAIR-KIND-AND-UNREAD.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'CAUSE-ELSEWHERE-B92C1EF165',
    title: 'knownTestTick admits synthetic test files in isolated roots, closes landed PRs without gh, and keeps neverOnMain when git is supplied',
    async run(ctx) {
      const now = new Date('2026-12-22T11:01:00Z');
      const conductorDir = (root: string) => loadPipelineCheckPolicy().sources.paths.conductor_dir!.replace('{stateRoot}', root);

      // C1: MAIN-REPAIR-KIND-AND-UNREAD passes end-to-end in an isolated universeRoot.
      const c1Root = join(ctx.universeRoot, 'c1-unread');
      mkdirSync(c1Root, { recursive: true });
      const c1 = await mainRepairKindAndUnread[0]!.run({ ...ctx, universeRoot: c1Root });
      if (!c1.ok) return simWorldFailure('C1-main-repair-kind-and-unread', JSON.stringify(c1));

      // U1a: synthetic test files in an isolated state root are not rejected against real origin/main; ledger.json is created.
      const synthRoot = join(ctx.universeRoot, 'u1-synthetic');
      mkdirSync(synthRoot, { recursive: true });
      reportTests(synthRoot, 'pregate', now, ['src/synthetic-only-one.test.ts > case a', 'src/synthetic-only-two.test.ts > case b']);
      const synthRows = await knownTestTick(synthRoot, now);
      const synthLedgerFile = join(conductorDir(synthRoot), 'ledger.json');
      if (!existsSync(synthLedgerFile)) return simWorldFailure('U1a-ledger-missing', synthLedgerFile);
      const synthGoals = Object.values(readLedger({ dir: conductorDir(synthRoot) }).goals);
      if (synthRows.length !== 2 || synthGoals.length !== 2 || !synthGoals.every(g => g.kind === 'main-red'))
        return simWorldFailure('U1a-synthetic-rejected', JSON.stringify({ rows: synthRows.length, goals: synthGoals.length }));

      // U1b: knownTestTick closes the failure ticket when a land report witnesses the PR merge, without calling gh.
      const landRoot = join(ctx.universeRoot, 'u1-landed');
      mkdirSync(landRoot, { recursive: true });
      reportTests(landRoot, 'pregate', now, ['src/cut.test.ts > release seed 1']);
      const opened = await knownTestTick(landRoot, now);
      const landDir = conductorDir(landRoot);
      const ledger = readLedger({ dir: landDir });
      const goalId = opened[0]?.goalId;
      if (!goalId || !ledger.goals[goalId]) return simWorldFailure('U1b-goal-missing', JSON.stringify(opened));
      ledger.goals[goalId]!.pr = 27;
      writeFileSync(join(landDir, 'ledger.json'), JSON.stringify(ledger));
      const fixed: string[] = [];
      reportTests(landRoot, 'land', now, [], undefined, 27);
      const closed = await knownTestTick(landRoot, now, (k, pr) => fixed.push(`${k}:${pr}`));
      const ticket = failures(landRoot).find(r => r.goalId === goalId);
      if (fixed.length !== 1 || !closed[0]?.closed || ticket?.proof !== 'PR merged #27')
        return simWorldFailure('U1b-land-close-failed', JSON.stringify({ fixed, closed: closed[0]?.closed, proof: ticket?.proof }));

      // E1: when a real git runner is supplied, neverOnMain still filters out branch-only test files.
      const gitRoot = join(ctx.universeRoot, 'e1-real-git');
      const repoDir = join(gitRoot, 'repo');
      mkdirSync(join(repoDir, 'src'), { recursive: true });
      writeFileSync(join(repoDir, 'src', 'on-main.test.ts'), 'export {};\n');
      const git = (...args: string[]) => execFileSync('git', ['-C', repoDir, '-c', 'user.name=scene', '-c', 'user.email=scene@example.invalid', ...args], { stdio: 'ignore' });
      git('init', '-q');
      git('add', '.');
      git('commit', '-q', '-m', 'main');
      git('update-ref', 'refs/remotes/origin/main', 'HEAD');
      reportTests(gitRoot, 'pregate', now, ['src/on-main.test.ts > main case', 'src/branch-only.test.ts > branch case']);
      const kept = await knownTestTick(gitRoot, now, undefined, gitAt(repoDir));
      if (kept.length !== 1 || kept[0]?.testId !== 'src/on-main.test.ts > main case')
        return simWorldFailure('E1-never-on-main-mismatch', JSON.stringify(kept.map(r => r.testId)));

      ctx.recorder.event('cause-elsewhere.verified', {
        c1: c1.ok,
        synthGoals: synthGoals.length,
        landedProof: ticket.proof,
        kept: kept.map(r => r.testId),
      });
      return { ok: true };
    },
  },
];
