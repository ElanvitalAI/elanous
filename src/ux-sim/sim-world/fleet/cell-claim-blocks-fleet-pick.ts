import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { claimsFromHistory, loadCellBusyPolicy } from '../../../kit/cell-busy/index.js';
import { liveCellLeases } from '../../../kit/cell-busy/leases-live.js';
import { loadFleetConductorPolicy, nodeRead, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { acquireLease, fileLeaseStore } from '../../../nexus/cell-writer-lease.js';
import { addItem, claimItem, listChecklist } from '../../../release-loop/checklist.js';
import { simCellContract } from './cell-contract.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CELL-CLAIM-BLOCKS-FLEET-PICK',
  title: 'Same-owner claims and open PRs block fleet picks until released',
  async run(ctx) {
    const root = ctx.universeRoot;
    const previous = getElanousConfigDirOverride();
    const source = getElanousConfigDirOverrideSource();
    const version = '9.9.16';
    setElanousConfigDir(root);
    try {
      for (const id of ['SIM-OWNED', 'SIM-LEASE', 'SIM-PR', 'SIM-FREE']) {
        addItem(version, { id, title: id, ...(id === 'SIM-OWNED' ? { owner: 'OP' } : {}),
          priority: 'P1', dispatchKind: 'code', doneCriterion: 'Pass the scene', contract: simCellContract(id) });
      }
      const start = Date.now();
      claimItem(version, 'SIM-OWNED', 'OP', { actor: 'OP' });
      const now = Date.now();
      const snapshot = listChecklist(version);
      const owned = snapshot.items.find(item => item.id === 'SIM-OWNED')!;
      const store = fileLeaseStore(join(root, 'nexus', 'cell-writer-leases.jsonl'));
      const at = Date.parse(owned.claimedAt ?? '');
      const C1 = {
        owner: owned.owner, claimedBy: owned.claimedBy, timestampInWindow: start <= at && at <= now,
        leases: store.read().map(r => [r.version, r.cell, r.seat, r.lastReceipt, r.endedAt]),
      };
      // A lease without a history row isolates the lease check from the claim check.
      acquireLease(store, { version, cell: 'SIM-LEASE', seat: 'HAND-12', worktree: root, head: 'unknown', nowMs: now }, 45);
      const claims = claimsFromHistory(snapshot.history);
      async function pick(state: 'OPEN' | 'CLOSED', time: number) {
        const dir = join(root, state);
        mkdirSync(dir, { recursive: true });
        const ports = {
          boards: () => [version], throughput: () => ({ lands: 9, target: 30 }),
          hosts: (purpose: string) => purpose === 'ta-launch' ? ['spot-1', 'spot-2', 'spot-3'] : [],
          preemptible: () => true,
          boardList: () => snapshot.items.map(item => ({ ...item, status: 'yellow', claim: claims.get(item.id) ?? null })),
          cellLeases: () => liveCellLeases(root, time),
          openPrs: () => [{ number: 46599, title: '[TC] SIM-PR — implementation', body: '', state, updatedAt: new Date(time).toISOString() }],
        } as unknown as ConductorPorts;
        await nodeRead({ dir, ports, now: new Date(time), runId: state, policy: loadFleetConductorPolicy(), cellBusy: loadCellBusyPolicy() });
        const { candidates } = JSON.parse(readFileSync(join(dir, 'candidates.json'), 'utf8'));
        const events = readFileSync(join(dir, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
        const skips = events.find(e => e.kind === 'cell-busy-skip')?.skipped ?? {};
        return { picked: candidates.map((c: { id: string }) => c.id).sort(), skips };
      }
      const live = await pick('OPEN', now);
      const expired = await pick('CLOSED', now + 24 * 60 * 60_000);
      const observed = {
        C1,
        C2: [live.skips['SIM-LEASE']?.split(' since ')[0], live.skips['SIM-PR']],
        E1: expired.picked,
        U1: [live.skips['SIM-OWNED']?.split(' at ')[0], live.picked],
      };
      const expected = {
        C1: { owner: 'OP', claimedBy: 'OP', timestampInWindow: true, leases: [['9.9.16', 'SIM-OWNED', 'OP', 'checklist claim', null]] },
        C2: ['leased by HAND-12', 'open PR #46599'],
        E1: ['SIM-FREE', 'SIM-LEASE', 'SIM-OWNED', 'SIM-PR'],
        U1: ['claimed by OP', ['SIM-FREE']],
      };
      ctx.recorder.event('fleet.claim-pick', observed);
      const wrong = (Object.keys(expected) as (keyof typeof expected)[]).filter(key => JSON.stringify(observed[key]) !== JSON.stringify(expected[key]));
      if (wrong.length) return simWorldFailure(`Failed ${wrong.join(', ')}`, JSON.stringify({ observed, expected }));
      return { ok: true };
    } finally {
      if (previous) setElanousConfigDir(previous, source);
      else resetElanousConfigDir();
    }
  },
}];
