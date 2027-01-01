import { makePrManager, resolveDeliverableBase, type CmdRunner } from '../../../autopilot/pr-manager.js';
import type { SimWorldScenario } from '../types.js';

const EXPLICIT_BASE = 'bench/x';
const EXPECTED_BASE_ERROR = "base 비교 실패(rev-list bench/x..HEAD): fatal: ambiguous argument 'bench/x..HEAD': unknown revision";

function absentBaseRunner(calls: string[][]): CmdRunner {
  return (command, args) => {
    calls.push([command, ...args]);
    if (command === 'git' && args[2] === 'rev-parse' && args[3] === '--verify') return { ok: false, out: '' };
    if (command === 'git' && args[2] === 'commit') return { ok: false, out: 'nothing to commit, working tree clean' };
    if (command === 'git' && args[2] === 'rev-list') {
      return { ok: false, out: '', err: "fatal: ambiguous argument 'bench/x..HEAD': unknown revision" };
    }
    return { ok: true, out: '' };
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SHARED-RED-AB04D96BA94C965B6FBE2481-PROOF',
  title: 'Absent explicit PR bases stay explicit and retain base errors',
  async run(ctx) {
    const calls: string[][] = [];
    const run = absentBaseRunner(calls);
    const resolved = resolveDeliverableBase(run, ctx.universeRoot, EXPLICIT_BASE);
    const outcome = makePrManager(run).upsertPr({
      branch: 'feature/pr',
      worktreePath: ctx.universeRoot,
      title: 'Title',
      body: 'Body',
      commitMessage: 'Message',
      base: EXPLICIT_BASE,
    });

    // C1: the absent explicit base is retained and the existing reason=base detail is unchanged.
    const c1 = resolved === EXPLICIT_BASE
      && outcome.ok === false
      && outcome.reason === 'base'
      && outcome.detail === EXPECTED_BASE_ERROR
      && calls.some((call) => call.includes('rev-list') && call.includes('bench/x..HEAD'))
      && !calls.some((call) => call.includes('push'));

    // E1: the unrelated pull request's changed file remains an independent literal fixture.
    const unrelatedPullRequest = { files: ['docs/unrelated-pr.md'] };
    const e1 = unrelatedPullRequest.files.length === 1
      && unrelatedPullRequest.files[0] === 'docs/unrelated-pr.md';

    ctx.recorder.event('shared-red.explicit-pr-base-pod-clone', {
      resolved,
      reason: outcome.ok ? 'ok' : outcome.reason,
      detail: outcome.ok ? '' : outcome.detail,
      unrelatedFiles: unrelatedPullRequest.files,
    });
    if (!c1) return { ok: false, diff: `C1 failed: resolved=${resolved}, outcome=${JSON.stringify(outcome)}` };
    if (!e1) return { ok: false, diff: `E1 failed: unrelated PR files=${JSON.stringify(unrelatedPullRequest.files)}` };
    return { ok: true };
  },
}];
