import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { prescriptionFile, readPrescriptions } from '../../../kit/mail-door/cos-prescriptions.js';
import {
  snapshotGcRows,
  sweepWorkspaceGc,
  workspaceGcPolicy,
  writeWorkspace,
  type GcPolicy,
  type WorkspaceGcPort,
  type WorkspaceRow,
} from '../../../worker/capsule-workspace-gc.js';
import { openWorkspaceStore, workspaceSalvageId } from '../../../worker/capsule-workspace-store.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const GB = 1024 ** 3;

function initGitRepo(repo: string): void {
  mkdirSync(repo, { recursive: true });
  const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', env: process.env }).trim();
  git('init', '-q');
  git('config', 'user.name', 'SimKit');
  git('config', 'user.email', 'simkit@example.invalid');
  writeFileSync(join(repo, 'README.md'), 'capsule-workspace-gc\n');
  git('add', '.');
  git('commit', '-qm', 'init');
}

function gitShow(repo: string, spec: string): string {
  return execFileSync('git', ['-C', repo, 'show', spec], { encoding: 'utf8', env: process.env }).trim();
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'CAPSULE-WORKSPACE-GC',
    title: 'Capsule workspace GC sweeper, salvage, eviction ladder, and red-pressure guard',
    async run(ctx) {
      let checks = 0;
      const fail = (step: string, diff: string) => simWorldFailure(`CAPSULE-WORKSPACE-GC ${step} failed`, diff);

      // 1. Real store + ops-values policy: harvested immediate delete, dead-past-TTL upper -> refs/salvage/,
      //    and orphans across capsule-ws, mission-pad, and fleet-batch roots.
      ctx.recorder.step('ledger-sweep-and-orphans');
      const state1 = join(ctx.universeRoot, 'state-ledger');
      const repo = join(ctx.universeRoot, 'repo');
      initGitRepo(repo);

      const defaultPolicy = workspaceGcPolicy(state1);
      if (defaultPolicy.yellow !== 20 * GB || defaultPolicy.red !== 10 * GB) {
        return fail('ops-values-default', `expected 20GB/10GB, got ${defaultPolicy.yellow}/${defaultPolicy.red}`);
      }
      checks++;

      const roots = {
        capsuleWs: join(ctx.universeRoot, 'roots', 'capsule-ws'),
        missionPad: join(ctx.universeRoot, 'roots', 'mission-pad'),
        fleetBatch: join(ctx.universeRoot, 'roots', 'fleet-batch'),
      };
      mkdirSync(roots.capsuleWs, { recursive: true });
      mkdirSync(roots.missionPad, { recursive: true });
      mkdirSync(roots.fleetBatch, { recursive: true });

      const store = openWorkspaceStore(state1);
      const policy1: GcPolicy = {
        yellow: 1,
        red: 1,
        grace: 1000,
        ttl: 5000,
        quota: 1024,
        evictionOrder: defaultPolicy.evictionOrder,
      };
      try {
        // Register live workspaces under each of the 3 roots so all 3 roots are managed by the ledger.
        const liveWs = join(roots.capsuleWs, 'live-ws');
        const livePad = join(roots.missionPad, 'live-pad');
        const liveBatch = join(roots.fleetBatch, 'live-batch');
        execFileSync('git', ['-C', repo, 'worktree', 'add', '--detach', '-q', liveWs], { env: process.env });
        execFileSync('git', ['-C', repo, 'worktree', 'add', '--detach', '-q', livePad], { env: process.env });
        execFileSync('git', ['-C', repo, 'worktree', 'add', '--detach', '-q', liveBatch], { env: process.env });
        store.register(liveWs, repo, 'capsule-ws');
        store.register(livePad, repo, 'mission-pad');
        store.register(liveBatch, repo, 'fleet-batch');
        utimesSync(liveWs, new Date(0), new Date(0));

        // Harvested workspace -> deleted at once.
        const harvested = join(roots.capsuleWs, 'harvested-ws');
        mkdirSync(join(harvested, 'upper'), { recursive: true });
        writeFileSync(join(harvested, 'upper', 'done.txt'), 'harvested-ok');
        store.port.put({
          path: harvested,
          kind: 'capsule-ws',
          state: 'harvested',
          ownerAlive: false,
          changedAt: 99999,
          bytes: 0,
          upperBytes: 0,
          mounts: [],
          upper: join(harvested, 'upper'),
        } as WorkspaceRow);

        // Dead owner past TTL -> salvage upper under refs/salvage/ then delete.
        const deadPastTtl = join(roots.capsuleWs, 'dead-past-ttl');
        mkdirSync(join(deadPastTtl, 'upper'), { recursive: true });
        writeFileSync(join(deadPastTtl, 'upper', 'salvage.txt'), 'saved-upper-payload');
        store.port.put({
          path: deadPastTtl,
          kind: 'capsule-ws',
          state: 'dead',
          ownerAlive: false,
          changedAt: 1000,
          bytes: 0,
          upperBytes: 0,
          mounts: [],
          upper: join(deadPastTtl, 'upper'),
        } as WorkspaceRow);

        // Dead owner within TTL -> retained.
        const deadWithinTtl = join(roots.capsuleWs, 'dead-within-ttl');
        mkdirSync(join(deadWithinTtl, 'upper'), { recursive: true });
        store.port.put({
          path: deadWithinTtl,
          kind: 'capsule-ws',
          state: 'dead',
          ownerAlive: false,
          changedAt: 8000,
          bytes: 0,
          upperBytes: 0,
          mounts: [],
          upper: join(deadWithinTtl, 'upper'),
        } as WorkspaceRow);

        // Orphan folders under capsule-ws, mission-pad, fleet-batch older than grace -> salvage attempt then delete.
        const orphanWs = join(roots.capsuleWs, 'orphan-ws');
        const orphanPad = join(roots.missionPad, 'orphan-pad');
        const orphanBatch = join(roots.fleetBatch, 'orphan-batch');
        const youngOrphan = join(roots.fleetBatch, 'young-orphan');
        for (const [p, mtimeMs] of [
          [orphanWs, 0],
          [orphanPad, 0],
          [orphanBatch, 0],
          [youngOrphan, 9500],
        ] as const) {
          execFileSync('git', ['-C', repo, 'worktree', 'add', '--detach', '-q', p], { env: process.env });
          writeFileSync(join(p, 'wip.txt'), 'orphan-work');
          utimesSync(p, new Date(mtimeMs), new Date(mtimeMs));
        }

        // Force non-pressure path by wrapping freeBytes > yellow.
        const nonPressurePort: WorkspaceGcPort = { ...store.port, freeBytes: () => 100 * GB };
        const summary = sweepWorkspaceGc(nonPressurePort, policy1, 10000);
        if (summary.orphans !== 3 || summary.refusals !== 0) {
          return fail('orphan-count', `expected orphans=3 refusals=0, got ${JSON.stringify(summary)}`);
        }
        checks++;

        if (existsSync(harvested) || existsSync(deadPastTtl)) {
          return fail('cleanup-delete', 'harvested or dead-past-ttl folder still exists');
        }
        if (existsSync(orphanWs) || existsSync(orphanPad) || existsSync(orphanBatch)) {
          return fail('orphan-delete', 'one or more old orphan folders still exist');
        }
        if (!existsSync(liveWs) || !existsSync(livePad) || !existsSync(liveBatch) || !existsSync(deadWithinTtl) || !existsSync(youngOrphan)) {
          return fail('retention', 'live, within-ttl, or young-orphan folder was wrongly removed');
        }
        checks++;

        const salvagedUpper = gitShow(repo, `refs/salvage/${workspaceSalvageId(deadPastTtl)}:salvage.txt`);
        if (salvagedUpper !== 'saved-upper-payload') {
          return fail('refs-salvage', `expected 'saved-upper-payload', got ${JSON.stringify(salvagedUpper)}`);
        }
        for (const p of [orphanWs, orphanPad, orphanBatch]) {
          const diffFile = join(state1, 'capsule-ws', 'salvage', workspaceSalvageId(p), 'uncommitted.diff');
          if (!existsSync(diffFile)) return fail('orphan-salvage-diff', `missing salvage diff for ${p}`);
        }
        checks++;
      } finally {
        store.close();
      }

      // 2. Stale overlay/FUSE mounts are unmounted deepest-first before cleanup; busy mount retains folder.
      ctx.recorder.step('mounts-unmounted-first');
      const mountCalls: string[] = [];
      const mountRows: WorkspaceRow[] = [
        {
          path: 'mounted-dead',
          kind: 'capsule-ws',
          state: 'dead',
          ownerAlive: false,
          changedAt: 0,
          bytes: 100,
          upperBytes: 0,
          mounts: ['/mnt/ws', '/mnt/ws/overlay'],
        },
        {
          path: 'busy-dead',
          kind: 'capsule-ws',
          state: 'dead',
          ownerAlive: false,
          changedAt: 0,
          bytes: 100,
          upperBytes: 0,
          mounts: ['/mnt/busy'],
        },
      ];
      const mountPort: WorkspaceGcPort = {
        exclusive: fn => fn(),
        rows: () => mountRows.map(r => ({ ...r })),
        folders: () => [],
        freeBytes: () => 100 * GB,
        put: r => {
          const i = mountRows.findIndex(x => x.path === r.path);
          if (i >= 0) mountRows[i] = r;
        },
        unmount: m => {
          mountCalls.push(`unmount:${m}`);
          if (m === '/mnt/busy') throw Error('device busy');
        },
        salvage: r => {
          mountCalls.push(`salvage:${r.path}`);
        },
        remove: r => {
          mountCalls.push(`remove:${r.path}`);
          const i = mountRows.findIndex(x => x.path === r.path);
          if (i >= 0) mountRows.splice(i, 1);
        },
        refusal: (p, reason) => {
          mountCalls.push(`refusal:${p}:${reason}`);
        },
        prescription: () => {},
        observe: () => {},
      };
      const mountSummary = sweepWorkspaceGc(mountPort, policy1, 10000);
      const expectedMountOrder = [
        'unmount:/mnt/ws/overlay',
        'unmount:/mnt/ws',
        'salvage:mounted-dead',
        'remove:mounted-dead',
        'unmount:/mnt/busy',
      ];
      if (!isDeepStrictEqual(mountCalls.slice(0, 5), expectedMountOrder) || mountRows.map(r => r.path).join(',') !== 'busy-dead' || mountSummary.refusals !== 1) {
        return fail('mount-order', `unexpected mount calls/rows: ${JSON.stringify({ mountCalls, mountRows, mountSummary })}`);
      }
      checks++;

      // 3. Disk pressure eviction order (refcount-0 LRU snapshots excluding head/cut -> harvested -> autopsy with upper kept)
      //    and red pressure (refuse new cow promotion, allow virtual, write GUARDIAN prescription).
      ctx.recorder.step('disk-pressure-ladder-and-red-guard');
      const state2 = join(ctx.universeRoot, 'state-pressure');
      const pressureStore = openWorkspaceStore(state2);
      const pressurePolicy: GcPolicy = {
        yellow: 20 * GB,
        red: 10 * GB,
        grace: 1000,
        ttl: 5000,
        quota: 1024,
        evictionOrder: defaultPolicy.evictionOrder,
      };
      try {
        const snapRoot = join(ctx.universeRoot, 'snap-root');
        mkdirSync(join(snapRoot, 'capsule-ws', 'snap'), { recursive: true });
        const snapRows = snapshotGcRows(
          snapRoot,
          {
            rows: [
              { snapshot_sha: 'snap-old', created: '2026-01-01T00:00:00.000Z' },
              { snapshot_sha: 'snap-new', created: '2026-01-02T00:00:00.000Z' },
              { snapshot_sha: 'snap-head', created: '2026-01-01T00:00:00.000Z' },
              { snapshot_sha: 'snap-live', created: '2026-01-01T00:00:00.000Z' },
            ],
            snapshots: [
              { sha: 'snap-new', refs: 0, evictable: true },
              { sha: 'snap-old', refs: 0, evictable: true },
              { sha: 'snap-head', refs: 0, evictable: null },
              { sha: 'snap-live', refs: 1, evictable: true },
            ],
          },
          () => 2 * GB,
        );
        for (const r of snapRows) pressureStore.port.put(r);

        const harvestedLeftover = join(snapRoot, 'harvested-leftover');
        mkdirSync(join(harvestedLeftover, 'upper'), { recursive: true });
        pressureStore.port.put({
          path: harvestedLeftover,
          kind: 'capsule-ws',
          state: 'harvested',
          ownerAlive: false,
          changedAt: 5000,
          bytes: 2 * GB,
          upperBytes: 0,
          mounts: [],
          upper: join(harvestedLeftover, 'upper'),
        } as WorkspaceRow);

        const autopsyDir = join(snapRoot, 'autopsy-tree');
        mkdirSync(join(autopsyDir, 'upper'), { recursive: true });
        writeFileSync(join(autopsyDir, 'upper', 'trace.log'), 'autopsy-upper-kept');
        pressureStore.port.put({
          path: autopsyDir,
          kind: 'autopsy',
          state: 'dead',
          ownerAlive: false,
          changedAt: 99999,
          bytes: 2 * GB,
          upperBytes: 0,
          mounts: [],
          upper: join(autopsyDir, 'upper'),
        } as WorkspaceRow);

        const liveTarget = join(snapRoot, 'live-target');
        mkdirSync(liveTarget, { recursive: true });
        pressureStore.register(liveTarget, repo, 'capsule-ws');

        const evictedOrder: string[] = [];
        let fakeFree = 2 * GB; // Red pressure (< 10 GB)
        const pressurePort: WorkspaceGcPort = {
          ...pressureStore.port,
          freeBytes: () => fakeFree,
          salvage: row => {
            // Skip git repo scope check for synthetic snapshot rows; run real store salvage for real dirs.
            if (row.kind !== 'snapshot') pressureStore.port.salvage(row);
          },
          remove: row => {
            evictedOrder.push(row.path.split('/').pop()!);
            fakeFree += 2 * GB;
            if (row.kind === 'snapshot') {
              // Remove synthetic snapshot row directly from SQLite via store's remove (path does not exist on disk).
              pressureStore.port.remove(row);
            } else {
              pressureStore.port.remove(row);
            }
          },
        };
        // Register snapRoot so scope() accepts harvestedLeftover and autopsyDir.
        pressureStore.port.put({ path: join(snapRoot, 'anchor'), kind: 'capsule-ws', state: 'live', ownerAlive: true, changedAt: 99999, bytes: 0, upperBytes: 0, mounts: [] });
        // Ensure snapRoot is in roots table by registering a real folder under snapRoot.
        const anchorDir = join(snapRoot, 'anchor-ws');
        mkdirSync(anchorDir, { recursive: true });
        pressureStore.register(anchorDir, repo, 'capsule-ws');

        const pressureSummary = sweepWorkspaceGc(pressurePort, pressurePolicy, 100000);
        const expectedEviction = ['snap-old', 'snap-new', 'harvested-leftover', 'autopsy-tree'];
        if (!isDeepStrictEqual(evictedOrder, expectedEviction) || pressureSummary.evictions !== 4) {
          return fail('eviction-order', `expected ${JSON.stringify(expectedEviction)}, got ${JSON.stringify({ evictedOrder, pressureSummary })}`);
        }
        checks++;

        // Head/cut (pinned) and live snapshots must survive; autopsy upper must be preserved.
        const remainingPaths = new Set(pressureStore.port.rows().map(r => r.path.split('/').pop()));
        if (!remainingPaths.has('snap-head') || !remainingPaths.has('snap-live')) {
          return fail('snapshot-pin', `pinned or live snapshot was evicted: ${JSON.stringify([...remainingPaths])}`);
        }
        const keptAutopsyUpper = join(state2, 'capsule-ws', 'salvage', workspaceSalvageId(autopsyDir), 'upper', 'trace.log');
        if (!existsSync(keptAutopsyUpper) || readFileSync(keptAutopsyUpper, 'utf8') !== 'autopsy-upper-kept') {
          return fail('autopsy-upper', `autopsy upper was not preserved at ${keptAutopsyUpper}`);
        }
        checks++;

        // At red disk pressure: refuse new cow promotion, allow virtual write, and write GUARDIAN prescription.
        const redPort: WorkspaceGcPort = { ...pressureStore.port, freeBytes: () => 5 * GB };
        let cowRan = 0;
        let virtualRan = 0;
        const cowRes = writeWorkspace(redPort, pressurePolicy, liveTarget, 'cow', 64, () => ++cowRan);
        const virtRes = writeWorkspace(redPort, pressurePolicy, liveTarget, 'virtual', 64, () => ++virtualRan);
        if (cowRes.ok || cowRes.reason !== 'disk-red' || cowRan !== 0 || !virtRes.ok || virtualRan !== 1) {
          return fail('red-promotion', `unexpected cow/virtual result: ${JSON.stringify({ cowRes, cowRan, virtRes, virtualRan })}`);
        }
        const rx = readPrescriptions(prescriptionFile(state2));
        if (!rx.some(r => r.id === 'capsule-workspace-disk-red' && r.owner === 'GUARDIAN' && r.status === 'open')) {
          return fail('guardian-prescription', `missing GUARDIAN prescription in ${JSON.stringify(rx)}`);
        }
        checks++;
      } finally {
        pressureStore.close();
      }

      ctx.recorder.event('simkit.metric', { checks, passed: checks });
      return { ok: true };
    },
  },
];
