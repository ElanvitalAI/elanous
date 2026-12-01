// SIM-WORLD supervisors · MEMORY-COHERENCE-DIRECTORY (0.4.6 P0):
// Verifies directory-based memory coherence (CXL 3.0 Back-Invalidate / reduced MESI):
//   1) Durable (actor x card x state x version) SQLite WAL directory ledger;
//   2) Synthetic 1 card replaced -> 3 holding sessions receive 3 targeted invalidations
//      (broadcastCount === 0), 2 non-holding sessions receive 0 invalidations;
//   3) Survives directory reopen (process restart);
//   4) Holding sessions adopt the new revision on their next turn in shared state.
import { join, resolve } from 'node:path';
import {
  directorySnapshot,
  invalidateCard,
  loadMemoryCoherencePolicy,
  openMemoryCoherenceDirectory,
  pendingInvalidationsForActor,
  refreshActorOnTurn,
  registerCardHold,
} from '../../../seat-memory/coherence-directory.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');
const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });
const utc = (hour: number, mm: number): Date => new Date(Date.UTC(2026, 11, 1, hour, mm, 0));

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SUP-MEMORY-COHERENCE-DIRECTORY',
    title: 'MEMORY-COHERENCE-DIRECTORY: 1 card replaced -> 3 holding sessions invalidated (3) · 2 non-holders (0) · broadcast 0 · restart-durable · next turn uses fresh revision',
    async run(ctx) {
      const policy = loadMemoryCoherencePolicy(REPO);
      const stateRoot = join(ctx.universeRoot, `coh-s${ctx.seed}`);
      const cardId = `crown-card-s${ctx.seed}`;
      const newCardId = `crown-card-s${ctx.seed}-v2`;
      const otherCardId = `other-card-s${ctx.seed}`;
      const holders = [`h1-s${ctx.seed}`, `h2-s${ctx.seed}`, `h3-s${ctx.seed}`];
      const nonHolders = [`nh1-s${ctx.seed}`, `nh2-s${ctx.seed}`];
      const pushedTargets: string[] = [];

      const db = openMemoryCoherenceDirectory(stateRoot, policy);
      try {
        for (const actorId of holders) {
          registerCardHold(db, { actorId, cardId, version: 1, now: utc(10, ctx.seed) });
        }
        for (const actorId of nonHolders) {
          registerCardHold(db, { actorId, cardId: otherCardId, version: 1, now: utc(10, ctx.seed) });
        }

        const inv = invalidateCard(db, {
          cardId,
          newVersion: 2,
          supersededBy: newCardId,
          reason: `seed-${ctx.seed}-superseded`,
          now: utc(10, 10 + ctx.seed),
          push: (n) => pushedTargets.push(n.actorId),
        });

        if (inv.broadcastCount !== 0 || inv.invalidatedActors.length !== 3 || pushedTargets.length !== 3) {
          return fail('invalidation-count', `seed ${ctx.seed}: broadcast=${inv.broadcastCount} invalidated=${JSON.stringify(inv.invalidatedActors)} pushed=${pushedTargets.length}`);
        }
        if (JSON.stringify(inv.invalidatedActors) !== JSON.stringify([...holders].sort())) {
          return fail('invalidation-targets', `seed ${ctx.seed}: targets=${JSON.stringify(inv.invalidatedActors)}`);
        }
        for (const actorId of nonHolders) {
          if (pendingInvalidationsForActor(db, actorId).length !== 0) {
            return fail('non-holder-invalidated', `seed ${ctx.seed}: non-holder ${actorId} received invalidation`);
          }
        }
      } finally {
        db.close();
      }

      // Reopen across process boundary and verify next-turn adoption.
      const reopened = openMemoryCoherenceDirectory(stateRoot, policy);
      try {
        const preSnap = directorySnapshot(reopened);
        if (preSnap.pendingInvalidations.length !== 3) {
          return fail('restart-lost-invalidations', `seed ${ctx.seed}: pending=${preSnap.pendingInvalidations.length}`);
        }
        for (const actorId of holders) {
          const ref = refreshActorOnTurn(reopened, {
            actorId,
            resolveCard: (_old, sup) => ({
              cardId: sup ?? newCardId,
              version: 2,
              body: `fresh-v2-s${ctx.seed}`,
            }),
            now: utc(10, 20 + ctx.seed),
          });
          if (ref.consumedCount !== 1 || ref.activeHolds.length !== 1 || ref.activeHolds[0]?.cardId !== newCardId || ref.activeHolds[0]?.heldVersion !== 2 || ref.activeHolds[0]?.state !== 'shared') {
            return fail('turn-refresh-failed', `seed ${ctx.seed}: actor=${actorId} ref=${JSON.stringify(ref)}`);
          }
        }
        for (const actorId of nonHolders) {
          const ref = refreshActorOnTurn(reopened, {
            actorId,
            resolveCard: () => null,
            now: utc(10, 21 + ctx.seed),
          });
          if (ref.consumedCount !== 0 || ref.activeHolds[0]?.cardId !== otherCardId || ref.activeHolds[0]?.state !== 'shared') {
            return fail('non-holder-disturbed', `seed ${ctx.seed}: non-holder ${actorId} ref=${JSON.stringify(ref)}`);
          }
        }
      } finally {
        reopened.close();
      }

      ctx.recorder.event('sup:memory-coherence-directory', {
        seed: ctx.seed,
        holdersInvalidated: 3,
        nonHoldersInvalidated: 0,
        broadcastCount: 0,
      });
      return { ok: true };
    },
  },
];
