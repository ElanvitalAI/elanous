import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { cutReleaseBranchForRun } from '../../../../scripts/release-loop/version-node.js';
import { createTempGitRemote } from '../../temp-git-remote.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const version = '0.4.7';
const branch = `release/${version}`;

export interface CutPinEvidence {
  mainAtCut: string;
  mainAfter: string;
  cutSha: string;
  branchAfter: string;
  reusedSha: string | null;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RELEASE-NO-FREEZE-GUARD-4',
  title: 'Release branch stays pinned when main advances after the cut',
  async run(ctx): Promise<SimWorldScenarioOutcome> {
    const fixture = createTempGitRemote();
    const { seed, checkout, remote, git } = fixture;
    const tip = (branchName: string) => git(remote, ['rev-parse', `refs/heads/${branchName}`]);
    try {
      for (const key of ['user.name', 'user.email']) {
        git(checkout, ['config', key, git(seed, ['config', key])]);
      }
      git(checkout, ['config', 'commit.gpgsign', 'false']);
      writeFileSync(join(seed, 'package.json'), JSON.stringify({ version }));
      git(seed, ['add', 'package.json']);
      git(seed, ['commit', '-m', 'Set fixture release version']);
      git(seed, ['push', 'origin', 'main']);

      const mainAtCut = tip('main');
      const deps = { freeze: () => null, runId: 'sim-cut-pin', root: ctx.universeRoot };
      const cut = cutReleaseBranchForRun(checkout, version, { ...deps, baseCommit: mainAtCut });
      const cutSha = tip(branch);
      ctx.recorder.event('release.cut-created', { branch, mainAtCut, cutSha });
      if (cut.commit !== cutSha || cut.base !== mainAtCut || cutSha === mainAtCut) {
        return { ok: false, diff: 'The new release branch does not match its cut receipt' };
      }

      fixture.advanceMain(1);
      const mainAfter = tip('main');
      ctx.recorder.event('release.main-advanced', { mainAtCut, mainAfter });
      const reused = cutReleaseBranchForRun(checkout, version, { ...deps, baseCommit: mainAfter });
      const branchAfter = tip(branch);
      const evidence: CutPinEvidence = { mainAtCut, mainAfter, cutSha, branchAfter, reusedSha: reused.commit };
      ctx.recorder.event('release.cut-pin-verified', { ...evidence });
      const ok = mainAfter !== mainAtCut && branchAfter === cutSha && reused.existing === true && reused.commit === cutSha;
      ctx.recorder.event('simkit.metric', { tasks: 1, completed: Number(ok), hints: 0, calls: 2 });
      return ok
        ? { ok: true }
        : { ok: false, diff: JSON.stringify(evidence), reason: 'The release pin changed or main did not advance' };
    } finally {
      fixture.cleanup();
    }
  },
}];
