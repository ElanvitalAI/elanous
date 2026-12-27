// SUBAGENT-CAPSULE-SNAPSHOT-TOOLS: composes the snapshot pool with this host's repository.
// Observation: the pool's capsule-workspace rows. Decision: one tree per pinned commit.
// Recovery: a failed acquire rejects the spawn before a body starts; an unpublished tree is rebuilt by the next caller.
import { ensureCapsuleCommit, withCapsuleBase, type CapsuleGit } from './fleet-child-harness-worktree.js';
import { realChildHarnessHost } from './fleet-child-harness.js';
import { createSnapshotPool } from './capsule-snapshot-pool.js';
import { warmMirrorSnapshotSource } from './capsule-snapshot-posix.js';
import type { CapsuleWorkspace, SnapshotLease } from './capsule-isolation.js';

/** The live port: one read-only tree per base commit on this host, built from the host's own object store. */
export async function acquireLiveSnapshot(repo: string, base: string, owner: string, stateRoot: string,
  git: CapsuleGit = realChildHarnessHost.git, workspace?: CapsuleWorkspace): Promise<SnapshotLease> {
  ensureCapsuleCommit(repo, base, git);
  const sha = /^[a-f0-9]{40}$/.test(base) ? base : git(repo, ['rev-parse', '--verify', `${base}^{commit}`]).trim();
  const source = warmMirrorSnapshotSource(repo, (pinned, ready) => withCapsuleBase(repo, pinned, null, git, ready));
  const lease = await createSnapshotPool(source, owner, stateRoot).acquireSnapshot(sha, workspace);
  return { root: lease.dir, snapshotHit: lease.snapshotHit, release: lease.release };
}
