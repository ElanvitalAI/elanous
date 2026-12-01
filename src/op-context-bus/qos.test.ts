import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { busDigest, busPost, readBus, type BusItem } from './bus.js';
import {
  coalesceNotifications,
  defaultBusQosPolicyPath,
  isBusInterrupt,
  isBusMasked,
  loadBusQosPolicy,
  parseBusQosPolicy,
  planQosDigest,
  qosLaneOf,
  resetBusQosPolicyCache,
  tryLoadBusQosPolicy,
} from './qos.js';
import { busWakeKind, seatBusDigest } from './seat-turn.js';
import { runSimWorlds } from '../ux-sim/sim-world/kernel.js';

const dirs: string[] = [];
afterEach(() => {
  resetBusQosPolicyCache();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const makeRoot = (prefix = 'bus-qos-'): string => {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
};
const T0 = Date.parse('2026-12-01T00:00:00Z');

describe('BUS-QOS-LANES YAML policy & validation', () => {
  test('loads the shipped 3-lane YAML routing table with disjoint types, interrupt markers, coalescing and mask', () => {
    const policy = loadBusQosPolicy(defaultBusQosPolicyPath());
    expect(policy.lanes.map((l) => l.id)).toEqual(['high', 'medium', 'low']);
    expect(policy.lanes.map((l) => l.priority)).toEqual([0, 1, 2]);
    expect(policy.lanes.map((l) => l.maxItems)).toEqual([5, 5, 3]);
    expect(policy.lanes[0]!.types).toEqual(['ceo-request', 'decision']);
    expect(policy.lanes[1]!.types).toEqual(['commitment', 'handoff', 'consult']);
    expect(policy.lanes[2]!.types).toEqual(['status', 'opinion', 'rollup']);
    expect(policy.interrupt.markers).toContain('✋');
    expect(policy.interrupt.bypassMask).toBe(true);
    expect(policy.coalesce.enabled).toBe(true);
  });

  test('YAML read failure and malformed YAML fail loudly and busDigest fails open', () => {
    const r = makeRoot();
    const missing = tryLoadBusQosPolicy(join(r, 'missing.yaml'));
    expect(missing.ok).toBe(false);

    const badPath = join(r, 'bad.yaml');
    writeFileSync(badPath, 'version: 1\nqos:\n  lanes:\n    - id: a\n      priority: 0\n      max_items: 2\n      types: [decision]\n    - id: b\n      priority: 1\n      max_items: 2\n      types: [decision]\n', 'utf8');
    expect(() => parseBusQosPolicy(readFileSync(badPath, 'utf8'))).toThrow('duplicate type');
    expect(tryLoadBusQosPolicy(badPath).ok).toBe(false);

    busPost(r, { type: 'decision', from: 'OP', body: 'cut now' }, { now: T0 });
    expect(busDigest(r, { forSeat: 'OP', policyPath: badPath })).toBe('');
    expect(() => busDigest(r, { forSeat: 'OP', policyPath: badPath, strictPolicy: true })).toThrow();
    expect(seatBusDigest(r, { seat: 'OP', now: T0 + 1000, policyPath: badPath }).text).toBeNull();
  });
});

describe('BUS-QOS-LANES priority, coalescing, interrupt & mask (seeds 1..5)', () => {
  test('100 status + 1 decision across seeds 1..5: decision always comes first inside cap and same-shape alerts coalesce N->1', () => {
    const policy = loadBusQosPolicy();
    for (const seed of [1, 2, 3, 4, 5]) {
      const r = makeRoot();
      const decisionAt = (seed * 19) % 100;
      const sameN = 10 + seed;
      for (let i = 0; i < 100; i += 1) {
        if (i === decisionAt) {
          busPost(r, { type: 'decision', from: 'OP', body: `DECISION_SEED_${seed}`, refs: ['seat:OP'] }, { now: T0 + i * 1000, maxLines: 500 });
        }
        const body = i >= 100 - sameN ? `SAME_STATUS_SEED_${seed}` : `status-${i}-seed-${seed}`;
        busPost(r, { type: 'status', from: 'HAND-1', body }, { now: T0 + i * 1000 + 100, maxLines: 500 });
      }
      const plan = planQosDigest(readBus(r), policy);
      expect(plan.entries[0]?.item.type).toBe('decision');
      expect(plan.entries[0]?.item.body).toBe(`DECISION_SEED_${seed}`);
      expect(plan.shownByLane.low).toBe(3);
      const coalesced = plan.entries.find((e) => e.item.body === `SAME_STATUS_SEED_${seed}`);
      expect(coalesced?.count).toBe(sameN);

      const digest = busDigest(r, { forSeat: 'OP', maxChars: 1200, policy });
      expect(digest.split('\n')[1]).toContain(`DECISION_SEED_${seed}`);
      expect(digest).toContain(`(×${sameN})`);
    }
  });

  test('concurrent same-shape notifications coalesce to 1 entry with exact count', async () => {
    const r = makeRoot();
    const policy = loadBusQosPolicy();
    await Promise.all(
      Array.from({ length: 12 }, (_, idx) => Promise.resolve().then(() =>
        busPost(r, { type: 'status', from: 'WATCHER', body: 'disk pressure high' }, { now: T0 + idx }),
      )),
    );
    const items = readBus(r);
    expect(items).toHaveLength(12);
    const merged = coalesceNotifications(items, policy);
    expect(merged).toHaveLength(1);
    expect(merged[0]?.count).toBe(12);
    expect(merged[0]?.mergedIds).toHaveLength(12);
    expect(busDigest(r, { forSeat: 'OP', policy })).toContain('disk pressure high (×12)');
  });

  test('mask suppresses low-lane notifications while ✋ interrupt bypasses mask, sorts first, and wakes urgently', () => {
    const r = makeRoot();
    const policyPath = join(r, 'masked.yaml');
    writeFileSync(policyPath, [
      'version: 1',
      'digest:',
      '  own_max_chars: 2400',
      '  other_max_chars: 1600',
      'qos:',
      '  lanes:',
      '    - id: high',
      '      priority: 0',
      '      max_items: 5',
      '      types: [ceo-request, decision]',
      '    - id: medium',
      '      priority: 1',
      '      max_items: 5',
      '      types: [commitment, handoff, consult]',
      '    - id: low',
      '      priority: 2',
      '      max_items: 3',
      '      types: [status, opinion, rollup]',
      '  interrupt:',
      '    markers: ["✋", "prio:P0", "urgent"]',
      '    bypass_mask: true',
      '  coalesce:',
      '    enabled: true',
      '    types: [status, opinion, rollup]',
      '  mask:',
      '    masked_lanes: [low]',
      '    masked_types: []',
      '',
    ].join('\n'), 'utf8');

    for (let i = 0; i < 5; i += 1) {
      busPost(r, { type: 'status', from: 'HAND-2', body: 'routine heartbeat' }, { now: T0 + i * 100 });
    }
    busPost(r, { type: 'status', from: 'HAND-2', body: '✋ blocked on approval', refs: ['seat:OP'] }, { now: T0 + 1000 });
    busPost(r, { type: 'decision', from: 'OP', body: 'ship release', refs: ['seat:OP'] }, { now: T0 + 2000 });

    const policy = loadBusQosPolicy(policyPath);
    const items = readBus(r);
    const interruptItem = items.find((i) => i.body.includes('✋'))!;
    const normalStatus = items.find((i) => i.body === 'routine heartbeat')!;

    expect(qosLaneOf(normalStatus, policy).id).toBe('low');
    expect(isBusMasked(normalStatus, policy)).toBe(true);
    expect(isBusInterrupt(interruptItem, policy)).toBe(true);
    expect(isBusMasked(interruptItem, policy)).toBe(false);
    expect(busWakeKind(interruptItem, 'OP')).toBe('urgent');

    const beforeRestart = busDigest(r, { forSeat: 'OP', policyPath });
    expect(beforeRestart.split('\n')[1]).toContain('✋ blocked on approval');
    expect(beforeRestart).toContain('ship release');
    expect(beforeRestart).not.toContain('routine heartbeat');
    expect(beforeRestart).toContain('… masked 5');

    // Restart re-apply: clear cache and re-read identical YAML
    resetBusQosPolicyCache();
    const afterRestart = busDigest(r, { forSeat: 'OP', policyPath });
    expect(afterRestart).toBe(beforeRestart);
  });

  test('seatBusDigest orders high-lane decision before medium-lane commitment and coalesces reference alerts', () => {
    const r = makeRoot();
    const policy = loadBusQosPolicy();
    busPost(r, { type: 'decision', from: 'CLAUDE-OP', body: 'DECISION_FIRST', refs: ['seat:OP'] }, { now: T0 });
    busPost(r, { type: 'commitment', from: 'CLAUDE-OP', body: 'COMMIT_SECOND', owner: 'OP', due: '12:00', doneWhen: 'green' }, { now: T0 + 1000 });
    for (let i = 0; i < 6; i += 1) {
      busPost(r, { type: 'status', from: 'HAND-9', body: 'same status ping' }, { now: T0 + 2000 + i * 10 });
    }
    const d = seatBusDigest(r, { seat: 'OP', now: T0 + 5000, policy });
    const text = d.text!;
    expect(text.indexOf('DECISION_FIRST')).toBeLessThan(text.indexOf('COMMIT_SECOND'));
    expect(text).toContain('same status ping (×6)');
  });

  test('edge cases: empty input and large input (300 items) respect bounds and keep high-lane items', () => {
    const policy = loadBusQosPolicy();
    const emptyPlan = planQosDigest([] as BusItem[], policy);
    expect(emptyPlan.entries).toEqual([]);
    expect(emptyPlan.totalInput).toBe(0);

    const r = makeRoot();
    busPost(r, { type: 'decision', from: 'OP', body: 'KEEP_HIGH_DECISION', refs: ['seat:OP'] }, { now: T0, maxLines: 600 });
    for (let i = 0; i < 300; i += 1) {
      busPost(r, { type: 'opinion', from: 'HAND-X', body: `bulk-note-${i}-${'a'.repeat(50)}` }, { now: T0 + 100 + i, maxLines: 600 });
    }
    const maxChars = 1200;
    const bounded = busDigest(r, { forSeat: 'OP', maxChars, policy });
    expect(bounded.length <= maxChars).toBe(true);
    expect(bounded).toContain('KEEP_HIGH_DECISION');
  });
});

test('sim-world OP-BUS-QOS-LANES passes for seeds 1..5 across --engine both', async () => {
  const stateRoot = makeRoot('sim-bus-qos-');
  for (const seed of [1, 2, 3, 4, 5]) {
    const summary = await runSimWorlds({
      worldId: 'op-channel',
      seed,
      engine: 'both',
      only: 'OP-BUS-QOS-LANES',
      expectBaseFile: null,
      stateRoot,
      runId: `bus-qos-seed-${seed}`,
      isolate: 'inline',
    });
    expect(summary.ok).toBe(true);
    expect(summary.scenarios.map((row) => `${row.scenario}@${row.engine}:${row.verdict}`)).toEqual([
      'OP-BUS-QOS-LANES@legacy:pass',
      'OP-BUS-QOS-LANES@graph:pass',
    ]);
    for (const engine of ['legacy', 'graph'] as const) {
      const eventsLog = readFileSync(
        join(stateRoot, 'sim-world', `bus-qos-seed-${seed}`, `OP-BUS-QOS-LANES@${engine}`, 'events.jsonl'),
        'utf8',
      );
      expect(eventsLog).toContain('bus-qos:lanes-s5');
      expect(eventsLog).toContain('"floodFirstType":"decision"');
      expect(eventsLog).toContain('"interruptFirst":true');
      expect(eventsLog).toContain('"restartIdentical":true');
    }
  }
}, 30_000); // Source: device.test.ts inline sim-world budget for loaded gate host.
