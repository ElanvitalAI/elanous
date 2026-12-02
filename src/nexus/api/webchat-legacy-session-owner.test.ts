import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSession, listSessions, updateSessionMeta } from '../../session/index.js';
import {
  backfillLegacyWebchatSessionOwners,
  findSessionMeta,
  loadWebchatLegacySessionOwnerPolicy,
  sessionOwnedByMember,
  type LegacySessionOwnershipProof,
} from './webchat-session-owner.js';

const temps: string[] = [];
afterEach(() => {
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

function makeLegacyStore() {
  const root = mkdtempSync(join(tmpdir(), 'webchat-legacy-owner-'));
  temps.push(root);
  const provableTurn = createSession({ source: 'pwa', origin: 'pwa', title: 'legacy turn proven' }, root);
  const provableRelay = createSession({ source: 'pwa', origin: 'pwa', title: 'legacy relay proven' }, root);
  const unprovable = createSession({ source: 'pwa', origin: 'pwa', title: 'legacy unprovable' }, root);
  const conflicting = createSession({ source: 'pwa', origin: 'pwa', title: 'legacy conflicting' }, root);
  const cliSession = createSession({ source: 'cli', origin: 'cli', title: 'operator cli session' }, root);
  const alreadyOwned = createSession({ source: 'pwa', origin: 'pwa', title: 'already owned' }, root);
  updateSessionMeta(alreadyOwned.id, (m) => { m.ownerMemberId = 'member-existing'; }, root);
  return { root, provableTurn, provableRelay, unprovable, conflicting, cliSession, alreadyOwned };
}

describe('FU-WEBCHAT-LEGACY-SESSION-OWNER — fail-closed legacy owner backfill', () => {
  test('declarative policy loads with fail-closed backfill constraints', () => {
    const policy = loadWebchatLegacySessionOwnerPolicy();
    expect(policy.policyId).toBe('webchat-legacy-session-owner');
    expect(policy.requireUnownedSession).toBe(true);
    expect(policy.requireUnambiguousSingleMemberProof).toBe(true);
    expect(policy.neverOverwriteExistingOwner).toBe(true);
    expect(policy.preserveFailClosedOnMissingOrConflictingProof).toBe(true);
  });

  test('exposes provable legacy webchat sessions to their proven member while excluding unprovable, conflicting, and CLI sessions', () => {
    const store = makeLegacyStore();
    const proofs: LegacySessionOwnershipProof[] = [
      {
        sessionId: store.provableTurn.id,
        memberId: 'member-alpha',
        proofKind: 'webchat-turn-ledger',
        evidenceRef: 'turn-ledger:row-101',
      },
      {
        sessionId: store.provableRelay.id,
        memberId: 'member-beta',
        proofKind: 'relay-audit-record',
        evidenceRef: 'relay-audit:rec-202',
      },
      {
        sessionId: store.conflicting.id,
        memberId: 'member-alpha',
        proofKind: 'webchat-turn-ledger',
        evidenceRef: 'turn-ledger:row-301',
      },
      {
        sessionId: store.conflicting.id,
        memberId: 'member-beta',
        proofKind: 'relay-audit-record',
        evidenceRef: 'relay-audit:rec-302',
      },
      {
        sessionId: store.cliSession.id,
        memberId: 'member-alpha',
        proofKind: 'webchat-turn-ledger',
        evidenceRef: 'turn-ledger:forged-cli',
      },
      {
        sessionId: store.alreadyOwned.id,
        memberId: 'member-beta',
        proofKind: 'relay-audit-record',
        evidenceRef: 'relay-audit:overwrite-attempt',
      },
    ];

    // Before backfill: neither member sees any legacy unowned sessions.
    const beforeAlpha = listSessions({}, store.root).filter((m) => sessionOwnedByMember(m, 'member-alpha'));
    expect(beforeAlpha).toEqual([]);

    // Dry run reports without mutating index.json.
    const dry = backfillLegacyWebchatSessionOwners(proofs, { root: store.root, dryRun: true });
    expect(dry.dryRun).toBe(true);
    expect(dry.backfilled.map((b) => b.sessionId).sort()).toEqual(
      [store.provableTurn.id, store.provableRelay.id].sort(),
    );
    expect(findSessionMeta(store.provableTurn.id, store.root)?.ownerMemberId).toBeUndefined();

    // Real backfill applies proven owners atomically.
    const report = backfillLegacyWebchatSessionOwners(proofs, { root: store.root });
    expect(report.backfilled.map((b) => `${b.sessionId}:${b.ownerMemberId}`).sort()).toEqual(
      [`${store.provableTurn.id}:member-alpha`, `${store.provableRelay.id}:member-beta`].sort(),
    );
    expect(report.unprovable).toContainEqual({
      sessionId: store.unprovable.id,
      reason: 'no-ownership-proof',
      candidateMemberCount: 0,
    });
    expect(report.unprovable).toContainEqual({
      sessionId: store.conflicting.id,
      reason: 'conflicting-member-proofs',
      candidateMemberCount: 2,
    });
    expect(report.skipped).toContainEqual({ sessionId: store.cliSession.id, reason: 'non-webchat-source' });
    expect(report.skipped).toContainEqual({ sessionId: store.alreadyOwned.id, reason: 'already-owned' });

    // Member listing after backfill: provable sessions visible ONLY to their proven owners;
    // unprovable, conflicting, and CLI sessions stay excluded.
    const all = listSessions({}, store.root);
    const alphaIds = all.filter((m) => sessionOwnedByMember(m, 'member-alpha')).map((m) => m.id);
    const betaIds = all.filter((m) => sessionOwnedByMember(m, 'member-beta')).map((m) => m.id);
    const existingIds = all.filter((m) => sessionOwnedByMember(m, 'member-existing')).map((m) => m.id);

    expect(alphaIds).toEqual([store.provableTurn.id]);
    expect(betaIds).toEqual([store.provableRelay.id]);
    expect(existingIds).toEqual([store.alreadyOwned.id]);
    expect(findSessionMeta(store.unprovable.id, store.root)?.ownerMemberId).toBeUndefined();
    expect(findSessionMeta(store.conflicting.id, store.root)?.ownerMemberId).toBeUndefined();
    expect(findSessionMeta(store.cliSession.id, store.root)?.ownerMemberId).toBeUndefined();
  });
});
