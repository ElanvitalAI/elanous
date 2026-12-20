import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadCard, cardsRoot } from '../card.js';
import { fileAgentMemory } from '../memory.js';
import type { AgentBody, AgentPorts } from '../runtime.js';
import { buildWorkerCensus, loadCensusPolicy } from '../../worker/census.js';
import { loadWorkerProfilePolicy } from '../../worker/profile.js';
import { liveWorkerWatchDeps } from './worker-watch-kind.js';
import { supervisorTick } from './supervisor.js';

const now = Date.parse('2026-12-04T00:00:00Z');
const base: AgentBody = { observe: () => ({ kpi: 0, subjects: [], facts: [] }), plan: () => [], actions: {} };
const census = async () => {
  const result = buildWorkerCensus({ hands: [], discovery: null, registry: [{
    id: 'stalled', kind: 'pane-agent', actualState: 'stalled', parent: null, host: null, owner: null, capabilitiesJson: null,
    updatedAt: new Date(now - 20 * 60_000).toISOString(), stateSince: new Date(now - 20 * 60_000).toISOString(),
  }], policy: loadWorkerProfilePolicy(), census: loadCensusPolicy(), now });
  return { ...result, profiles: result.profiles.map(p => ({ ...p, seat: 'HAND-1', address: 'w1/t1/p1' })) };
};

test('concurrent supervisor ticks use the live restart guard and defer without accumulating failures', async () => {
  const root = mkdtempSync(join(tmpdir(), 'supervisor-live-worker-race-'));
  const card = loadCard('run-doctor');
  const ports = (name: string): AgentPorts => ({ memory: fileAgentMemory(join(root, name), card.id, card.supervisor), post: () => null, beat: () => {} });
  const firstPorts = ports('first');
  const secondPorts = ports('second');
  let entered!: () => void;
  let release!: () => void;
  const started = new Promise<void>(resolve => { entered = resolve; });
  const gate = new Promise<void>(resolve => { release = resolve; });
  const calls: Array<{ seat: string; pane: string | null }> = [];
  const boundary = { now: () => new Date(now), restart: async (seat: string, assessment: { pane: string | null }) => {
    calls.push({ seat, pane: assessment.pane });
    entered();
    await gate;
    return { ok: false as const, line: 'restart rejected' };
  } };
  const tick = (p: AgentPorts) => supervisorTick(card, base, p, new Date(now), cardsRoot(), undefined, undefined, liveWorkerWatchDeps(card, p, root, census, boundary));
  const first = tick(firstPorts);
  try {
    await started;
    const second = await tick(secondPorts);
    expect(calls).toEqual([{ seat: 'HAND-1', pane: 'w1/t1/p1' }]);
    expect(second.report.failed).toEqual([]);
    expect(secondPorts.memory.cases().filter(c => c.kind === 'act-deferred')).toHaveLength(1);
    await tick(secondPorts);
    expect(secondPorts.memory.cases().filter(c => c.kind === 'act-deferred')).toHaveLength(2);
    expect(secondPorts.memory.readState().failStreak?.['retry-loop:worker:stalled']).toBeUndefined();
    expect(calls).toHaveLength(1);
  } finally {
    release();
    try {
      await first;
      expect(firstPorts.memory.readState().failStreak?.['retry-loop:worker:stalled']?.n).toBe(1);
    } finally { rmSync(root, { recursive: true, force: true }); }
  }
});
