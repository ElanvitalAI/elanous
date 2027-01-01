import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createSnapshotPool, snapshotInventory } from '../../../worker/capsule-snapshot-pool.js';
import { snapshotFs, type CapsuleSnapshotSource } from '../../../worker/capsule-snapshot-posix.js';
import { OpsValueStore } from '../../../kit/ops-values/store.js';
import { invalidateOpsValues } from '../../../kit/ops-values/reader.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const a = 'a'.repeat(40), b = 'b'.repeat(40), c = 'c'.repeat(40), d = 'd'.repeat(40);
const prefix = 'GOAL-CAPSULE-SNAPSHOT-POOL-V2-PROOF';
function check(value: unknown, reason: string): asserts value { if (!value) throw Error(reason); }
function source(root: string, preempt = false): CapsuleSnapshotSource {
  return {
    async exportPinned(sha, tree) {
      appendFileSync(join(root, 'builds'), `${sha}\n`);
      writeFileSync(join(tree, 'partial'), 'not ready');
      if (preempt) process.kill(process.pid, 'SIGKILL');
      await Bun.sleep(5); // synthetic overlapping writers at the real acquire boundary
      writeFileSync(join(tree, 'bun.lock'), 'fixture lock shared by all commits');
      writeFileSync(join(tree, 'source'), sha);
    },
    installDependencies(tree) {
      appendFileSync(join(root, 'installs'), 'install\n');
      mkdirSync(join(tree, 'node_modules'));
      writeFileSync(join(tree, 'node_modules', 'dependency'), 'fixture');
    },
  };
}
function set(root: string, key: string, value: number) {
  const store = OpsValueStore.open(root)!;
  try { store.set(`capsule-snapshot-pool.yaml#${key}`, value, 'OP', 'Synthetic scene', null, new Date().toISOString()); }
  finally { store.close(); invalidateOpsValues(); }
}
const count = (root: string, file: string) => readFileSync(join(root, file), 'utf8').trim().split('\n').length;
export async function runSnapshotScene(edge = ''): Promise<SimWorldScenarioOutcome> {
  const root = mkdtempSync(join(tmpdir(), 'snapshot-scene-'));
  try {
    const pool = () => createSnapshotPool(source(root), 'fixture-capsule', root);
    if (edge === 'PREEMPT') {
      const child = Bun.spawn([process.execPath, import.meta.path, root], { stdout: 'pipe', stderr: 'pipe' });
      check(await child.exited !== 0, 'preemption did not kill the writer');
      check(!existsSync(join(root, 'capsule-ws', 'snap', a, 'READY')), 'partial published READY');
      check(snapshotInventory(root).rows.length === 0, 'partial acquired a reference');
      const ref = await pool().acquireSnapshot(a);
      check(count(root, 'builds') === 2 && readFileSync(join(ref.dir, 'source'), 'utf8') === a, 'partial not rebuilt');
      await ref.release();
    } else if (edge === 'STALE') {
      const refs = await Promise.all(Array.from({ length: 3 }, () => pool().acquireSnapshot(a)));
      await pool().reconcile(b, c, [d, a]);
      check(snapshotInventory(root, b, c).snapshots.find(s => s.sha === a)?.refs === 3, 'stale head evicted with holders');
      check([b, c].every(sha => snapshotInventory(root).snapshots.some(s => s.sha === sha && s.ready)), 'head/cut not warmed');
      check(!snapshotInventory(root).snapshots.some(s => s.sha === d), 'queued head must not be warmed');
      check(count(root, 'installs') === 1, 'same lockfile installed more than once');
      await Promise.all(refs.map(r => r.release()));
      check(snapshotInventory(root, b, c).snapshots.find(s => s.sha === a)?.evictable, 'released stale head not eligible');
      await pool().reconcile(b, c, [d]);
      check(!snapshotInventory(root).snapshots.some(s => s.sha === a), 'zero-ref stale snapshot retained');
      check(count(root, 'builds') === 3, 'warm snapshots rebuilt');
    } else if (edge === 'BUDGET') {
      set(root, 'disk_budget_bytes', 0);
      const rows = await pool().reconcile(a, b, [c]);
      check(rows.length === 2 && rows.every(r => r.state === 'skipped' && r.reason === 'disk-budget'), 'budget skip reason missing');
      check(!existsSync(join(root, 'builds')), 'full budget still built snapshots');
    } else {
      const refs = await Promise.all(Array.from({ length: 8 }, () => pool().acquireSnapshot(a)));
      const s = snapshotInventory(root).snapshots;
      check(count(root, 'builds') === 1 && new Set(refs.map(r => r.dir)).size === 1, 'per-capsule build mutation: expected one build');
      check(s.length === 1 && s[0]!.refs === 8 && s[0]!.ready, 'concurrent ledger reference loss');
      check((statSync(join(refs[0]!.dir, 'source')).mode & 0o222) === 0, 'snapshot not read-only');
      check(readlinkSync(join(refs[0]!.dir, 'node_modules')).startsWith('../../../deps/'), 'dependencies not relatively linked');
      check((statSync(join(refs[0]!.dir, 'node_modules', 'dependency')).mode & 0o222) === 0, 'dependencies not read-only');
      await Promise.all(refs.map(r => r.release()));
      await refs[0]!.release();
      check(snapshotInventory(root).snapshots[0]!.refs === 0, 'release not idempotent');
      const again = await pool().acquireSnapshot(a);
      check(count(root, 'builds') === 1, 'later acquire rebuilt snapshot');
      await again.release();
    }
    return { ok: true };
  } catch (error) { return { ok: false, diff: String(error) }; }
  finally { snapshotFs.remove(root); }
}
if (import.meta.main) await createSnapshotPool(source(process.argv[2]!, true), 'preempted-writer', process.argv[2]!).acquireSnapshot(a);
export const simWorldScenarios: readonly SimWorldScenario[] = ['', 'PREEMPT', 'STALE', 'BUDGET'].map(edge => ({
  id: prefix + (edge ? `-${edge}` : ''), title: `Snapshot acquire ${edge || 'concurrent writers'}`, run: () => runSnapshotScene(edge),
}));
