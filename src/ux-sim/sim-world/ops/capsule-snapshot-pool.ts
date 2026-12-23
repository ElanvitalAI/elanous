// CAPSULE-SNAPSHOT-POOL — Host-local capsule snapshot pool shares read-only trees and deps by SHA and lockfile hash
// Done-when 1: Capsules on one host share ONE read-only snapshot per repo sha (plus one deps dir per lockfile hash);
//              a second request for the same sha reuses it and concurrent requests build it once.
// Done-when 2: Snapshot reference counts come from capsule-workspace ledger rows (no side counters);
//              a snapshot with refcount 0 that is not the current main head or release cut sha is evictable,
//              and pre-warm keeps head + cut + top-N queued heads within the disk budget.
// Done-when 3: A half-built snapshot is never served: READY marker is written atomically last;
//              a crash mid-build leaves a dir the next build replaces.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { invalidateOpsValues } from '../../../kit/ops-values/reader.js';
import { OpsValueStore } from '../../../kit/ops-values/store.js';
import { acquireLiveSnapshot } from '../../../worker/capsule-snapshot-live.js';
import { capsuleWorkspaceRows, createSnapshotPool, snapshotInventory } from '../../../worker/capsule-snapshot-pool.js';
import type { CapsuleSnapshotSource } from '../../../worker/capsule-snapshot-posix.js';
import type { SimWorldScenario } from '../types.js';

const SHA_A = 'a'.repeat(40);
const SHA_B = 'b'.repeat(40);
const SHA_C = 'c'.repeat(40);
const SHA_HEAD = '1'.repeat(40);
const SHA_CUT = '2'.repeat(40);
const SHA_Q1 = '3'.repeat(40);
const SHA_Q2 = '4'.repeat(40);

function assertTrue(cond: unknown, msg: string): asserts cond {
  if (!cond) throw Error(msg);
}

function lineCount(file: string): number {
  return existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).length : 0;
}

function setOpsValue(stateRoot: string, key: string, value: number): void {
  const store = OpsValueStore.open(stateRoot)!;
  try {
    store.set(`capsule-snapshot-pool.yaml#${key}`, value, 'OP', 'CAPSULE-SNAPSHOT-POOL sim', null, new Date().toISOString());
  } finally {
    store.close();
    invalidateOpsValues();
  }
}

function fakeSource(
  logRoot: string,
  opts: { lockForSha?: (sha: string) => string; preempt?: boolean; delayMs?: number } = {},
): CapsuleSnapshotSource {
  return {
    async exportPinned(sha, tree) {
      appendFileSync(join(logRoot, 'builds.log'), `${sha}\n`);
      if (opts.preempt) {
        writeFileSync(join(tree, 'crashed-leftover'), 'half-built');
        process.kill(process.pid, 'SIGKILL');
      }
      await Bun.sleep(opts.delayMs ?? 5);
      const lockContent = opts.lockForSha ? opts.lockForSha(sha) : 'lock-shared-v1';
      writeFileSync(join(tree, 'bun.lock'), lockContent);
      writeFileSync(join(tree, 'source.txt'), sha);
    },
    installDependencies(tree) {
      const lockContent = readFileSync(join(tree, 'bun.lock'), 'utf8');
      appendFileSync(join(logRoot, 'installs.log'), `${lockContent}\n`);
      mkdirSync(join(tree, 'node_modules', 'fixture-pkg'), { recursive: true });
      writeFileSync(join(tree, 'node_modules', 'fixture-pkg', 'index.js'), `// ${lockContent}`);
    },
  };
}

