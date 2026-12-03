import { afterAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WorkerRegistryStore } from '../nexus/worker-registry/store.js';
import { AgentWorkerBridge } from '../nexus/worker-registry/agent-worker.js';
import { idleWorkers, workerProfiles, type WorkerProfilePolicy } from './profile.js';
import { childIdsOf, liveChildrenOf } from './waiting-on-children.js';
import { createSeatWorkPull } from '../tui/seat-work-pull.js';

// SIM scene (SUBAGENT-WIP-INVISIBLE · 12-02 22:2x msb1 HAND-T7): the hand spawns 3 background subagents through the real
// bridge ⊕ registry store; the idle knock must not claim while they run, and must claim once they end.
const dir = mkdtempSync(join(tmpdir(), 'subagent-wip-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const policy: WorkerProfilePolicy = {
  brains: [{ match: 'claude:', family: 'acp:claude', billing: 'subscription', pacedBy: 'own-window' }],
  unknownBrain: { billing: 'metered', pacedBy: 'active-pool' },
  heartbeatStaleMin: 20,
  assignable: [{ body: 'hand', familyPrefix: null }],
};

describe('sim · hand waiting on 3 subagents', () => {
  let clock = Date.parse('2026-12-02T22:20:00.000Z');
  const store = new WorkerRegistryStore(join(dir, 'worker-registry.sqlite'), () => new Date(clock));
  const bridge = new AgentWorkerBridge({ store, seat: 'hand-t7', now: () => new Date(clock) });
  const hand = { seat: 'HAND-T7', home: 'DSP', state: 'idle' as const };
  const notices: string[] = [];
  const pull = createSeatWorkPull({
    seat: 'HAND-T7', busy: () => false,
    pull: () => ({ kind: 'claimed', cell: { id: 'MSB1-MAINT-1204-RECEIPTS' }, turnOpensWith: 'claim MSB1-MAINT-1204-RECEIPTS' }),
    waitingOn: (seat) => liveChildrenOf(store.listWorkers(), [seat], { nowMs: clock, staleMin: 20 }),
    enqueueNotice: (text) => { notices.push(text); }, injectKey: () => {}, queueWake: {},
  });

  test('3 running children → working · waiting on 3 · knock does not claim', () => {
    for (const id of ['task-1', 'task-2', 'task-3']) {
      bridge.spawnWorker({ workerId: id, kind: 'pane-agent', goal: id, parent: 'turn-1', fanout: 'sess-1', owner: 'sess-1', background: true });
    }
    const profiles = workerProfiles({ hands: [hand], registry: store.listWorkers(), policy, now: clock });
    const h = profiles.find((p) => p.id === 'HAND-T7')!;
    expect(`${h.state} · waiting on ${h.waitingOn} subagents`).toBe('working · waiting on 3 subagents');
    expect(idleWorkers(profiles, policy).map((p) => p.id)).toEqual([]);
    const out = pull();
    expect(out !== null && 'noWork' in out && out.noWork.startsWith('continue · waiting on 3 subagents')).toBe(true);
    expect(notices).toEqual([]);
  });

  test('a tool step keeps a long child fresh · silent children go stale past heartbeat_stale_min', () => {
    clock += 15 * 60_000;
    bridge.recordToolEvent('task-1', { name: 'Bash', phase: 'start' });
    clock += 10 * 60_000; // task-2/3 silent 25 min → stale · task-1 beat 10 min ago
    expect(liveChildrenOf(store.listWorkers(), ['HAND-T7'], { nowMs: clock, staleMin: 20 })).toEqual({ waitingOn: 1, childIds: ['task-1'] });
  });

  test('children end → idle again → knock claims · ids still listed for recovery', () => {
    bridge.recordCompletion('task-1', { state: 'done', summary: 'ok' });
    const profiles = workerProfiles({ hands: [hand], registry: store.listWorkers(), policy, now: clock });
    expect(idleWorkers(profiles, policy).map((p) => p.id)).toEqual(['HAND-T7']);
    expect(pull()).toEqual({ claimed: 'MSB1-MAINT-1204-RECEIPTS' });
    expect(childIdsOf(store.listWorkers(), ['HAND-T7'])).toEqual(['task-1', 'task-2', 'task-3']);
    store.close();
  });
});
