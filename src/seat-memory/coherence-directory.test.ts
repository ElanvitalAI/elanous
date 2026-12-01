import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import {
  directorySnapshot,
  invalidateCard,
  listActorHolds,
  loadMemoryCoherencePolicy,
  openMemoryCoherenceDirectory,
  parseMemoryCoherencePolicy,
  pendingInvalidationsForActor,
  refreshActorOnTurn,
  registerCardHold,
  releaseActorHolds,
  type BackInvalidationNotice,
} from './coherence-directory.js';

const REPO = resolve(import.meta.dir, '../..');
const tempRoots: string[] = [];
afterEach(() => {
  for (const r of tempRoots.splice(0)) rmSync(r, { recursive: true, force: true });
});

const utc = (hour: number, mm: number): Date => new Date(Date.UTC(2026, 11, 1, hour, mm, 0));

describe('MEMORY-COHERENCE-DIRECTORY — CXL 3.0 Back-Invalidate & reduced MESI (shared/invalid)', () => {
  test('loads canonical YAML policy and fails closed on invalid or broadcast-enabled configs', () => {
    const policy = loadMemoryCoherencePolicy(REPO);
    expect(policy.version).toBe(1);
    expect(policy.states).toEqual(['shared', 'invalid']);
    expect(policy.broadcastAllowed).toBe(false);

    expect(() => parseMemoryCoherencePolicy('version: 2\n')).toThrow('version must be 1');
    expect(() => parseMemoryCoherencePolicy('version: 1\ndirectory:\n  states: [shared, invalid]\n  broadcast_allowed: true\n  stale_session_ttl_h: 24\n  busy_timeout_ms: 5000\n')).toThrow('broadcast_allowed must be false');
  });

  test('1 card replaced -> 3 holding sessions invalidated (3), 2 non-holding sessions untouched (0), next turn adopts fresh version, survives restart', () => {
    const policy = loadMemoryCoherencePolicy(REPO);
    const stateRoot = mkdtempSync(resolve(tmpdir(), 'coherence-dir-'));
    tempRoots.push(stateRoot);

    const db = openMemoryCoherenceDirectory(stateRoot, policy);
    const pushed: BackInvalidationNotice[] = [];
    try {
      // 3 sessions hold card-alpha v1; 2 other sessions hold only card-beta v1.
      for (const actorId of ['session-1', 'session-2', 'session-3']) {
        registerCardHold(db, { actorId, cardId: 'card-alpha', version: 1, now: utc(9, 0) });
      }
      for (const actorId of ['session-4', 'session-5']) {
        registerCardHold(db, { actorId, cardId: 'card-beta', version: 1, now: utc(9, 0) });
      }

      // Replace card-alpha -> card-alpha-v2.
      const inv = invalidateCard(db, {
        cardId: 'card-alpha',
        newVersion: 2,
        supersededBy: 'card-alpha-v2',
        reason: 'directive superseded',
        now: utc(9, 10),
        push: (notice) => pushed.push(notice),
      });

      expect(inv.broadcastCount).toBe(0);
      expect(inv.invalidatedActors).toEqual(['session-1', 'session-2', 'session-3']);
      expect(inv.notices).toHaveLength(3);
      expect(pushed.map((n) => n.actorId)).toEqual(['session-1', 'session-2', 'session-3']);

      // Non-holding sessions received 0 invalidations and stay shared on card-beta.
      expect(pendingInvalidationsForActor(db, 'session-4')).toEqual([]);
      expect(pendingInvalidationsForActor(db, 'session-5')).toEqual([]);
      expect(listActorHolds(db, 'session-4')[0]?.state).toBe('shared');
      expect(listActorHolds(db, 'session-1')[0]?.state).toBe('invalid');
    } finally {
      db.close();
    }

    // Reopen directory (simulating Nexus / process restart): durable back-invalidations survive intact!
    const reopened = openMemoryCoherenceDirectory(stateRoot, policy);
    try {
      const snap = directorySnapshot(reopened);
      expect(snap.pendingInvalidations).toHaveLength(3);
      expect(snap.cards.find((c) => c.cardId === 'card-alpha')?.state).toBe('invalid');

      // On next turn, each invalidated session refreshes and adopts card-alpha-v2 (version 2) in shared state.
      for (const actorId of ['session-1', 'session-2', 'session-3']) {
        const ref = refreshActorOnTurn(reopened, {
          actorId,
          resolveCard: (_oldId, sup) => ({
            cardId: sup ?? 'card-alpha-v2',
            version: 2,
            body: 'Fresh replacement directive v2',
          }),
          now: utc(9, 15),
        });
        expect(ref.consumedCount).toBe(1);
        expect(ref.refreshed).toEqual([
          {
            previousCardId: 'card-alpha',
            activeCardId: 'card-alpha-v2',
            fromVersion: 1,
            toVersion: 2,
            body: 'Fresh replacement directive v2',
          },
        ]);
        expect(ref.activeHolds).toEqual([
          {
            actorId,
            cardId: 'card-alpha-v2',
            heldVersion: 2,
            state: 'shared',
            updatedAt: utc(9, 15).toISOString(),
          },
        ]);
        expect(pendingInvalidationsForActor(reopened, actorId)).toEqual([]);
      }

      // Non-holding sessions refresh with 0 work and retain card-beta untouched.
      const nonHolderRefresh = refreshActorOnTurn(reopened, {
        actorId: 'session-4',
        resolveCard: () => null,
        now: utc(9, 16),
      });
      expect(nonHolderRefresh.consumedCount).toBe(0);
      expect(nonHolderRefresh.refreshed).toEqual([]);
      expect(nonHolderRefresh.activeHolds[0]?.cardId).toBe('card-beta');

      // Clean session exit releases holds.
      expect(releaseActorHolds(reopened, 'session-5')).toBe(1);
      expect(listActorHolds(reopened, 'session-5')).toEqual([]);
    } finally {
      reopened.close();
    }
  });
});
