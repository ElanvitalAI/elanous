import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadIncidentPolicy, raise, readIncidents, tick, type IncidentIo } from '../../../kit/incident/index.js';
import type { SimWorldScenario } from '../types.js';

// L2: only the evidence source and delivery port are synthetic. Process lifecycle
// (setsid, double-fork, sync-busy, reaper, Windows, inherited-fd) is not involved.
function scene(id: string, title: string, mode: 'close' | 'retry' | 'relapse'): SimWorldScenario {
  return { id, title, async run() {
    const stateRoot = mkdtempSync(join(tmpdir(), 'crown-recovery-'));
    try {
      const { policy } = loadIncidentPolicy();
      assert(policy?.autoResolve);
      const cards: string[] = [];
      let recovered = false;
      const io: IncidentIo = {
        stateRoot, policy: { ...policy, autoResolve: { ...policy.autoResolve, maxPerSweep: 1 } },
        facts: { kpiOk: () => recovered, hostGone: () => null, readbackMet: () => null },
        notify(n) {
          if (n.kind === 'card') { cards.push(n.key); if (mode === 'retry') return false; }
        },
      };
      const start = new Date('2026-12-22T00:00:00Z');
      for (const by of ['first', 'second']) {
        const key = 'elan-contradiction:' + by + ':acted-0';
        assert.equal(raise(io, { key, owner: policy.elnOp, by, detail: 'Synthetic breach' }, start).outcome, 'opened');
      }
      const [first, second] = readIncidents(io);
      assert(first && second);
      const due = new Date(first.meta.deadlineAt);
      if (mode === 'retry') {
        tick(io, due);
        assert.equal(cards.length, 2, 'Both delivery attempts must fail before recovery');
        cards.length = 0;
      }
      recovered = true;
      const row = tick(io, due);
      assert.deepEqual(cards, [], 'No new or retried cards while recovery is confirmed');
      assert.deepEqual(row.autoResolved, [first.key]);
      assert.deepEqual(row.crownDeferredForRecovery?.map(r => [r.key, r.rule]), [[second.key, 'kpi-recovered']]);
      assert.equal(row.carded.length, 0);
      recovered = mode !== 'relapse';
      const next = tick(io, due);
      if (recovered) {
        assert.deepEqual(next.autoResolved, [second.key]);
        assert(readIncidents(io).every(i => i.state === 'resolved' && !i.meta.pendingNotices?.length));
        assert.deepEqual(cards, []);
      } else {
        assert.deepEqual(cards, [second.key], 'Lost recovery evidence restores escalation');
        assert.equal(next.carded.length, 1);
      }
      return { ok: true };
    } finally { rmSync(stateRoot, { recursive: true, force: true }); }
  } };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  scene('GOAL-IMMUNE-CROWN-CARD-MIN-PROOF', 'Recovery beyond the sweep cap prevents a crown card', 'close'),
  scene('IMMUNE-CROWN-CARD-MIN-RETRY', 'Recovery blocks a pending card retry', 'retry'),
  scene('IMMUNE-CROWN-CARD-MIN-RELAPSE', 'A renewed breach still reaches the crown', 'relapse'),
];
