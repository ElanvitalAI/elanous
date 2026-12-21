// GOAL-WORKER-WORKTREE-ON-DATA-DISK-PROOF (0.4.23 · P1).
// S: fixed workers keep hand trees on the root disk while a 300GB data disk stays unused, so worktrees fill the root disk.
// C: the hand root was `<hq>/hands` on every host, whatever disks the host had.
// Q: does a synthetic worker with a mounted data disk get its hand/gate tree there, and fall back cleanly otherwise?
// A: real entry points (ensureHandWorkspace · handWorkspaceStatus · worldRowsFor) with the shipped policy
//    (graphs/policies/hand-workspace.yaml data_disk · mount from host-readiness.yaml). Only the disk probe is synthetic.
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { ensureHandWorkspace, handWorkspaceStatus, loadHandWorkspacePolicy, type DataDiskProbe } from '../../../kit/hand-workspace/index.js';
import { worldRowsFor } from '../../../kit/hand-workspace/cli.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const id = 'GOAL-WORKER-WORKTREE-ON-DATA-DISK-PROOF';
type Disk = 'mounted' | 'none' | 'read-only';
const SEEDS = ['W1', 'GATE-A', 'HAND-7'] as const;

function world(root: string, seat: string, disk: Disk) {
  const shipped = loadHandWorkspacePolicy();
  if (!shipped.dataDisk.mount) throw new Error('host-readiness.yaml checks.disk.data_mount is missing');
  // The synthetic worker's disk sits at the same path under its own universe root.
  const mount = join(root, shipped.dataDisk.mount);
  const hqRoot = join(root, 'home', 'hq');
  mkdirSync(hqRoot, { recursive: true });
  if (disk !== 'none') mkdirSync(mount, { recursive: true });
  const probe: DataDiskProbe = { isMountPoint: (p) => disk !== 'none' && p === mount, isWritable: () => disk === 'mounted' };
  const policy = { ...shipped, dataDisk: { ...shipped.dataDisk, mount } };
  const opts = { seat, kind: 'harness' as const, hqRoot, policy, host: `sim-${seat.toLowerCase()}`, dataDisk: probe };
  return { mount, hqRoot, opts, shipped };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id, title: 'A worker with a data disk keeps its hand tree there; no disk or a read-only disk falls back to the HQ tree with a row',
  async run({ universeRoot, recorder }) {
    for (const seat of SEEDS) {
      for (const disk of ['mounted', 'none', 'read-only'] as const) {
        const w = world(join(universeRoot, `${seat}-${disk}`), seat, disk);
        const made = ensureHandWorkspace(w.opts);
        const status = handWorkspaceStatus({ ...w.opts, tmpStaleHours: 24 });
        const rootRow = worldRowsFor(status, w.opts.host, '2026-12-21T00:00:00.000Z')[0]!.actor.meta as Record<string, unknown>;
        recorder.event('hand-root', { seat, disk, root: made.root, dataDisk: made.rootChoice.dataDisk, row: rootRow.dataDisk });
        const onData = made.worktreesDir.startsWith(`${w.mount}/`);
        const underHq = made.worktreesDir.startsWith(`${w.hqRoot}/`);
        if (disk === 'mounted') {
          if (!onData || made.rootChoice.source !== 'data-disk' || !existsSync(join(w.mount, w.shipped.dataDisk.dir, seat, 'worktrees'))) {
            return simWorldFailure(`${seat}: hand tree not on the data disk (${made.worktreesDir})`);
          }
          if (existsSync(join(w.hqRoot, w.shipped.root))) return simWorldFailure(`${seat}: a hand tree was still made under the HQ folder`);
          if (status.root !== made.root || status.seats.length !== 1) return simWorldFailure(`${seat}: status does not read the data-disk root`);
        } else {
          if (!underHq || onData) return simWorldFailure(`${seat}/${disk}: expected the HQ hand tree, got ${made.worktreesDir}`);
          const want = disk === 'none' ? 'absent' : 'not-writable';
          if (made.rootChoice.dataDisk !== want || status.rootChoice?.dataDisk !== want || rootRow.dataDisk !== want) {
            return simWorldFailure(`${seat}/${disk}: observation row says ${String(rootRow.dataDisk)}, want ${want}`);
          }
        }
      }
    }
    return { ok: true };
  },
}];
