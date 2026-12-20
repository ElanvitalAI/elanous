// HQ owns both GitHub operations. The worker receives only a bundle and the pinned SHA.
import { randomUUID } from 'node:crypto';
import { createReadStream, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { liveShipToHq } from '../kit/fleet-conductor/graph-nodes.js';
import type { FleetConductorPolicy } from '../kit/fleet-conductor/index.js';
import { repairTargetOf, type RepairPrHead, type RepairTarget } from './capsule-repair-target.js';
import type { BatchEnvelope } from './fleet-batch.js';
import { realChildHarnessHost } from './fleet-child-harness.js';
import { collectChild } from './subagent-overflow-ssh.js';

export type ReadPr = (pr: number, repo: string) => RepairPrHead | null;

export async function sendRepairBundle(repo: string, pr: number, read: ReadPr, policy: FleetConductorPolicy,
  workerHead: string | undefined, open: (script: string) => ChildProcessWithoutNullStreams): Promise<RepairTarget & { comparison?: string }> {
  const view = read(pr, repo);
  const result = repairTargetOf(pr, view);
  if ('refused' in result) throw new Error(result.refused);
  const { target } = result;
  const git = (...args: string[]) => realChildHarnessHost.git(repo, args).trim();
  const ref = `refs/fleet-bundle/${randomUUID()}`;
  const dir = mkdtempSync(join(tmpdir(), 'repair-bundle-'));
  const file = join(dir, 'head.bundle');
  try {
    git('fetch', '-q', '--no-tags', '--no-write-fetch-head', '--refmap=', policy.ship.remote, `refs/heads/${target.branch}:${ref}`);
    if (git('rev-parse', ref) !== target.head) throw new Error('repair head moved before bundle');
    // The merge base is in the bundled history, even when the worker cannot fetch the PR base.
    let comparison: string | undefined;
    if (view?.base && /^[a-f0-9]{40}$/.test(view.base)) {
      try { git('cat-file', '-e', view.base); }
      catch { git('fetch', '-q', '--no-tags', '--no-write-fetch-head', policy.ship.remote, view.base); }
      comparison = git('merge-base', view.base, target.head);
    }
    // Reuse history the worker already has. An unrelated or newer checkout can take a self-contained bundle.
    let base = '';
    if (workerHead && /^[a-f0-9]{40}$/.test(workerHead)) {
      try { base = git('merge-base', workerHead, target.head); } catch { /* full bundle */ }
    }
    git('bundle', 'create', file, ref, ...(base && base !== target.head ? [`^${base}`] : []));
    const child = open(`file=$(mktemp) || exit 1
trap 'rm -f "$file"' EXIT
cat > "$file" && git fetch -q --no-tags --no-write-fetch-head "$file" ${ref}:refs/heads/capsule-base/${target.head}`);
    const [r] = await Promise.all([collectChild(child, null, { keepStdin: true, timeoutMs: policy.ship.timeoutSec * 1000, capBytes: 65536 }),
      pipeline(createReadStream(file), child.stdin)]);
    if (r.code !== 0) throw new Error(`repair bundle import failed: ${r.stderr.slice(-300)}`);
    return { ...target, comparison };
  } finally {
    rmSync(dir, { recursive: true, force: true });
    git('update-ref', '-d', ref);
  }
}

export function finishSpotRepair(repo: string, host: string, target: RepairTarget, read: ReadPr, policy: FleetConductorPolicy,
  envelope: BatchEnvelope): BatchEnvelope {
  if (envelope.state !== 'done') return envelope;
  const match = /^CAPSULE_SHIP (\S+) branch=([\w./-]+) head=([a-f0-9]{40}) original=([a-f0-9]{40})$/.exec(envelope.summary.trim().split('\n').at(-1)!);
  if (!match || match[1] !== envelope.id || match[4] !== target.head)
    return { ...envelope, state: 'failed', summary: 'missing or mismatched HQ repair receipt' };
  const branch = match[2]!, expectedHead = match[3]!;
  const stillOpen = () => {
    const current = repairTargetOf(target.pr, read(target.pr, repo));
    return 'target' in current && current.target.branch === target.branch && current.target.head === target.head;
  };
  const ship = liveShipToHq({ host, branch, expectedHead, goalId: `repair-${target.pr}-${expectedHead}`, title: '', body: '',
    repair: { ...target, stillOpen } }, policy, repo);
  // The repair owner recognizes this exact stranded line and retries on the host holding the commit.
  return ship.ok
    ? { ...envelope, summary: `CHILD_RESULT ${envelope.id} pr=${target.pr} head=${ship.head.slice(0, 12)} tests=gate via HQ` }
    : { ...envelope, state: 'failed', summary: `repair: stranded ${branch} ${expectedHead} — not on ${target.branch} · ${ship.detail}` };
}
