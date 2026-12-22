# Capsule snapshot pool

S: Full checkouts multiply disk use with capsule count.
C: Capsule isolation consumers are changing independently of the shared base builder.
Q: How can the host build one immutable base without changing capsule launch behavior?
A: `createSnapshotPool(source, owner, stateRoot).acquireSnapshot(sha)` returns `{dir, release}`.

Bind `warmMirrorSnapshotSource(repo, (sha, ready) => withCapsuleBase(repo, sha, null, git, ready))`
to #49851's pinned-base/common-fetch-lock API. Until that predecessor lands, the explicit typed
port is required; the SimKit fake replaces only export/install, not acquire, locking or storage.
No capsule launch consumer is switched here. Windows requires its own adapter.

Observation: `eln fleet ws ls --json` reports readiness, ledger rows and derived references;
evictability is unknown (`null`) without current head/cut facts. Pool transitions also emit diagnostics.
Judgment: `reconcile(head, cut, queuedHeadsInPriorityOrder)` preserves active references and head/cut,
and warms head/cut plus the registered top-N within a reserved build budget. Values use `eln ops-value`.
Recovery: the kernel releases locks on process death. Missing READY means rebuild on the next acquire.
A live row remains a reference until explicitly released; TTL alone cannot prove a mount is unused.
Oversized prewarms are discarded with a skipped/disk-budget row, including orphan dependencies.
The reservation is an admission estimate; it is not a filesystem quota during the build.