if (import.meta.main) {
  const targetState = process.argv[2]!;
  const targetSha = process.argv[3]!;
  await createSnapshotPool(fakeSource(targetState, { preempt: true }), 'crashed-writer', targetState).acquireSnapshot(targetSha);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'CAPSULE-SNAPSHOT-POOL',
    title: 'Host-local capsule snapshot pool shares read-only trees and deps by SHA and lockfile hash',
    async run(ctx) {
      const base = join(ctx.universeRoot, 'snapshot-pool');
      mkdirSync(base, { recursive: true });

      // 1. Concurrent 8 requests + repeat reuse + shared deps per lockfile hash (Done-when 1)
      ctx.recorder.step('concurrent-and-reuse');
      const state1 = join(base, 'state-concurrent');
      mkdirSync(state1, { recursive: true });
      const pool1 = () => createSnapshotPool(
        fakeSource(state1, { lockForSha: sha => (sha === SHA_C ? 'lock-v2' : 'lock-v1') }),
        'sim-capsule',
        state1,
      );

      const concurrent = await Promise.all(Array.from({ length: 8 }, () => pool1().acquireSnapshot(SHA_A)));
      assertTrue(lineCount(join(state1, 'builds.log')) === 1, 'concurrent 8 requests must build SHA_A exactly once');
      assertTrue(lineCount(join(state1, 'installs.log')) === 1, 'concurrent 8 requests must install deps once');
      assertTrue(new Set(concurrent.map(r => r.dir)).size === 1, 'all 8 leases must point to one shared tree dir');
      assertTrue((statSync(join(concurrent[0]!.dir, 'source.txt')).mode & 0o222) === 0, 'snapshot file must be read-only');
      const nmLink = readlinkSync(join(concurrent[0]!.dir, 'node_modules'));
      assertTrue(nmLink.startsWith('../../../deps/') && nmLink.endsWith('/node_modules'), 'node_modules must relatively link deps/<hash>/node_modules');
      assertTrue((statSync(join(concurrent[0]!.dir, 'node_modules', 'fixture-pkg', 'index.js')).mode & 0o222) === 0, 'deps must be read-only');

      // Snapshot entries contain only READY + tree (no side counter files)
      const snapEntries = readdirSync(join(state1, 'capsule-ws', 'snap', SHA_A)).sort();
      assertTrue(JSON.stringify(snapEntries) === JSON.stringify(['READY', 'tree']), `unexpected side files in snap dir: ${snapEntries.join(',')}`);

      // Repeat acquire reuses existing snapshot
      const repeat = await pool1().acquireSnapshot(SHA_A);
      assertTrue(lineCount(join(state1, 'builds.log')) === 1, 'second request for SHA_A must reuse snapshot');
      assertTrue(repeat.dir === concurrent[0]!.dir, 'second request must return identical snapshot dir');

      // Reference count derived solely from capsule-workspace ledger rows
      const invAfter9 = snapshotInventory(state1, SHA_HEAD, SHA_CUT);
      assertTrue(invAfter9.rows.length === 9 && invAfter9.rows.every(r => r.kind === 'capsule-workspace' && r.state === 'active'), 'expected 9 active capsule-workspace ledger rows');
      assertTrue(invAfter9.snapshots.length === 1 && invAfter9.snapshots[0]!.refs === 9 && invAfter9.snapshots[0]!.ready, 'refs must equal 9 active rows');

      // Different SHA with same lockfile reuses deps/<hash>
      const leaseB = await pool1().acquireSnapshot(SHA_B);
      assertTrue(lineCount(join(state1, 'builds.log')) === 2, 'SHA_B must export its own tree');
      assertTrue(lineCount(join(state1, 'installs.log')) === 1, 'SHA_B with identical lockfile must reuse deps dir');
      assertTrue(readdirSync(join(state1, 'capsule-ws', 'deps')).length === 1, 'expected exactly 1 deps dir for identical lockfile');

      // Different SHA with different lockfile builds a second deps/<hash>
      const leaseC = await pool1().acquireSnapshot(SHA_C);
      assertTrue(lineCount(join(state1, 'builds.log')) === 3, 'SHA_C must export its own tree');
      assertTrue(lineCount(join(state1, 'installs.log')) === 2, 'SHA_C with distinct lockfile must build second deps dir');
      assertTrue(readdirSync(join(state1, 'capsule-ws', 'deps')).length === 2, 'expected 2 deps dirs for 2 distinct lockfiles');

      // Releasing is idempotent and drives refcount from ledger rows to 0
      await Promise.all([...concurrent, repeat, leaseB, leaseC].map(r => r.release()));
      await concurrent[0]!.release();
      const invReleased = snapshotInventory(state1, SHA_HEAD, SHA_CUT);
      assertTrue(invReleased.snapshots.every(s => s.refs === 0 && s.evictable === true), 'released non-head/non-cut snapshots must be evictable');

      // 2. Evictability (refcount 0, head, cut) + pre-warm head + cut + top-N queued (Done-when 2)
      ctx.recorder.step('ledger-refs-eviction-and-prewarm');
      const state2 = join(base, 'state-prewarm');
      mkdirSync(state2, { recursive: true });
      const pool2 = () => createSnapshotPool(fakeSource(state2), 'sim-prewarm', state2);
      const heldRefs = await Promise.all([pool2().acquireSnapshot(SHA_A), pool2().acquireSnapshot(SHA_A)]);
      setOpsValue(state2, 'warm_count', 1);
      await pool2().reconcile(SHA_HEAD, SHA_CUT, [SHA_Q1, SHA_Q2]);

      const invPrewarm = snapshotInventory(state2, SHA_HEAD, SHA_CUT);
      const bySha = new Map(invPrewarm.snapshots.map(s => [s.sha, s]));
      assertTrue(bySha.get(SHA_A)?.refs === 2 && bySha.get(SHA_A)?.evictable === false, 'held SHA_A must remain pinned with 2 ledger refs');
      assertTrue(bySha.get(SHA_HEAD)?.ready === true && bySha.get(SHA_HEAD)?.refs === 0 && bySha.get(SHA_HEAD)?.evictable === false, 'main head with 0 refs must not be evictable');
      assertTrue(bySha.get(SHA_CUT)?.ready === true && bySha.get(SHA_CUT)?.refs === 0 && bySha.get(SHA_CUT)?.evictable === false, 'release cut with 0 refs must not be evictable');
      assertTrue(bySha.get(SHA_Q1)?.ready === true && bySha.get(SHA_Q1)?.refs === 0 && bySha.get(SHA_Q1)?.evictable === true, 'top-1 queued head must be pre-warmed and evictable when 0 refs');
      assertTrue(!bySha.has(SHA_Q2), 'queued head beyond top-N (warm_count=1) must not be pre-warmed');
      assertTrue(lineCount(join(state2, 'installs.log')) === 1, 'pre-warmed heads sharing lockfile must share one deps dir');

      // Release held SHA_A -> now evictable and evicted on next reconcile
      await Promise.all(heldRefs.map(r => r.release()));
      assertTrue(snapshotInventory(state2, SHA_HEAD, SHA_CUT).snapshots.find(s => s.sha === SHA_A)?.evictable === true, 'released SHA_A must become evictable');
      await pool2().reconcile(SHA_HEAD, SHA_CUT, [SHA_Q1]);
      assertTrue(!existsSync(join(state2, 'capsule-ws', 'snap', SHA_A)), 'evictable zero-ref snapshot directory must be removed');
      assertTrue(lineCount(join(state2, 'builds.log')) === 4, 'reconcile must not rebuild surviving warm snapshots');

      // Disk budget enforcement during pre-warm
      ctx.recorder.step('prewarm-disk-budget');
      const stateBudget = join(base, 'state-budget');
      mkdirSync(stateBudget, { recursive: true });
      setOpsValue(stateBudget, 'disk_budget_bytes', 0);
      setOpsValue(stateBudget, 'warm_count', 1);
      const budgetRows = await createSnapshotPool(fakeSource(stateBudget), 'sim-budget', stateBudget).reconcile(SHA_HEAD, SHA_CUT, [SHA_Q1]);
      assertTrue(budgetRows.length === 3 && budgetRows.every(r => r.state === 'skipped' && r.reason === 'disk-budget'), 'over-budget pre-warm must record skipped/disk-budget rows');
      assertTrue(!existsSync(join(stateBudget, 'builds.log')), 'disk budget gate must prevent building when budget is 0');

      // 3. Crash mid-build leaves no READY and next build replaces leftover directory (Done-when 3)
      ctx.recorder.step('crash-recovery-and-atomic-ready');
      const stateCrash = join(base, 'state-crash');
      mkdirSync(stateCrash, { recursive: true });
      const child = Bun.spawn([process.execPath, import.meta.path, stateCrash, SHA_A], { stdout: 'pipe', stderr: 'pipe' });
      const exitCode = await child.exited;
      assertTrue(exitCode !== 0, 'preempted writer child must terminate non-zero');
      assertTrue(existsSync(join(stateCrash, 'capsule-ws', 'snap', SHA_A, 'tree', 'crashed-leftover')), 'crash fixture must leave partial build dir on disk');
      assertTrue(!existsSync(join(stateCrash, 'capsule-ws', 'snap', SHA_A, 'READY')), 'crashed build must not publish READY marker');
      assertTrue(capsuleWorkspaceRows(stateCrash).length === 0, 'crashed build must not record an active lease row');
      assertTrue(snapshotInventory(stateCrash).snapshots.find(s => s.sha === SHA_A)?.ready === false, 'inventory must report crashed snapshot as not ready');

      // Inject an unready partial deps dir too and verify clean replacement
      const lockHash = createHash('sha256').update('lock-shared-v1').digest('hex');
      const partialDepsDir = join(stateCrash, 'capsule-ws', 'deps', lockHash);
      mkdirSync(join(partialDepsDir, 'node_modules'), { recursive: true });
      writeFileSync(join(partialDepsDir, 'crashed-dep'), 'half-built-deps');
      const poolCrash = createSnapshotPool(fakeSource(stateCrash), 'sim-recovery', stateCrash);
      const recovered = await poolCrash.acquireSnapshot(SHA_A);
      assertTrue(!existsSync(join(recovered.dir, 'crashed-leftover')), 'next build must replace leftover directory from crashed build');
      assertTrue(!existsSync(join(partialDepsDir, 'crashed-dep')), 'next build must replace leftover deps dir lacking READY');
      assertTrue(existsSync(join(partialDepsDir, 'READY')), 'recovered deps dir must publish READY');
      assertTrue(existsSync(join(stateCrash, 'capsule-ws', 'snap', SHA_A, 'READY')), 'recovered build must publish READY atomically last');
      assertTrue(readFileSync(join(recovered.dir, 'source.txt'), 'utf8') === SHA_A, 'recovered snapshot must serve valid pinned content');
      await recovered.release();

      // 4. Real git repository + live port (`acquireLiveSnapshot`) in universeRoot
      ctx.recorder.step('live-git-port');
      const repoDir = join(base, 'live-repo');
      const stateLive = join(base, 'state-live');
      mkdirSync(join(repoDir, 'pkg'), { recursive: true });
      mkdirSync(stateLive, { recursive: true });
      writeFileSync(join(repoDir, 'pkg', 'package.json'), '{"name":"local-sim-pkg","version":"1.0.0"}\n');
      writeFileSync(join(repoDir, 'package.json'), '{"name":"live-sim","version":"1.0.0","dependencies":{"local-sim-pkg":"file:./pkg"}}\n');
      writeFileSync(join(repoDir, '.gitignore'), 'node_modules/\n');
      writeFileSync(join(repoDir, 'source.txt'), 'committed-tree');
      execFileSync(process.execPath, ['install'], { cwd: repoDir, env: process.env, stdio: 'pipe' });
      const git = (cwd: string, args: readonly string[]) =>
        execFileSync('git', [...args], { cwd, env: process.env, encoding: 'utf8' });
      git(repoDir, ['init', '-q']);
      git(repoDir, ['add', '.']);
      git(repoDir, ['-c', 'user.name=Sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'base']);
      const headSha = git(repoDir, ['rev-parse', 'HEAD']).trim();
      writeFileSync(join(repoDir, 'source.txt'), 'dirty-uncommitted-checkout');

      const liveLease = await acquireLiveSnapshot(repoDir, 'HEAD', 'sim-live-capsule', stateLive, git);
      assertTrue(readFileSync(join(liveLease.root, 'source.txt'), 'utf8') === 'committed-tree', 'live port must export pinned commit, not dirty checkout');
      assertTrue((statSync(join(liveLease.root, 'source.txt')).mode & 0o222) === 0, 'live snapshot tree must be read-only');
      assertTrue(existsSync(join(liveLease.root, 'node_modules', 'local-sim-pkg', 'package.json')), 'live port must link frozen dependencies');
      assertTrue(snapshotInventory(stateLive).snapshots.find(s => s.sha === headSha)?.refs === 1, 'live lease must register 1 active ledger row');
      await liveLease.release();
      assertTrue(snapshotInventory(stateLive).snapshots.find(s => s.sha === headSha)?.refs === 0, 'releasing live lease must drop refcount to 0');

      ctx.recorder.event('simkit.metric', {
        tasks: 4,
        completed: 4,
        hints: 0,
        calls: lineCount(join(state1, 'builds.log')) + lineCount(join(state2, 'builds.log')),
      });
      return { ok: true };
    },
  },
];
