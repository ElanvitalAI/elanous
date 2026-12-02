import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  buildActiveDirectivesSystemMessages, buildSeatMemoryIndexSystemMessages,
  resetSeatBootCacheForTest, startSeatBootConversation,
} from '../seat/seat-boot-preamble.js';
import { commonMemoryDir, findGitRepoIdentity, projectMemoryDir } from './memory-store.js';
import {
  deleteSeatMemory, extractLinkedMemoryFiles, markSeatMemorySuperseded, saveSeatMemory,
  seatMemoryDir, seatMemoryLedgerRoot,
} from './seat-memory.js';
import {
  directorySnapshot,
  invalidateCard,
  latestPendingInvalidationId,
  listActorHolds,
  loadMemoryCoherencePolicy,
  openMemoryCoherenceDirectory,
  parseMemoryCoherencePolicy,
  pendingInvalidationsForActor,
  refreshActorOnTurn,
  registerCardHold,
  releaseActorHolds,
  syncActorCardHolds,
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

  test('live session-start index cache: deleting/updating a common card invalidates only holding sessions and keeps non-holders reference-identical', () => {
    resetSeatBootCacheForTest();
    const home = mkdtempSync(resolve(tmpdir(), 'coherence-live-'));
    tempRoots.push(home);
    const memRoot = join(home, 'mem');
    const commonDir = join(memRoot, 'seats', '_common');
    const gateSrc = { origin: 'test.coherence-live', meta: { kind: '교정', scope: 'role', sourceEventId: 'decision:coh-live', reason: 'test' } } as const;
    try {
      saveSeatMemory({ name: 'shared-rule', description: 'shared rule v1', type: 'reference', body: 'shared v1' }, commonDir, undefined, gateSrc);
      saveSeatMemory({ name: 'unrelated-rule', description: 'unrelated rule', type: 'reference', body: 'unrelated' }, commonDir, undefined, gateSrc);

      const mkSeat = (seat: string) => {
        const cwd = join(home, 'elanous-hq', 'seats', seat);
        mkdirSync(cwd, { recursive: true });
        return { cwd, deps: { home, msgPath: join(home, 'msg.db'), seatMemoryRoot: memRoot, env: { ELANOUS_TRACK: seat } as NodeJS.ProcessEnv } };
      };

      // Three sessions load shared-rule from _common; two sessions override shared-rule locally so they hold their own seat copy, not _common:shared-rule.md.
      const h1 = mkSeat('TC');
      const h2 = mkSeat('UX');
      const h3 = mkSeat('OP');
      const nh1 = mkSeat('MK');
      const nh2 = mkSeat('RES');
      saveSeatMemory({ name: 'shared-rule', description: 'local override mk', type: 'reference', body: 'mk local' }, seatMemoryDir('MK', memRoot), 'MK', gateSrc);
      saveSeatMemory({ name: 'shared-rule', description: 'local override res', type: 'reference', body: 'res local' }, seatMemoryDir('RES', memRoot), 'RES', gateSrc);

      const beforeH1 = buildSeatMemoryIndexSystemMessages({ cwd: h1.cwd, sessionId: 's-h1' }, h1.deps);
      const beforeH2 = buildSeatMemoryIndexSystemMessages({ cwd: h2.cwd, sessionId: 's-h2' }, h2.deps);
      const beforeH3 = buildSeatMemoryIndexSystemMessages({ cwd: h3.cwd, sessionId: 's-h3' }, h3.deps);
      const beforeNh1 = buildSeatMemoryIndexSystemMessages({ cwd: nh1.cwd, sessionId: 's-nh1' }, nh1.deps);
      const beforeNh2 = buildSeatMemoryIndexSystemMessages({ cwd: nh2.cwd, sessionId: 's-nh2' }, nh2.deps);
      expect(String(beforeH1[0]?.content)).toContain('shared rule v1');

      // Adding a brand-new card nobody holds leaves all existing caches reference-identical (O4 prefix stability).
      saveSeatMemory({ name: 'brand-new-card', description: 'brand new', type: 'reference', body: 'new' }, commonDir, undefined, gateSrc);
      expect(buildSeatMemoryIndexSystemMessages({ cwd: h1.cwd, sessionId: 's-h1' }, h1.deps)).toBe(beforeH1);

      // Deleting _common/shared-rule invalidates ONLY h1/h2/h3; nh1/nh2 keep exact cached array reference.
      expect(deleteSeatMemory('shared-rule', commonDir).ok).toBe(true);
      const afterH1 = buildSeatMemoryIndexSystemMessages({ cwd: h1.cwd, sessionId: 's-h1' }, h1.deps);
      const afterH2 = buildSeatMemoryIndexSystemMessages({ cwd: h2.cwd, sessionId: 's-h2' }, h2.deps);
      const afterH3 = buildSeatMemoryIndexSystemMessages({ cwd: h3.cwd, sessionId: 's-h3' }, h3.deps);
      expect(String(afterH1[0]?.content)).not.toContain('shared-rule');
      expect(String(afterH2[0]?.content)).not.toContain('shared-rule');
      expect(String(afterH3[0]?.content)).not.toContain('shared-rule');
      expect(buildSeatMemoryIndexSystemMessages({ cwd: nh1.cwd, sessionId: 's-nh1' }, nh1.deps)).toBe(beforeNh1);
      expect(buildSeatMemoryIndexSystemMessages({ cwd: nh2.cwd, sessionId: 's-nh2' }, nh2.deps)).toBe(beforeNh2);

      // Updating _common/unrelated-rule invalidates holders on next turn and surfaces updated description.
      saveSeatMemory({ name: 'unrelated-rule', description: 'unrelated rule v2', type: 'reference', body: 'unrelated v2' }, commonDir, undefined, gateSrc);
      const updatedH1 = buildSeatMemoryIndexSystemMessages({ cwd: h1.cwd, sessionId: 's-h1' }, h1.deps);
      expect(String(updatedH1[0]?.content)).toContain('unrelated rule v2');

      // markSeatMemorySuperseded invalidates active holders holding that card.
      saveSeatMemory({ name: 'old-directive', description: 'old v1', type: 'feedback', body: 'old body' }, seatMemoryDir('TC', memRoot), 'TC', gateSrc);
      startSeatBootConversation({ reason: 'session-new' });
      const withOld = buildSeatMemoryIndexSystemMessages({ cwd: h1.cwd, sessionId: 's-h1-sup' }, h1.deps);
      expect(withOld.map((m) => m.content).join('\n')).toContain('old-directive');
      expect(markSeatMemorySuperseded('old-directive', 'new-directive', seatMemoryDir('TC', memRoot)).ok).toBe(true);
      const afterSuperseded = buildSeatMemoryIndexSystemMessages({ cwd: h1.cwd, sessionId: 's-h1-sup' }, h1.deps);
      expect(afterSuperseded.map((m) => m.content).join('\n')).not.toContain('old-directive');
    } finally {
      resetSeatBootCacheForTest();
    }
  });

  test('propagates _common invalidations to project-personal scope and respects fences + session reset', () => {
    const home = mkdtempSync(resolve(tmpdir(), 'coherence-pp-'));
    tempRoots.push(home);
    const baseRoot = join(home, 'mem-base');
    const commonDir = commonMemoryDir(baseRoot);
    const fakeRepo = join(home, 'repo-a');
    mkdirSync(join(fakeRepo, '.git'), { recursive: true });
    const repo = findGitRepoIdentity(fakeRepo)!;
    const ppDir = join(projectMemoryDir(repo, baseRoot), 'personal', 'H1');
    expect(seatMemoryLedgerRoot(ppDir)).toBe(baseRoot);
    expect(extractLinkedMemoryFiles('- [a](a.md) · [b](b.md)')).toEqual(['a.md', 'b.md']);

    const gateSrc = { origin: 'test.coherence-pp', meta: { kind: '교정', scope: 'role', sourceEventId: 'decision:coh-pp', reason: 'test' } } as const;
    saveSeatMemory({ name: 'common-rule', description: 'v1 rule', type: 'reference', body: 'shared body' }, commonDir, undefined, gateSrc);
    const seatCwd = join(fakeRepo, 'seats', 'H1');
    mkdirSync(seatCwd, { recursive: true });
    const deps = {
      home,
      msgPath: join(home, 'msg.db'),
      seatMemoryRoot: baseRoot,
      env: { ELANOUS_TRACK: 'H1', ELANOUS_MEMORY_STORE_SCOPE: 'project-personal' } as NodeJS.ProcessEnv,
    };

    resetSeatBootCacheForTest();
    try {
      const m1 = buildSeatMemoryIndexSystemMessages({ cwd: seatCwd }, deps);
      expect(String(m1[0]?.content)).toContain('v1 rule');

      saveSeatMemory({ name: 'common-rule', description: 'v2 rule', type: 'reference', body: 'shared body v2' }, commonDir, undefined, gateSrc);
      const m2 = buildSeatMemoryIndexSystemMessages({ cwd: seatCwd }, deps);
      expect(String(m2[0]?.content)).toContain('v2 rule');

      // /session new releases active holds for the prior conversation.
      startSeatBootConversation({ reason: 'session-new' });
      const db = openMemoryCoherenceDirectory(baseRoot, loadMemoryCoherencePolicy(REPO));
      try {
        expect(directorySnapshot(db).holders.length).toBe(0);

        // upToInvalidationId preserves concurrent invalidations recorded after the read fence.
        syncActorCardHolds(db, { actorId: 'a1', cardIds: ['c1', 'c2'] });
        const inv1 = invalidateCard(db, { cardId: 'c1', reason: 'r1' });
        const fence = latestPendingInvalidationId(db, 'a1');
        expect(fence).toBe(inv1.notices[0]!.id);
        const inv2 = invalidateCard(db, { cardId: 'c2', reason: 'r2' });
        syncActorCardHolds(db, { actorId: 'a1', cardIds: ['c1', 'c2'], upToInvalidationId: fence });
        const remaining = pendingInvalidationsForActor(db, 'a1');
        expect(remaining.map((n) => n.id)).toEqual([inv2.notices[0]!.id]);
      } finally {
        db.close();
      }
    } finally {
      resetSeatBootCacheForTest();
    }
  });

  test('detects render-to-register races, recovers from transient sync failures, and preserves directives identity', () => {
    const home = mkdtempSync(resolve(tmpdir(), 'coherence-race-'));
    tempRoots.push(home);
    const memRoot = join(home, 'mem-race');
    const commonDir = commonMemoryDir(memRoot);
    const dirDb = join(home, 'directives.sqlite');
    const seatCwd = join(home, 'elanous-hq', 'seats', 'OP');
    mkdirSync(seatCwd, { recursive: true });
    const gateSrc = { origin: 'test.coherence-race', meta: { kind: '교정', scope: 'role', sourceEventId: 'decision:coh-race', reason: 'test' } } as const;

    saveSeatMemory({ name: 'race-rule', description: 'v1 race', type: 'reference', body: 'race v1' }, commonDir, undefined, gateSrc);
    saveSeatMemory({ name: 'own-rule', description: 'own v1', type: 'reference', body: 'own v1' }, seatMemoryDir('OP', memRoot), 'OP', gateSrc);

    resetSeatBootCacheForTest();
    try {
      // Case 1: Concurrent write between rendering MEMORY.md and syncing holds triggers re-render on attempt 0 -> fresh v2 on turn 1.
      let mutated = false;
      const raceDeps = {
        home,
        msgPath: join(home, 'msg.db'),
        seatMemoryRoot: memRoot,
        directivesDbPath: dirDb,
        env: { ELANOUS_TRACK: 'OP' } as NodeJS.ProcessEnv,
        onCoherenceSync: ({ attempt }: { attempt: number }) => {
          if (!mutated && attempt === 0) {
            mutated = true;
            saveSeatMemory({ name: 'race-rule', description: 'v2 race', type: 'reference', body: 'race v2' }, commonDir, undefined, gateSrc);
          }
        },
      };
      const turn1 = buildSeatMemoryIndexSystemMessages({ cwd: seatCwd, sessionId: 's-race' }, raceDeps);
      expect(String(turn1[0]?.content)).toContain('v2 race');
      const dirsBefore = buildActiveDirectivesSystemMessages({ cwd: seatCwd, sessionId: 's-race' }, raceDeps);

      // Subsequent invalidation refreshes memoryIndex ONLY and preserves directives array reference identity.
      saveSeatMemory({ name: 'race-rule', description: 'v3 race', type: 'reference', body: 'race v3' }, commonDir, undefined, gateSrc);
      const turn2 = buildSeatMemoryIndexSystemMessages({ cwd: seatCwd, sessionId: 's-race' }, { ...raceDeps, onCoherenceSync: undefined });
      expect(String(turn2[0]?.content)).toContain('v3 race');
      expect(buildActiveDirectivesSystemMessages({ cwd: seatCwd, sessionId: 's-race' }, { ...raceDeps, onCoherenceSync: undefined })).toBe(dirsBefore);

      // Case 2: Transient sync failure marks holds unsynced and self-recovers on next turn without manual reset.
      startSeatBootConversation({ reason: 'session-new' });
      let failOnce = true;
      const transientDeps = {
        home,
        msgPath: join(home, 'msg.db'),
        seatMemoryRoot: memRoot,
        directivesDbPath: dirDb,
        env: { ELANOUS_TRACK: 'OP' } as NodeJS.ProcessEnv,
        onCoherenceSync: () => {
          if (failOnce) { failOnce = false; throw new Error('simulated transient SQLITE_BUSY'); }
        },
      };
      const firstFail = buildSeatMemoryIndexSystemMessages({ cwd: seatCwd, sessionId: 's-transient' }, transientDeps);
      expect(String(firstFail[0]?.content)).toContain('v3 race');
      saveSeatMemory({ name: 'race-rule', description: 'v4 race', type: 'reference', body: 'race v4' }, commonDir, undefined, gateSrc);
      const recovered = buildSeatMemoryIndexSystemMessages({ cwd: seatCwd, sessionId: 's-transient' }, transientDeps);
      expect(String(recovered[0]?.content)).toContain('v4 race');
    } finally {
      resetSeatBootCacheForTest();
    }
  });
});
