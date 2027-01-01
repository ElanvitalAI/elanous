import { expect, test } from 'bun:test';
import { memFloorGb, parseLandChecksPolicy, reserveGbFor, reserveKindOf, slotVerdict, type LandChecksPolicy } from './land-checks-remote.js';

// literal copy of the graphs/policies/land-checks-remote.yaml slots (independent of the product file)
const slots: NonNullable<LandChecksPolicy['slots']> = { memReserveGb: 16, memReserveGateSpotGb: 8, memGb: { tsc: 9, isolation: 3 } };
const probe = (totalGb: number, availGb: number): string => `${Math.round(totalGb * 1048576)}\n${Math.round(availGb * 1048576)}\n0\n0`;

test('host kind comes from resource facts: preemptible without hand = gate-spot · with hand = hand-spot · else permanent', () => {
  expect(reserveKindOf({ preemptible: true, roles: ['gate', 'test'] })).toBe('gate-spot');
  expect(reserveKindOf({ preemptible: true, roles: ['gate', 'hand'] })).toBe('hand-spot');
  expect(reserveKindOf({ roles: ['gate', 'hand'] })).toBe('permanent');
  expect(reserveKindOf(undefined)).toBe('permanent');
});

test('gate-only spot at 24.5 GB available takes one tsc when it is larger than 32 GB · hand-role spot keeps the 16 GB reserve', () => {
  expect([reserveGbFor(slots, 'gate-spot'), reserveGbFor(slots, 'hand-spot'), reserveGbFor(slots, 'permanent')]).toEqual([8, 16, 16]);
  expect([memFloorGb('tsc', slots, 'gate-spot'), memFloorGb('tsc', slots, 'hand-spot'), memFloorGb('tsc', slots)]).toEqual([17, 25, 25]);
  expect(slotVerdict('tsc', probe(31, 24.5), slots, 'gate-spot')).toEqual({ ok: false, why: 'mem total 31 GB, a type check needs a server above 32 GB', cap: 0, running: 0 });
  expect(slotVerdict('isolation', probe(31, 24.5), slots, 'gate-spot').ok).toBe(true);
  const gate = slotVerdict('tsc', probe(61, 24.5), slots, 'gate-spot');
  expect(gate).toEqual({ ok: true, why: 'slot 1/5', cap: 5, running: 0 });
  const hand = slotVerdict('tsc', probe(61, 24.5), slots, 'hand-spot');
  expect(hand.ok).toBe(false);
  expect(hand.why).toBe('mem available 25 GB < 9 + 16 reserve');
  expect(slotVerdict('tsc', probe(61, 24.5), slots).ok).toBe(false);
  expect(slotVerdict('tsc', probe(16, 14), slots, 'gate-spot')).toMatchObject({ ok: false, cap: 0 });
});

test('policy parse: the gate-spot reserve is optional and never above the full reserve', () => {
  const doc = (extra: string): string => `schema: 1
ssh_connect_timeout_sec: 10
copy_timeout_sec: 60
timeout_sec: { tsc: 600, isolation: 900 }
slots:
  mem_reserve_gb: 16
${extra}
  mem_gb: { tsc: 9, isolation: 3 }
land_remote:
  source_dirs: [source/elanous-agent]
`;
  expect(parseLandChecksPolicy(doc('  mem_reserve_gate_spot_gb: 8')).slots?.memReserveGateSpotGb).toBe(8);
  expect(parseLandChecksPolicy(doc('')).slots?.memReserveGateSpotGb).toBeUndefined();
  expect(() => parseLandChecksPolicy(doc('  mem_reserve_gate_spot_gb: 20'))).toThrow('invalid slots.mem_reserve_gate_spot_gb');
  expect(reserveGbFor({ memReserveGb: 16, memGb: { tsc: 9, isolation: 3 } }, 'gate-spot')).toBe(16);
});
