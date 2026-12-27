// Private worker for the train serve. IPC closes when the parent exits; no CLI door or flags.
// Initialize the facts barrel first, as the CLI entry does, before loading its consumers.
import '../../kit/resource-facts/index.js';
import { parseLandTrainPolicy } from './plan.js';
import { defaultLandDeps, resetLandResolveCaches } from '../../cli/land-graph-cli.js';
import { livePaths, livePorts, loadLandTrainPolicyFile, resolveCars, resetResolveReaderCaches } from './live.js';
import { resetHqGitOffloadMemo, resetHqGitOffloadPolicyCache } from '../../kit/hq-git-offload/index.js';
import { resetGitReadCacheMemo } from '../../kit/git-read-cache/index.js';
import { resetReceiptIdentityPolicyCache } from '../../kit/receipt-identity/index.js';
import { resetOpsValuesMemo } from '../../kit/ops-values/reader.js';

if (!process.send) throw new Error('train reader requires IPC');
process.on('disconnect', () => process.exit(0));
process.on('message', async (message: unknown) => {
  const q = message as { id?: unknown; prs?: unknown; share?: unknown };
  if (!Number.isSafeInteger(q?.id) || !Array.isArray(q.prs) || !q.prs.every(pr => Number.isSafeInteger(pr) && pr > 0)
    || !Number.isSafeInteger(q.share) || (q.share as number) < 1) return;
  try {
    // Construct every dependency anew: policy, ops values, receipts and holds may have changed.
    resetOpsValuesMemo(); resetReceiptIdentityPolicyCache();
    resetResolveReaderCaches(); resetLandResolveCaches(); resetHqGitOffloadMemo(); resetHqGitOffloadPolicyCache(); resetGitReadCacheMemo();
    const paths = livePaths();
    const policy = parseLandTrainPolicy(loadLandTrainPolicyFile(undefined, paths.stateRoot));
    const ports = livePorts(policy, paths);
    const deps = defaultLandDeps();
    const share = q.share as number;
    const result = await resolveCars(q.prs, paths, deps, undefined, undefined, {
      ledger: e => ports.ledger(e), clashesLater: share > 1,
      rehome: deps.rehome && share > 1 ? { ...deps.rehome, perTickMax: Math.max(1, Math.floor(deps.rehome.perTickMax / share)) } : deps.rehome,
    });
    if (process.connected) process.send?.({ id: q.id, result });
  } catch (error) {
    if (process.connected) process.send?.({ id: q.id, error: error instanceof Error ? error.message : String(error) });
  }
});
