// SIM-WORLD supervisors · GIT-NO-FORCE-PUSH-GUARD:
// Verifies blocking of force/lease/refspec/non-ff pushes, merge guidance, and incident ledger recording.
import { join } from 'node:path';
import {
  evaluateGitPushCommand,
  evaluatePrePushRefUpdates,
  parsePrePushStdin,
  readForcePushIncidents,
} from '../../../kit/guard/no-force-push.js';
import type {
  SimWorldScenario,
  SimWorldScenarioContext,
  SimWorldScenarioOutcome,
} from '../types.js';

async function runScene(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const ledgerPath = join(ctx.universeRoot, 'force-push-incidents.jsonl');
  const nowMs = 1_760_000_000_000 + ctx.seed * 1000;
  const branch = `hand/cell-${ctx.seed}`;

  const dLease = evaluateGitPushCommand(['git', 'push', '--force-with-lease', 'origin', branch], {
    ledgerPath,
    seatId: `SEAT-${ctx.seed}`,
    branch,
    nowMs,
  });
  const dRefspec = evaluateGitPushCommand(['git', 'push', 'origin', `+HEAD:refs/heads/${branch}`], {
    ledgerPath,
    seatId: `SEAT-${ctx.seed}`,
    branch,
    nowMs: nowMs + 10,
  });
  const dClean = evaluateGitPushCommand(['git', 'push', '-u', 'origin', branch], {
    ledgerPath,
    seatId: `SEAT-${ctx.seed}`,
    branch,
    nowMs: nowMs + 20,
  });

  const localSha = String(ctx.seed).padStart(40, '1');
  const remoteSha = String(ctx.seed).padStart(40, '2');
  const updates = parsePrePushStdin(`refs/heads/${branch} ${localSha} refs/heads/${branch} ${remoteSha}`);
  const dNonFf = evaluatePrePushRefUpdates(updates, () => false, {
    ledgerPath,
    seatId: `SEAT-${ctx.seed}`,
    nowMs: nowMs + 30,
  });

  const incidents = readForcePushIncidents(ledgerPath);
  const obs = {
    leaseBlocked: !dLease.allowed && dLease.guidance === 'git merge origin/main',
    refspecBlocked: !dRefspec.allowed && dRefspec.code === 'forced_refspec_forbidden',
    cleanAllowed: dClean.allowed,
    nonFfBlocked: !dNonFf.allowed && dNonFf.guidance === 'git merge origin/main',
    incidentCount: incidents.length,
  };
  ctx.recorder.event('sup:git-no-force-push-guard', obs);

  const want = {
    leaseBlocked: true,
    refspecBlocked: true,
    cleanAllowed: true,
    nonFfBlocked: true,
    incidentCount: 3,
  };
  if (JSON.stringify(obs) !== JSON.stringify(want)) {
    return {
      ok: false,
      reason: 'git-no-force-push-guard-mismatch',
      diff: JSON.stringify({ obs, want }),
    };
  }
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SUP-GIT-NO-FORCE-PUSH-GUARD',
    title:
      'Seat worktree push guard rejects --force-with-lease, +refspec, and non-fast-forward updates with git merge origin/main guidance and incident logging',
    run: runScene,
  },
];
