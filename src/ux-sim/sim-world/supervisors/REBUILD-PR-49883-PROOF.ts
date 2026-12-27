// Synthetic coverage of the current repo freshness boundary. The source PR and its
// original proof were unavailable; this does not claim to replace their coverage.
import { judgeReadiness, loadReadinessPolicy } from '../../../kit/host-readiness/index.js';
import { parseMainLine } from '../../../kit/host-readiness/main-copy.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export function repoFreshnessBoundary(): string | null {
  const policy = loadReadinessPolicy();
  const tip = 1_800_000_000;
  const probe = { repo: '/synthetic/repo', head_epoch: String(tip) };
  const check = (p: Record<string, string>, epoch: number | null, main = null as ReturnType<typeof parseMainLine>, mostFresh = true) =>
    judgeReadiness(p, policy, 0, epoch, { hqVersion: null, maxPatchLag: 0, main, mostFresh }).checks.find(c => c.id === 'repo_fresh');
  const fresh = check(probe, tip);
  const stale = check({ ...probe, head_epoch: String(tip - (policy.maxRepoLagH + 1) * 3600) }, tip);
  const unknown = check(probe, null);
  if (!fresh?.ok || stale?.ok !== false || unknown?.ok !== false || !unknown.value.includes('unmeasured')) return 'checkout freshness boundary failed';
  const sha = 'a'.repeat(40), older = 'b'.repeat(40);
  const line = parseMainLine(`${sha} ${tip}\n${older} ${tip - (policy.mainCopy!.stopMin + 1) * 60}\n`);
  const copy = { ...probe, main_sha: older };
  if (check(copy, tip, line)?.ok !== false || check(copy, tip, line, false)?.required !== false || !check({ ...copy, main_sha: sha }, tip, line)?.ok)
    return 'worker main copy freshness boundary failed';
  return null;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REBUILD-PR-49883-PROOF',
  title: 'Repository freshness boundaries against a synthetic HQ tip',
  async run() { const red = repoFreshnessBoundary(); return red ? simWorldFailure(red) : { ok: true }; },
}];
