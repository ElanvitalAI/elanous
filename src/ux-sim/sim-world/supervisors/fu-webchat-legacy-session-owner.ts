/**
 * SIM-WORLD scenario: SUP-FU-WEBCHAT-LEGACY-SESSION-OWNER
 * Verifies fail-closed legacy webchat session owner backfill across deterministic seeds.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  backfillLegacyWebchatSessionOwners,
  loadWebchatLegacySessionOwnerPolicy,
  sessionOwnedByMember,
} from '../../../nexus/api/webchat-session-owner.js';
import { createSession, listSessions } from '../../../session/index.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

async function runLegacyWebchatOwnerSim(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const seed = ctx.seed;
  const policy = loadWebchatLegacySessionOwnerPolicy();
  const root = mkdtempSync(join(tmpdir(), `sim-legacy-webchat-s${seed}-`));
  try {
    const memberA = `member-a-${seed}`;
    const memberB = `member-b-${seed}`;
    const proven = createSession({ source: 'pwa', origin: 'pwa', title: `proven-${seed}` }, root);
    const unprovable = createSession({ source: 'pwa', origin: 'pwa', title: `unprovable-${seed}` }, root);
    const conflict = createSession({ source: 'pwa', origin: 'pwa', title: `conflict-${seed}` }, root);
    const cli = createSession({ source: 'cli', origin: 'cli', title: `cli-${seed}` }, root);

    const report = backfillLegacyWebchatSessionOwners([
      {
        sessionId: proven.id,
        memberId: memberA,
        proofKind: 'webchat-turn-ledger',
        evidenceRef: `ledger-${seed}`,
      },
      {
        sessionId: conflict.id,
        memberId: memberA,
        proofKind: 'webchat-turn-ledger',
        evidenceRef: `conflict-a-${seed}`,
      },
      {
        sessionId: conflict.id,
        memberId: memberB,
        proofKind: 'relay-audit-record',
        evidenceRef: `conflict-b-${seed}`,
      },
      {
        sessionId: cli.id,
        memberId: memberA,
        proofKind: 'relay-audit-record',
        evidenceRef: `cli-forged-${seed}`,
      },
    ], { root, policy });

    const all = listSessions({}, root);
    const visibleA = all.filter((m) => sessionOwnedByMember(m, memberA)).map((m) => m.id);
    const visibleB = all.filter((m) => sessionOwnedByMember(m, memberB)).map((m) => m.id);

    const checks = {
      policyLoaded: policy.policyId === 'webchat-legacy-session-owner',
      onlyProvenExposedToA: visibleA.length === 1 && visibleA[0] === proven.id,
      nothingExposedToB: visibleB.length === 0,
      unprovableRecorded: report.unprovable.some((u) => u.sessionId === unprovable.id && u.reason === 'no-ownership-proof'),
      conflictRecorded: report.unprovable.some((u) => u.sessionId === conflict.id && u.reason === 'conflicting-member-proofs'),
      cliSkipped: report.skipped.some((s) => s.sessionId === cli.id && s.reason === 'non-webchat-source'),
    };

    if (!Object.values(checks).every(Boolean)) {
      return { ok: false, reason: 'legacy-webchat-owner-sim-failed', diff: JSON.stringify(checks) };
    }

    ctx.recorder.event('sup:fu-webchat-legacy-session-owner', {
      seed,
      backfilledCount: report.backfilled.length,
      unprovableCount: report.unprovable.length,
    });
    return { ok: true };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

export const simWorldScenarios: SimWorldScenario[] = [
  {
    id: 'SUP-FU-WEBCHAT-LEGACY-SESSION-OWNER',
    title: 'FU-WEBCHAT-LEGACY-SESSION-OWNER: provable legacy webchat owner backfill',
    run: runLegacyWebchatOwnerSim,
  },
];
