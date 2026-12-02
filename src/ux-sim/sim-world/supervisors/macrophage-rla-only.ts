import {
  loadMacrophageRlaOnlyPolicy,
  runMacrophageHeal,
  type MacrophageScrap,
} from '../../../release-loop/macrophage-heal.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

async function runMacrophageRlaOnlySim(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const seed = ctx.seed;
  const policy = loadMacrophageRlaOnlyPolicy();
  const scraps: MacrophageScrap[] = [
    {
      id: `orphan-wt-s${seed}`,
      kind: 'orphan-worktree',
      owner: `seat-s${seed}`,
      evidence: {
        ownerRunStatus: 'done',
        ownershipVerified: true,
        mergedMainline: true,
        worktreePath: `/tmp/wt-s${seed}`,
      },
    },
  ];

  const unrequested = runMacrophageHeal({
    phase: 'idle',
    mode: 'simulation',
    now: new Date(),
    consecutiveFailureLimit: policy.version,
    inventory: scraps,
    rlaOnly: true,
    rlaOnlyPolicy: policy,
  });
  if (unrequested.events[0]?.action !== 'retain' || unrequested.events[0]?.applied) {
    return { ok: false, reason: 'unrequested-cleanup-not-blocked', diff: JSON.stringify(unrequested) };
  }

  const authorized = runMacrophageHeal({
    phase: 'idle',
    mode: 'simulation',
    now: new Date(),
    consecutiveFailureLimit: policy.version,
    inventory: scraps,
    rlaOnly: true,
    rlaRequest: { requester: 'rla', requestId: `rla-s${seed}` },
    rlaOnlyPolicy: policy,
  });
  if (authorized.events[0]?.action !== 'remove-resource' || !authorized.events[0]?.applied) {
    return { ok: false, reason: 'authorized-rla-cleanup-failed', diff: JSON.stringify(authorized) };
  }

  ctx.recorder.event('sup:macrophage-rla-only', {
    seed,
    blockedAction: unrequested.events[0]?.action,
    authorizedAction: authorized.events[0]?.action,
  });
  return { ok: true };
}

export const simWorldScenarios: SimWorldScenario[] = [
  {
    id: 'SUP-MACROPHAGE-RLA-ONLY',
    title: 'MACROPHAGE-RLA-ONLY: enforces explicit RLA cleanup request before applying macrophage mutations',
    run: runMacrophageRlaOnlySim,
  },
];
