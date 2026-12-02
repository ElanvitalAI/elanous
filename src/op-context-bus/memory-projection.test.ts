import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { ackCursor, busAck, busPost, readAcks, readBus, type BusItem } from './bus.js';
import {
  diffProjectionSince,
  isCardValidAt,
  loadBusMemoryProjectionPolicy,
  parseBusMemoryProjectionPolicy,
  projectBusMemory,
} from './memory-projection.js';
import { buildSeatDigest } from './seat-turn.js';

const REPO = resolve(import.meta.dir, '../..');
const tempRoots: string[] = [];
afterEach(() => {
  for (const r of tempRoots.splice(0)) rmSync(r, { recursive: true, force: true });
});

const utcIso = (hour: number, mm: number): string => new Date(Date.UTC(2026, 11, 1, hour, mm, 0)).toISOString();

function item(overrides: Partial<BusItem> & Pick<BusItem, 'id' | 'at' | 'type' | 'from' | 'body'>): BusItem {
  return {
    refs: [],
    alsoFrom: [],
    ...overrides,
  };
}

describe('BUS-EVENT-SOURCED-MEMORY — YAML projection, byte-identical replay, bi-temporal valid_to & seat digest delta', () => {
  test('loads canonical YAML projection policy and rejects malformed packs fail-closed', () => {
    const policy = loadBusMemoryProjectionPolicy(REPO);
    expect(policy.version).toBe(1);
    expect(policy.rules.decision?.cardKind).toBe('directive');
    expect(policy.rules.commitment?.cardKind).toBe('commitment');
    expect(policy.rules.commitment?.trackCommitment).toBe(true);
    expect(policy.rules.handoff?.cardKind).toBe('seat-fact');
    expect(policy.replacement.refPrefixes).toEqual(['supersedes:', 'replaces:']);

    expect(() => parseBusMemoryProjectionPolicy('version: 2\n')).toThrow('version must be 1');
    expect(() => parseBusMemoryProjectionPolicy('version: 1\nrules: {}\n')).toThrow('rules map is empty');
  });

  test('synthetic 3 decisions + 1 replacement + 2 commitments -> 4 directive cards (3 active + 1 invalidated valid_to) + 2 tracked commitments, byte-identical on replay', () => {
    const policy = loadBusMemoryProjectionPolicy(REPO);
    const stream: BusItem[] = [
      item({ id: 'b-001', at: utcIso(9, 0), type: 'decision', from: 'OP', owner: 'OP', body: 'Decision 1: initial lane policy' }),
      item({ id: 'b-002', at: utcIso(9, 10), type: 'decision', from: 'OP', owner: 'TC', body: 'Decision 2: shared kit boundary' }),
      item({ id: 'b-003', at: utcIso(9, 20), type: 'decision', from: 'OP', owner: 'UX', body: 'Decision 3: compact status bar' }),
      item({ id: 'b-004', at: utcIso(9, 30), type: 'decision', from: 'OP', owner: 'OP', refs: ['supersedes:b-001'], body: 'Replacement 1: updated lane policy supersedes b-001' }),
      item({ id: 'b-005', at: utcIso(9, 40), type: 'commitment', from: 'OP', owner: 'TC', due: utcIso(18, 0), doneWhen: 'receipt attached', body: 'Commitment 1: ship kit parity' }),
      item({ id: 'b-006', at: utcIso(9, 50), type: 'commitment', from: 'OP', owner: 'UX', due: utcIso(19, 0), doneWhen: 'sim green', body: 'Commitment 2: verify panel focus' }),
    ];

    const first = projectBusMemory(stream, policy, { asOf: utcIso(10, 0) });
    // Replay with shuffled input order must be byte-for-byte identical.
    const replayed = projectBusMemory([...stream].reverse(), policy, { asOf: utcIso(10, 0) });
    expect(replayed.canonicalJson).toBe(first.canonicalJson);
    expect(replayed.sha256).toBe(first.sha256);

    // 4 directive cards total (3 decisions + 1 replacement), 1 invalidated with valid_to = b-004.at, 2 active tracked commitments.
    expect(first.directiveCards).toHaveLength(4);
    expect(first.invalidatedCards).toHaveLength(1);
    expect(first.commitments).toHaveLength(2);

    const invalidated = first.invalidatedCards[0]!;
    expect(invalidated.eventId).toBe('b-001');
    expect(invalidated.supersededBy).toBe('b-004');
    expect(invalidated.validTo).toBe(utcIso(9, 30));
    expect(invalidated.pinned).toBe(false);

    // Bi-temporal query: valid at 09:15 (before replacement), invalid at 09:30 (at replacement).
    expect(isCardValidAt(invalidated, utcIso(9, 15))).toBe(true);
    expect(isCardValidAt(invalidated, utcIso(9, 30))).toBe(false);

    // Also verify the 3-decisions-including-1-replacement + 2-commitments shape: 4 active cards, 1 invalidated, 2 commitments.
    const fiveEventStream: BusItem[] = [
      item({ id: 'b-101', at: utcIso(10, 0), type: 'decision', from: 'OP', owner: 'OP', body: 'Decision A' }),
      item({ id: 'b-102', at: utcIso(10, 10), type: 'decision', from: 'OP', owner: 'TC', body: 'Decision B' }),
      item({ id: 'b-103', at: utcIso(10, 20), type: 'decision', from: 'OP', owner: 'OP', refs: ['supersedes:b-101'], body: 'Decision C replaces A' }),
      item({ id: 'b-104', at: utcIso(10, 30), type: 'commitment', from: 'OP', owner: 'TC', body: 'Commitment X' }),
      item({ id: 'b-105', at: utcIso(10, 40), type: 'commitment', from: 'OP', owner: 'UX', body: 'Commitment Y' }),
    ];
    const fiveProj = projectBusMemory(fiveEventStream, policy, { asOf: utcIso(11, 0) });
    expect(fiveProj.activeCards).toHaveLength(4);
    expect(fiveProj.invalidatedCards).toHaveLength(1);
    expect(fiveProj.commitments).toHaveLength(2);
  });

  test('arbitrary bus refs and unauthorized senders never invalidate prior cards', () => {
    const policy = loadBusMemoryProjectionPolicy(REPO);
    const stream: BusItem[] = [
      item({ id: 'b-201', at: utcIso(11, 0), type: 'decision', from: 'OP', owner: 'TC', body: 'Authoritative OP decision' }),
      // Arbitrary `bus:b-201` reference (e.g., status/decision citing it) must NOT invalidate.
      item({ id: 'b-202', at: utcIso(11, 5), type: 'decision', from: 'OP', owner: 'TC', refs: ['bus:b-201'], body: 'Follow-up note referencing bus:b-201' }),
      // Unauthorized sender attempting `supersedes:b-201` must be rejected.
      item({ id: 'b-203', at: utcIso(11, 10), type: 'decision', from: 'HAND-99', owner: 'TC', refs: ['supersedes:b-201'], body: 'Unauthorized override attempt' }),
      // Non-replacement event type (`status`) carrying `supersedes:b-201` must NOT invalidate.
      item({ id: 'b-204', at: utcIso(11, 15), type: 'status', from: 'OP', owner: 'TC', refs: ['supersedes:b-201'], body: 'Status line mentioning supersedes' }),
    ];

    const proj = projectBusMemory(stream, policy, { asOf: utcIso(12, 0) });
    expect(proj.invalidatedCards).toEqual([]);
    expect(proj.rejectedInvalidations).toEqual([
      { byEventId: 'b-203', targetId: 'b-201', reason: 'unauthorized-sender:HAND-99' },
    ]);
    const orig = proj.cards.find((c) => c.eventId === 'b-201')!;
    expect(orig.supersededBy).toBeNull();
    expect(isCardValidAt(orig, utcIso(12, 0))).toBe(true);
  });

  test('read/ack does not erase projected memory; seat digest carries only new events + changed projections', () => {
    const policy = loadBusMemoryProjectionPolicy(REPO);
    const stateRoot = mkdtempSync(join(tmpdir(), 'bus-proj-'));
    tempRoots.push(stateRoot);

    const postId = (res: ReturnType<typeof busPost>): string => (res.kind === 'posted' ? res.entry.id : res.id);
    const p1 = postId(busPost(stateRoot, { type: 'decision', from: 'OP', owner: 'TC', body: 'Initial TC directive' }, { now: Date.parse(utcIso(12, 0)) }));
    const p2 = postId(busPost(stateRoot, { type: 'commitment', from: 'OP', owner: 'TC', body: 'Initial TC commitment', due: utcIso(18, 0), doneWhen: 'green' }, { now: Date.parse(utcIso(12, 5)) }));

    // Seat TC reads and acks through p2.
    const itemsAfterTurn1 = readBus(stateRoot);
    const d1 = buildSeatDigest(itemsAfterTurn1, null, {
      seat: 'TC',
      now: Date.parse(utcIso(12, 6)),
      projectionPolicy: policy,
    });
    expect(d1.text).toContain('바뀐 투영:');
    expect(d1.projectionDelta?.added.map((c) => c.eventId)).toEqual([p1, p2]);
    busAck(stateRoot, d1.ackTo!, 'TC');

    // After ack: digest is empty (no unchanged projections re-sent), YET full projection still holds both cards!
    const cursor1 = ackCursor(readAcks(stateRoot), 'TC');
    const dQuiet = buildSeatDigest(itemsAfterTurn1, cursor1, {
      seat: 'TC',
      now: Date.parse(utcIso(12, 7)),
      projectionPolicy: policy,
    });
    expect(dQuiet.text).toBeNull();
    expect(dQuiet.projectionDelta).toEqual({ added: [], invalidated: [] });

    const projAfterAck = projectBusMemory(readBus(stateRoot), policy, { asOf: utcIso(12, 7) });
    expect(projAfterAck.activeCards).toHaveLength(2);

    // Turn 2: OP supersedes p1 with p3. Seat TC's digest shows ONLY p3 (added) + p1 (invalidated), NOT unchanged p2!
    const p3 = postId(busPost(stateRoot, {
      type: 'decision',
      from: 'OP',
      owner: 'TC',
      refs: [`supersedes:${p1}`],
      body: 'Updated TC directive superseding initial',
    }, { now: Date.parse(utcIso(12, 10)) }));
    const itemsAfterTurn2 = readBus(stateRoot);
    const delta2 = diffProjectionSince(itemsAfterTurn2, cursor1, policy, 'TC', { asOf: utcIso(12, 11) });
    expect(delta2.added.map((c) => c.eventId)).toEqual([p3]);
    expect(delta2.invalidated.map((c) => c.eventId)).toEqual([p1]);

    const d2 = buildSeatDigest(itemsAfterTurn2, cursor1, {
      seat: 'TC',
      now: Date.parse(utcIso(12, 11)),
      projectionPolicy: policy,
    });
    expect(d2.text).toContain('바뀐 투영:');
    expect(d2.text).toContain(`+ proj-${p3}`);
    expect(d2.text).toContain(`✕ proj-${p1}`);
    expect(d2.text).not.toContain(`proj-${p2}`);
  });
});
