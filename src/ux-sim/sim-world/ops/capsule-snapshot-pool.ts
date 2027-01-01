// CAPSULE-SNAPSHOT-POOL — Host-local capsule snapshot pool shares read-only trees and deps by SHA and lockfile hash
// Done-when 1: Capsules on one host share ONE read-only snapshot per repo sha (plus one deps dir per lockfile hash);
//              a second request for the same sha reuses it and concurrent requests build it once.
// Done-when 2: Snapshot reference counts come from capsule-workspace ledger rows (no side counters);
//              a snapshot with refcount 0 that is not the current main head or release cut sha is evictable,
//              and pre-warm keeps head + cut within the disk budget.
// Done-when 3: A half-built snapshot is never served: READY marker is written atomically last;
//              a crash mid-build leaves a dir the next build replaces.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  lstatSync,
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
import { tryAdvisoryFileLock } from '../../../storage/advisory-file-lock.js';
import { capsuleWorkspaceRows, createSnapshotPool, SNAPSHOT_LOCK, snapshotInventory } from '../../../worker/capsule-snapshot-pool.js';
import { snapshotFs, type CapsuleSnapshotSource } from '../../../worker/capsule-snapshot-posix.js';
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
  if (process.argv[4] === 'live-preempt') {
    await acquireLiveSnapshot(process.argv[5]!, targetSha, 'live-preempt', targetState);
  } else if (process.argv[4] === 'build') {
    await createSnapshotPool(fakeSource(targetState), 'traced-writer', targetState).acquireSnapshot(targetSha);
  } else {
    await createSnapshotPool(fakeSource(targetState, { preempt: true }), 'crashed-writer', targetState).acquireSnapshot(targetSha);
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'CAPSULE-SNAPSHOT-POOL',
    title: 'Host-local capsule snapshot pool shares read-only trees and deps by SHA and lockfile hash',
    async run(ctx) {
      const base = join(ctx.universeRoot, 'snapshot-pool');
      mkdirSync(base, { recursive: true });

      // E4: after main moves, each remaining lease must keep the old tree pinned.
      const statePartial = join(base, 'state-moving-partial');
      mkdirSync(statePartial, { recursive: true });
      const partialPool = createSnapshotPool(fakeSource(statePartial), 'sim-partial-head', statePartial);
      const partialLeases = await Promise.all(Array.from({ length: 3 }, () => partialPool.acquireSnapshot(SHA_A)));
      await partialPool.reconcile(SHA_A, SHA_CUT, []);
      await partialPool.reconcile(SHA_HEAD, SHA_CUT, []);
      for (let i = 0; i < partialLeases.length; i++) {
        await partialLeases[i]!.release();
        const old = snapshotInventory(statePartial, SHA_HEAD, SHA_CUT).snapshots.find(s => s.sha === SHA_A);
        const expected = 2 - i;
        assertTrue(old?.refs === expected && old.evictable === (expected === 0),
          `E4: old head expected ${expected} references and evictable=${expected === 0}, observed references=${old?.refs ?? 'missing'} and evictable=${old?.evictable ?? 'missing'}`);
        if (expected > 0) await partialPool.reconcile(SHA_HEAD, SHA_CUT, []);
      }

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
      // E1: compare physical snapshot bytes against eight independent cold builds.
      const poolRoot = join(state1, 'capsule-ws');
      const freshLeases = [];
      let freshBytes = 0;
      let freshSnapshotBytes = 0;
      for (let i = 0; i < 8; i++) {
        const freshState = join(base, `fresh-${i}`);
        mkdirSync(freshState, { recursive: true });
        freshLeases.push(await createSnapshotPool(fakeSource(freshState, { lockForSha: () => 'lock-v1' }), `fresh-${i}`, freshState).acquireSnapshot(SHA_A));
        freshBytes += snapshotFs.bytes(join(freshState, 'capsule-ws'));
        freshSnapshotBytes += snapshotFs.bytes(join(freshState, 'capsule-ws', 'snap', SHA_A));
      }
      const snapRoot = join(poolRoot, 'snap');
      const sharedSnapshotBytes = readdirSync(snapRoot).reduce((sum, name) => sum + snapshotFs.bytes(join(snapRoot, name)), 0);
      // Also measure the named alternative: eight real independent Git checkouts,
      // with the same external dependency-install fixture used by the pool.
      const baselineRepo = join(base, 'baseline-repo');
      mkdirSync(baselineRepo, { recursive: true });
      const baselineSource = fakeSource(base, { lockForSha: () => 'lock-v1' });
      await baselineSource.exportPinned(SHA_A, baselineRepo);
      const gitBaseline = (cwd: string, args: string[]) => execFileSync('git', args, { cwd, stdio: 'pipe' });
      gitBaseline(baselineRepo, ['init', '-q']);
      gitBaseline(baselineRepo, ['add', '.']);
      gitBaseline(baselineRepo, ['-c', 'user.name=Sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'baseline']);
      let checkoutBytes = 0;
      for (let i = 0; i < 8; i++) {
        const checkout = join(base, `checkout-${i}`);
        gitBaseline(base, ['clone', '--quiet', '--no-local', baselineRepo, checkout]);
        await baselineSource.installDependencies(checkout);
        checkoutBytes += snapshotFs.bytes(checkout);
      }
      assertTrue(sharedSnapshotBytes < freshSnapshotBytes && snapshotFs.bytes(poolRoot) < freshBytes && snapshotFs.bytes(poolRoot) < checkoutBytes, `E1: expected shared snapshot bytes < ${freshSnapshotBytes} and pool bytes < ${freshBytes} and ${checkoutBytes}, observed snapshot bytes=${sharedSnapshotBytes} and pool bytes=${snapshotFs.bytes(poolRoot)}`);
      await Promise.all(freshLeases.map(lease => lease.release()));
      assertTrue(lineCount(join(state1, 'builds.log')) === 1, `C1: expected 1 build for eight requests, observed ${lineCount(join(state1, 'builds.log'))}`);
      const invAfter8 = snapshotInventory(state1, SHA_HEAD, SHA_CUT);
      assertTrue(invAfter8.rows.filter(r => r.snapshot_sha === SHA_A && r.state === 'active').length === 8 && invAfter8.snapshots.find(s => s.sha === SHA_A)?.refs === 8, `E2: expected 8 active rows and 8 references, observed ${invAfter8.rows.filter(r => r.snapshot_sha === SHA_A && r.state === 'active').length} rows and ${invAfter8.snapshots.find(s => s.sha === SHA_A)?.refs ?? 'missing'} references`);
      assertTrue(lineCount(join(state1, 'installs.log')) === 1, 'concurrent 8 requests must install deps once');
      assertTrue(new Set(concurrent.map(r => r.dir)).size === 1, 'all 8 leases must point to one shared tree dir');
      assertTrue((statSync(join(concurrent[0]!.dir, 'source.txt')).mode & 0o222) === 0, 'snapshot file must be read-only');
      const nmLink = readlinkSync(join(concurrent[0]!.dir, 'node_modules'));
      assertTrue(nmLink.startsWith('../../../deps/') && nmLink.endsWith('/node_modules'), 'node_modules must relatively link deps/<hash>/node_modules');
      assertTrue((statSync(join(concurrent[0]!.dir, 'node_modules', 'fixture-pkg', 'index.js')).mode & 0o222) === 0, 'deps must be read-only');

      // Snapshot entries contain only READY + tree (no side counter files)
      const snapEntries = readdirSync(join(state1, 'capsule-ws', 'snap', SHA_A)).sort();
      assertTrue(JSON.stringify(snapEntries) === JSON.stringify(['READY', 'tree']), `unexpected side files in snap dir: ${snapEntries.join(',')}`);

      // C2: inspect every pool entry, not just the snapshot directory. Fixture payload
      // names are known inputs; row filenames must correspond to the product ledger.
      const paths = (dir: string, prefix = ''): string[] => readdirSync(dir).flatMap(name => {
        const rel = prefix ? `${prefix}/${name}` : name;
        const full = join(dir, name);
        return [rel, ...(lstatSync(full).isDirectory() ? paths(full, rel) : [])];
      });
      const hash1 = createHash('sha256').update('workspace-links-v2\0').update('lock-v1').digest('hex');
      const allowed = new Set([
        SNAPSHOT_LOCK, 'rows', 'snap', `snap/${SHA_A}`, `snap/${SHA_A}/READY`, `snap/${SHA_A}/tree`,
        `snap/${SHA_A}/tree/bun.lock`, `snap/${SHA_A}/tree/source.txt`, `snap/${SHA_A}/tree/node_modules`,
        'deps', `deps/${hash1}`, `deps/${hash1}/READY`, `deps/${hash1}/node_modules`,
        `deps/${hash1}/node_modules/fixture-pkg`, `deps/${hash1}/node_modules/fixture-pkg/index.js`,
        ...invAfter8.rows.map(row => `rows/${row.id}.json`),
      ]);
      const unexpected = paths(poolRoot).filter(path => !allowed.has(path));
      assertTrue(unexpected.length === 0, `C2: expected 0 unexpected pool entries, observed ${unexpected.length}: ${unexpected.join(',')}`);

      // Repeat acquire reuses existing snapshot
      const repeat = await pool1().acquireSnapshot(SHA_A);
      assertTrue(lineCount(join(state1, 'builds.log')) === 1, 'second request for SHA_A must reuse snapshot');
      assertTrue(repeat.dir === concurrent[0]!.dir, 'second request must return identical snapshot dir');

      // Reference count derived solely from capsule-workspace ledger rows
      const invAfter9 = snapshotInventory(state1, SHA_HEAD, SHA_CUT);
      assertTrue(invAfter9.rows.length === 9 && invAfter9.rows.every(r => r.kind === 'capsule-workspace' && r.state === 'active'), 'expected 9 active capsule-workspace ledger rows');
      assertTrue(invAfter9.snapshots.length === 1 && invAfter9.snapshots[0]!.refs === 9 && invAfter9.snapshots[0]!.ready, 'refs must equal 9 active rows');

      // Different SHA with same lockfile reuses deps/<hash>. The cleanup of old work folders is at work meanwhile and holds its lock: a snapshot does not wait for it.
      const cleaning = tryAdvisoryFileLock(join(state1, 'capsule-ws', 'pool.lock')); assertTrue(!!cleaning, 'the lock of the cleanup must be free here');
      setOpsValue(state1, 'lock_wait_ms', 1000);
      const leaseB = await pool1().acquireSnapshot(SHA_B); cleaning!();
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

      // 2. Evictability (refcount 0, head, cut) + pre-warm head + cut (Done-when 2)
      ctx.recorder.step('ledger-refs-eviction-and-prewarm');
      const state2 = join(base, 'state-prewarm');
      mkdirSync(state2, { recursive: true });
      const pool2 = () => createSnapshotPool(fakeSource(state2), 'sim-prewarm', state2);
      const heldRefs = await Promise.all([pool2().acquireSnapshot(SHA_A), pool2().acquireSnapshot(SHA_A)]);
      await pool2().reconcile(SHA_HEAD, SHA_CUT, [SHA_Q1, SHA_Q2]);

      const invPrewarm = snapshotInventory(state2, SHA_HEAD, SHA_CUT);
      const bySha = new Map(invPrewarm.snapshots.map(s => [s.sha, s]));
      assertTrue(bySha.get(SHA_A)?.refs === 2 && bySha.get(SHA_A)?.evictable === false, 'held SHA_A must remain pinned with 2 ledger refs');
      assertTrue(bySha.get(SHA_HEAD)?.ready === true && bySha.get(SHA_HEAD)?.refs === 0 && bySha.get(SHA_HEAD)?.evictable === false, 'main head with 0 refs must not be evictable');
      assertTrue(bySha.get(SHA_CUT)?.ready === true && bySha.get(SHA_CUT)?.refs === 0 && bySha.get(SHA_CUT)?.evictable === false, 'release cut with 0 refs must not be evictable');
      assertTrue(!bySha.has(SHA_Q1) && !bySha.has(SHA_Q2), 'queued heads must not be pre-warmed');
      assertTrue(lineCount(join(state2, 'installs.log')) === 1, 'pre-warmed heads sharing lockfile must share one deps dir');

      // Release held SHA_A -> now evictable and evicted on next reconcile
      await Promise.all(heldRefs.map(r => r.release()));
      assertTrue(snapshotInventory(state2, SHA_HEAD, SHA_CUT).snapshots.find(s => s.sha === SHA_A)?.evictable === true, 'released SHA_A must become evictable');
      await pool2().reconcile(SHA_HEAD, SHA_CUT, [SHA_Q1]);
      assertTrue(!existsSync(join(state2, 'capsule-ws', 'snap', SHA_A)), 'evictable zero-ref snapshot directory must be removed');
      assertTrue(lineCount(join(state2, 'builds.log')) === 3, 'reconcile must not rebuild surviving warm snapshots');

      // E4: main moves from SHA_A to SHA_HEAD while three leases still hold the old head.
      const stateMove = join(base, 'state-moving-head');
      mkdirSync(stateMove, { recursive: true });
      const movingPool = createSnapshotPool(fakeSource(stateMove), 'sim-moving-head', stateMove);
      const oldHeadLeases = await Promise.all(Array.from({ length: 3 }, () => movingPool.acquireSnapshot(SHA_A)));
      await movingPool.reconcile(SHA_A, SHA_CUT, []);
      assertTrue(snapshotInventory(stateMove, SHA_A, SHA_CUT).snapshots.find(s => s.sha === SHA_A)?.refs === 3, 'E4: old main must have three active leases before moving');
      await movingPool.reconcile(SHA_HEAD, SHA_CUT, []);
      const moved = snapshotInventory(stateMove, SHA_HEAD, SHA_CUT).snapshots;
      assertTrue(moved.find(s => s.sha === SHA_A)?.refs === 3 && moved.find(s => s.sha === SHA_A)?.evictable === false && moved.find(s => s.sha === SHA_HEAD)?.ready === true, 'E4: moving main must retain three-reference old head and prewarm new head');
      await Promise.all(oldHeadLeases.map(lease => lease.release()));
      assertTrue(snapshotInventory(stateMove, SHA_HEAD, SHA_CUT).snapshots.find(s => s.sha === SHA_A)?.evictable === true, 'E4: old head must become evictable after all three releases');
      await movingPool.reconcile(SHA_HEAD, SHA_CUT, []);
      assertTrue(!snapshotInventory(stateMove).snapshots.some(s => s.sha === SHA_A), 'E4: old head must be evicted after its last release');

      // Disk budget enforcement during pre-warm
      ctx.recorder.step('prewarm-disk-budget');
      const stateBudget = join(base, 'state-budget');
      mkdirSync(stateBudget, { recursive: true });
      setOpsValue(stateBudget, 'disk_budget_bytes', 0);
      const budgetRows = await createSnapshotPool(fakeSource(stateBudget), 'sim-budget', stateBudget).reconcile(SHA_HEAD, SHA_CUT, [SHA_Q1]);
      assertTrue(budgetRows.length === 2 && budgetRows.every(r => r.state === 'skipped' && r.reason === 'disk-budget'), 'over-budget pre-warm must record skipped/disk-budget rows');
      assertTrue(!existsSync(join(stateBudget, 'builds.log')), `E5: expected 0 builds at zero budget, observed ${lineCount(join(stateBudget, 'builds.log'))}`);

      // C1/E1/U1: drive the shipped pool's reconcile, not a shadow budget implementation.
      ctx.recorder.step('prewarm-finished-build-over-budget');
      const stateOversize = join(base, 'state-oversize');
      mkdirSync(stateOversize, { recursive: true });
      const poolDir = join(stateOversize, 'capsule-ws');
      const baseSource = fakeSource(stateOversize);
      let bytesDuringBuild = 0;
      const oversizePool = createSnapshotPool({
        ...baseSource,
        async exportPinned(sha, tree) {
          await baseSource.exportPinned(sha, tree);
          if (sha === SHA_CUT) {
            writeFileSync(join(tree, 'large.bin'), Buffer.alloc(1024 * 1024, 1));
            bytesDuringBuild = snapshotFs.bytes(poolDir);
          }
        },
      }, 'sim-oversize', stateOversize);
      const held = await oversizePool.acquireSnapshot(SHA_A);
      const ready = await oversizePool.acquireSnapshot(SHA_HEAD);
      await ready.release();
      setOpsValue(stateOversize, 'build_reserve_bytes', 0);
      const usedBefore = snapshotFs.bytes(poolDir);
      const budget = usedBefore + 65536;
      setOpsValue(stateOversize, 'disk_budget_bytes', budget);
      assertTrue(usedBefore <= budget, `C1: expected used ${usedBefore} plus reserve 0 within budget ${budget}, observed ${usedBefore}`);
      const oversizedRows = await oversizePool.reconcile(SHA_HEAD, SHA_CUT, []);
      assertTrue(bytesDuringBuild > budget, `C1: expected finished export above budget ${budget}, observed ${bytesDuringBuild}`);
      const heldPath = join(poolDir, 'snap', SHA_A);
      const heldReady = existsSync(join(heldPath, 'READY'));
      const heldRefsAfter = snapshotInventory(stateOversize).snapshots.find(s => s.sha === SHA_A)?.refs ?? 0;
      assertTrue(heldReady && heldRefsAfter === 1 && existsSync(join(held.dir, 'source.txt')), `E1: expected held snapshot READY with 1 reference and readable tree, observed READY=${heldReady}, references=${heldRefsAfter}, tree=${existsSync(join(held.dir, 'source.txt'))}`);
      const readyPresent = existsSync(join(poolDir, 'snap', SHA_HEAD, 'READY'));
      assertTrue(readyPresent, `E1: expected previously ready head to remain READY, observed READY=${readyPresent}`);
      const oversizePresent = existsSync(join(poolDir, 'snap', SHA_CUT));
      assertTrue(!oversizePresent, `C1: expected oversized snapshot folder absent, observed present=${oversizePresent}`);
      const oversizedRow = oversizedRows.find(r => r.snapshot_sha === SHA_CUT);
      assertTrue(oversizedRow?.state === 'skipped' && oversizedRow.reason === 'disk-budget', `C1: expected oversized prewarm skipped/disk-budget, observed ${oversizedRow?.state ?? 'missing'}/${oversizedRow?.reason ?? 'none'}`);
      const persisted = capsuleWorkspaceRows(stateOversize).find(r => r.id === oversizedRow.id);
      assertTrue(persisted?.state === 'skipped' && persisted.reason === 'disk-budget', `U1: expected shipped reconcile ledger skipped/disk-budget, observed ${persisted?.state ?? 'missing'}/${persisted?.reason ?? 'none'}`);
      const headRow = oversizedRows.find(r => r.snapshot_sha === SHA_HEAD);
      assertTrue(headRow?.state === 'released' && headRow.reason === undefined, `E1: expected existing ready head released without skip, observed ${headRow?.state ?? 'missing'}/${headRow?.reason ?? 'none'}`);
      await held.release();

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
      const lockHash = createHash('sha256').update('workspace-links-v2\0').update('lock-shared-v1').digest('hex');
      const partialDepsDir = join(stateCrash, 'capsule-ws', 'deps', lockHash);
      mkdirSync(join(partialDepsDir, 'node_modules'), { recursive: true });
      writeFileSync(join(partialDepsDir, 'crashed-dep'), 'half-built-deps');
      const poolCrash = createSnapshotPool(fakeSource(stateCrash), 'sim-recovery', stateCrash);
      const recovered = await poolCrash.acquireSnapshot(SHA_A);
      assertTrue(!existsSync(join(recovered.dir, 'crashed-leftover')), `E3: expected crash leftover=false after rebuild, observed ${existsSync(join(recovered.dir, 'crashed-leftover'))}`);
      assertTrue(!existsSync(join(partialDepsDir, 'crashed-dep')), 'next build must replace leftover deps dir lacking READY');
      assertTrue(existsSync(join(partialDepsDir, 'READY')), 'recovered deps dir must publish READY');
      assertTrue(existsSync(join(stateCrash, 'capsule-ws', 'snap', SHA_A, 'READY')), 'recovered build must publish READY atomically last');
      assertTrue(readFileSync(join(recovered.dir, 'source.txt'), 'utf8') === SHA_A, 'recovered snapshot must serve valid pinned content');
      await recovered.release();

      // C3: interrupt actual kernel operations, not an emulated snapshot filesystem.
      // Warm dependencies first, so the first rename is the new snapshot's READY
      // publication and the first chmod is the new snapshot tree's sealing.
      for (const point of ['rename', 'chmod'] as const) {
        const tracedState = join(base, `state-interrupt-${point}`);
        mkdirSync(tracedState, { recursive: true });
        const tracedPool = createSnapshotPool(fakeSource(tracedState), 'trace-setup', tracedState);
        const setup = await tracedPool.acquireSnapshot(SHA_A);
        await setup.release();
        const traced = Bun.spawn(['strace', '-qq', '-e', `trace=${point}`, '-e', `inject=${point}:signal=SIGKILL:when=1`,
          process.execPath, import.meta.path, tracedState, SHA_B, 'build'], { stdout: 'pipe', stderr: 'pipe' });
        assertTrue(await traced.exited !== 0, `C3: writer must be interrupted at ${point}`);
        const interruptedDir = join(tracedState, 'capsule-ws', 'snap', SHA_B);
        assertTrue(existsSync(join(interruptedDir, 'tree', 'source.txt')) && !existsSync(join(interruptedDir, 'READY')) && !capsuleWorkspaceRows(tracedState).some(r => r.snapshot_sha === SHA_B && r.state === 'active'), `C3: ${point} interruption expected source=true READY=false active=false, observed source=${existsSync(join(interruptedDir, 'tree', 'source.txt'))} READY=${existsSync(join(interruptedDir, 'READY'))} active=${capsuleWorkspaceRows(tracedState).some(r => r.snapshot_sha === SHA_B && r.state === 'active')}`);
        if (point === 'rename') {
          assertTrue((statSync(join(interruptedDir, 'tree', 'source.txt')).mode & 0o222) === 0 && readdirSync(interruptedDir).some(name => /^READY\.\d+\.tmp$/.test(name)), `C3: expected sealed=true and temporary marker=true at READY rename, observed sealed=${(statSync(join(interruptedDir, 'tree', 'source.txt')).mode & 0o222) === 0} and temporary marker=${readdirSync(interruptedDir).some(name => /^READY\.\d+\.tmp$/.test(name))}`);
        }
        const repaired = await tracedPool.acquireSnapshot(SHA_B);
        assertTrue(readFileSync(join(repaired.dir, 'source.txt'), 'utf8') === SHA_B && lineCount(join(tracedState, 'builds.log')) === 3, `C3: ${point} interrupted tree must be rebuilt`);
        await repaired.release();
      }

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
      assertTrue(readFileSync(join(liveLease.root, 'source.txt'), 'utf8') === 'committed-tree', `U1: expected live pinned content=committed-tree, observed ${readFileSync(join(liveLease.root, 'source.txt'), 'utf8')}`);
      assertTrue((statSync(join(liveLease.root, 'source.txt')).mode & 0o222) === 0, 'live snapshot tree must be read-only');
      assertTrue(existsSync(join(liveLease.root, 'node_modules', 'local-sim-pkg', 'package.json')), 'live port must link frozen dependencies');
      assertTrue(snapshotInventory(stateLive).snapshots.find(s => s.sha === headSha)?.refs === 1, 'live lease must register 1 active ledger row');
      await liveLease.release();
      assertTrue(snapshotInventory(stateLive).snapshots.find(s => s.sha === headSha)?.refs === 0, 'releasing live lease must drop refcount to 0');

      // U1: use the shipped live entry, not the fake-source pool, for all eight requests.
      const stateLiveEight = join(base, 'state-live-eight');
      const liveEight = await Promise.all(Array.from({ length: 8 }, (_, i) =>
        acquireLiveSnapshot(repoDir, headSha, `live-eight-${i}`, stateLiveEight)));
      const liveRows = capsuleWorkspaceRows(stateLiveEight).filter(r => r.verb === 'acquire' && r.state === 'active');
      assertTrue(liveRows.length === 8 && liveRows.filter(r => r.snapshotHit === false).length === 1 && liveRows.filter(r => r.snapshotHit === true).length === 7 && new Set(liveEight.map(lease => lease.root)).size === 1 && liveEight.every(lease => readFileSync(join(lease.root, 'source.txt'), 'utf8') === 'committed-tree'), `U1: expected 8 live rows, 1 build, 7 hits, 1 tree and committed content=true, observed rows=${liveRows.length} builds=${liveRows.filter(r => r.snapshotHit === false).length} hits=${liveRows.filter(r => r.snapshotHit === true).length} trees=${new Set(liveEight.map(lease => lease.root)).size} committed=${liveEight.every(lease => readFileSync(join(lease.root, 'source.txt'), 'utf8') === 'committed-tree')}`);
      await Promise.all(liveEight.map(lease => lease.release()));

      // Kill the actual live writer from its external tar process after export, before install/seal.
      const stateLiveCrash = join(base, 'state-live-crash');
      const binDir = join(base, 'preempt-bin');
      mkdirSync(binDir, { recursive: true });
      const tarWrapper = join(binDir, 'tar');
      writeFileSync(tarWrapper, '#!/bin/sh\n/usr/bin/tar "$@" || exit $?\nkill -KILL "$PPID"\n');
      chmodSync(tarWrapper, 0o755);
      const liveChild = Bun.spawn([process.execPath, import.meta.path, stateLiveCrash, headSha, 'live-preempt', repoDir], {
        env: { ...process.env, PATH: `${binDir}:${process.env.PATH ?? ''}` }, stdout: 'pipe', stderr: 'pipe',
      });
      assertTrue(await liveChild.exited !== 0, 'U1: live writer must be preempted during build');
      assertTrue(existsSync(join(stateLiveCrash, 'capsule-ws', 'snap', headSha, 'tree', 'source.txt')) && !existsSync(join(stateLiveCrash, 'capsule-ws', 'snap', headSha, 'READY')) && capsuleWorkspaceRows(stateLiveCrash).every(r => r.state !== 'active'), 'U1: preempted live build must leave no READY or active lease');
      const liveRecovered = await acquireLiveSnapshot(repoDir, headSha, 'live-recovery', stateLiveCrash);
      assertTrue(readFileSync(join(liveRecovered.root, 'source.txt'), 'utf8') === 'committed-tree' && capsuleWorkspaceRows(stateLiveCrash).some(r => r.owner === 'live-recovery' && r.snapshotHit === false && r.state === 'active'), `U1: expected recovered content=committed-tree and active rebuild=true, observed content=${readFileSync(join(liveRecovered.root, 'source.txt'), 'utf8')} active rebuild=${capsuleWorkspaceRows(stateLiveCrash).some(r => r.owner === 'live-recovery' && r.snapshotHit === false && r.state === 'active')}`);
      await liveRecovered.release();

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
