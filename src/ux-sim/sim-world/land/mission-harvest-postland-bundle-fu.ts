import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runGitCommand } from '../../../git-fs/runner.js';
import { liveMissionInMain, loadFleetConductorPolicy } from '../../../kit/fleet-conductor/graph-nodes.js';
import { openPrNumberOf } from '../../../kit/fleet-conductor/mission-harvest.js';
import { harvestScene } from '../supervisors/GOAL-MISSION-AUTO-HARVEST-PROOF.js';
import type { SimWorldScenario } from '../types.js';

// Main has a patch twin for the ordinary commit, but the merge adds a file of its own.
function mergeLanding(root: string) {
  const policy = loadFleetConductorPolicy();
  const repo = mkdtempSync(join(root, 'repo-'));
  const git = (...args: string[]) => {
    const result = runGitCommand(repo, [
      '-c', 'user.name=Sim', '-c', 'user.email=sim@example.invalid', '-c', 'core.hooksPath=/dev/null', ...args,
    ]);
    if (result.status !== 0) throw new Error(`git ${args[0]} failed: ${result.stderr}`);
    return result.stdout.trim();
  };
  git('init', '-q', '-b', policy.ship.base);
  git('commit', '-q', '--allow-empty', '-m', 'base');
  git('checkout', '-qb', 'side');
  writeFileSync(join(repo, 'ordinary'), 'shared change\n');
  git('add', 'ordinary');
  git('commit', '-qm', 'side change');
  git('checkout', '-qb', 'mission', policy.ship.base);
  git('merge', '-q', '--no-ff', '--no-commit', 'side');
  writeFileSync(join(repo, 'resolution'), 'only on mission\n');
  git('add', 'resolution');
  git('commit', '-qm', 'merge with additional work');
  const head = git('rev-parse', 'HEAD');
  git('checkout', '-q', policy.ship.base);
  git('merge', '-q', '--squash', 'side');
  git('commit', '-qm', 'ordinary change only (#950999)');
  git('remote', 'add', policy.ship.remote, repo);
  git('config', 'url.' + repo + '.insteadOf', 'worker:checkout');
  return liveMissionInMain({ host: 'worker', checkout: 'checkout', branch: 'mission', head, batch: 'sim-merge', scan: 10 }, policy, repo);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MISSION-HARVEST-POSTLAND-BUNDLE-FU',
  title: 'Mission harvest retries incomplete writes and verifies parent and landing state',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot, 'postland-'));
    try {
      const { observed: o, retryStates } = await harvestScene(root);
      for (const [failure, state] of Object.entries(retryStates)) {
        if (state !== 'pass') return { ok: false, reason: `${failure} must remain retryable`, diff: `expected pass after failed write; observed ${JSON.stringify(state)}` };
      }
      const merge = mergeLanding(root);
      const lookup = openPrNumberOf(false, '[]', 'unavailable');
      const checks = {
        laneRetry: o.laneAfterFirstPass.length === 1 && o.evidenceCalls === 1 && o.evidence.length === 1
          && o.lane.filter(line => line.startsWith('950001|p0 mission-harvest SIM-MAH-SHIP · head=aaaaaaaaaaaa ')).length === 1,
        evidenceRetry: o.headMoved.laneAfterSecondPass[0]?.startsWith('950006|p0 mission-harvest SIM-MAH-HEAD-MOVED · head=666666666666 ')
          && o.headMoved.evidence.length === 1 && o.headMoved.evidence[0]?.startsWith('mission-harvest: PR #950006 head=555555555555 ')
          && o.lane.some(line => line.startsWith('950006|p0 mission-harvest SIM-MAH-HEAD-MOVED · head=555555555555 ')),
        stacked: o.stacked.afterFirstPass === 'pass' && o.stacked.readied && o.stacked.state === 'handled'
          && o.lane.some(line => line.startsWith('950002|p1 mission-harvest SIM-MAH-STACKED · head=bbbbbbbbbbbb ')),
        freshMain: o.lateLanded === 950950,
        parentLookup: lookup !== null && typeof lookup === 'object' && lookup.error === 'gh pr list: unavailable'
          && o.ghDown.shippedAtT1 === 0 && o.ghDown.unread[0] === 'parent PR lookup: gh pr list: answer is not a PR list'
          && o.shipped.filter(line => line.startsWith('SIM-MAH-GH-DOWN · ready')).length === 1,
        doneAuth: o.done401 === 'no change: the mission left no commits on its branch'
          && o.relaunched.join('|') === 'SIM-MAH-AUTH-TWICE codex → agy|SIM-MAH-CODEX-401 codex → agy'
          && o.degraded.join('|') === 'worker-a agy|worker-a codex|worker-a codex',
        mergeWork: 'landed' in merge && !merge.landed && merge.missing === 1,
      };
      ctx.recorder.event('mission.harvest.postland', { observed: o, merge, lookup, checks });
      const failures = Object.entries(checks).filter(([, ok]) => !ok).map(([name]) => name);
      return failures.length ? { ok: false, reason: 'Harvest regression', diff: failures.join(', ') } : { ok: true };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
