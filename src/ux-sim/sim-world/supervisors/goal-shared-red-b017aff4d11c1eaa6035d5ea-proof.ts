// GOAL-SHARED-RED-B017AFF4D11C1EAA6035D5EA-PROOF — Explicit Pod PR base uses origin for git and branch name for gh
// This scene enters the real PR manager path; only the git/GitHub boundary is a deterministic fake.
import { debug } from '../../../debug/log.js';
import { makePrManager, type CmdRunner } from '../../../autopilot/pr-manager.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const EXPLICIT_BASE = 'bench/x';
const COMPARISON_BASE = 'origin/bench/x';
const HEAD_BRANCH = 'feature/pr';
const PR_URL = 'https://github.com/o/r/pull/42';
const UNRELATED_BODY_LINE = 'unrelated pull request change stays intact';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SHARED-RED-B017AFF4D11C1EAA6035D5EA-PROOF',
  title: 'Explicit Pod PR base uses origin for git and branch name for gh',
  async run(ctx) {
    const calls: string[][] = [];
    const debugEvents: string[] = [];
    const run: CmdRunner = (command, args) => {
      calls.push([command, ...args]);
      if (command === 'git' && args[2] === 'rev-parse' && args[3] === '--verify') {
        return { ok: args[5] === COMPARISON_BASE, out: '' };
      }
      if (command === 'git' && args[2] === 'commit') return { ok: false, out: 'nothing to commit, working tree clean' };
      if (command === 'git' && args[2] === 'rev-list') {
        return args[4] === `${COMPARISON_BASE}..HEAD` ? { ok: true, out: '2' } : { ok: false, out: '', err: 'unknown comparison ref' };
      }
      if (command === 'git' && args[2] === 'diff' && args[3] === '--name-only') {
        return args[4] === `${COMPARISON_BASE}..HEAD` ? { ok: true, out: 'src/changed.ts' } : { ok: false, out: '', err: 'unknown comparison ref' };
      }
      if (command === 'gh' && args[0] === 'pr' && args[1] === 'create') return { ok: true, out: PR_URL };
      return { ok: true, out: '' };
    };

    const originalLog = debug.log;
    debug.log = ((category: string, event: string) => {
      debugEvents.push(`${category}:${event}`);
    }) as typeof debug.log;
    try {
      const body = `Body\n${UNRELATED_BODY_LINE}`;
      const result = makePrManager(run).upsertPr({
        branch: HEAD_BRANCH,
        worktreePath: ctx.universeRoot,
        title: 'Title',
        body,
        commitMessage: 'Message',
        base: `  ${EXPLICIT_BASE}  `,
      });
      const comparison = calls.some(call => call.join(' ') === `git -C ${ctx.universeRoot} rev-list --count ${COMPARISON_BASE}..HEAD`)
        && calls.some(call => call.join(' ') === `git -C ${ctx.universeRoot} diff --name-only ${COMPARISON_BASE}..HEAD`);
      const ghCreate = calls.find(call => call[0] === 'gh' && call[1] === 'pr' && call[2] === 'create') ?? [];
      const ghUsesBranchName = ghCreate.includes('--base') && ghCreate[ghCreate.indexOf('--base') + 1] === EXPLICIT_BASE;
      const preservesUnrelatedChange = ghCreate.some(arg => arg.includes(UNRELATED_BODY_LINE));
      const noFailureIncident = !debugEvents.includes('autopilot.pr-manager:pr-create-failure-incident');
      const c1 = result.ok && result.url === PR_URL && comparison && ghUsesBranchName && noFailureIncident;
      const e1 = preservesUnrelatedChange;
      ctx.recorder.event('explicit-base-pr', {
        result: result.ok ? 'opened' : 'failed',
        comparisonBase: COMPARISON_BASE,
        ghBase: ghCreate[ghCreate.indexOf('--base') + 1] ?? null,
        noFailureIncident,
        unrelatedChangePreserved: preservesUnrelatedChange,
      });
      ctx.recorder.event('simkit.metric', { tasks: 2, completed: Number(c1) + Number(e1), calls: calls.length });
      if (!c1) return simWorldFailure('explicit PR base did not open with the required git and gh refs');
      if (!e1) return simWorldFailure('unrelated pull request change was not preserved');
      return { ok: true };
    } finally {
      debug.log = originalLog;
    }
  },
}];
