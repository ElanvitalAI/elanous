import { describe, expect, test } from 'bun:test';
import { childIdsOf, liveChildrenOf, waitingOnLine } from './waiting-on-children.js';
import { idleWorkers, workerProfiles, type RegistryFacts, type WorkerProfilePolicy } from './profile.js';

// SUBAGENT-WIP-INVISIBLE — literals independent of the product (rule 11).
const NOW = Date.parse('2026-12-03T10:00:00.000Z');
const policy: WorkerProfilePolicy = {
  brains: [{ match: 'claude:', family: 'acp:claude', billing: 'subscription', pacedBy: 'own-window' }],
  unknownBrain: { billing: 'metered', pacedBy: 'active-pool' },
  heartbeatStaleMin: 20,
  assignable: [{ body: 'hand', familyPrefix: null }],
};
const child = (id: string, over: Partial<RegistryFacts> = {}): RegistryFacts => ({
  id, kind: 'pane-agent', host: null, owner: 'sess-1', parent: 'turn-9',
  capabilitiesJson: '{"parentSeat":"HAND-T7"}', actualState: 'working', updatedAt: '2026-12-03T09:55:00.000Z', ...over,
});
const hand = { seat: 'HAND-T7', home: 'DSP', state: 'idle' as const };

describe('liveChildrenOf', () => {
  test('counts live children by parentSeat, case-insensitive', () => {
    const w = liveChildrenOf([child('a'), child('b'), child('c')], ['hand-t7'], { nowMs: NOW, staleMin: 20 });
    expect(w).toEqual({ waitingOn: 3, childIds: ['a', 'b', 'c'] });
  });
  test('ended and stale children do not hold the parent', () => {
    const rows = [child('a', { actualState: 'done' }), child('b', { actualState: 'failed' }),
      child('c', { updatedAt: '2026-12-03T09:39:00.000Z' }), child('d')];
    expect(liveChildrenOf(rows, ['HAND-T7'], { nowMs: NOW, staleMin: 20 })).toEqual({ waitingOn: 1, childIds: ['d'] });
  });
  test('matches a parent id too · another seat’s children are not mine', () => {
    const rows = [child('a', { capabilitiesJson: null, parent: 'worker-p7' }), child('b', { capabilitiesJson: '{"parentSeat":"HAND-T8"}' })];
    expect(liveChildrenOf(rows, ['HAND-T7', 'worker-p7'], { nowMs: NOW, staleMin: 20 }).childIds).toEqual(['a']);
  });
  test('childIdsOf lists ended children too (task id recovery after restart)', () => {
    expect(childIdsOf([child('a', { actualState: 'done' }), child('b')], ['HAND-T7'])).toEqual(['a', 'b']);
  });
  test('line names the count', () => {
    expect(waitingOnLine({ waitingOn: 3, childIds: ['a', 'b', 'c'] }).startsWith('continue · waiting on 3 subagents (a, b, c)')).toBe(true);
  });
});

describe('profile — a hand waiting on children is working, not idle', () => {
  test('idle hand with 3 live children → working · waitingOn 3 · not in the idle set', () => {
    const profiles = workerProfiles({ hands: [hand], registry: [child('a'), child('b'), child('c')], policy, now: NOW });
    const h = profiles.find((p) => p.id === 'HAND-T7')!;
    expect(h.state).toBe('working');
    expect(h.waitingOn).toBe(3);
    expect(idleWorkers(profiles, policy).map((p) => p.id)).toEqual([]);
  });
  test('children ended → idle again', () => {
    const profiles = workerProfiles({ hands: [hand], registry: [child('a', { actualState: 'done' })], policy, now: NOW });
    expect(idleWorkers(profiles, policy).map((p) => p.id)).toEqual(['HAND-T7']);
  });
  test('no policy → no hold (no heartbeat clock)', () => {
    const profiles = workerProfiles({ hands: [hand], registry: [child('a')], policy: null, now: NOW });
    expect(profiles.find((p) => p.id === 'HAND-T7')!.state).toBe('idle');
  });
});
