import { join } from 'node:path';
import { capsuleScene } from '../fleet/subagent-capsule-path.js';
import type { SimWorldScenario } from '../types.js';

// Contract N=5. Real batch → fleet → AgentRegistry → Write tool → salvage/cleanup.
// Provider and PR transport are synthetic; checkout, registry and scheduler are real.
export async function scaleOutScene(root: string, serial = false) {
  const r = await capsuleScene(join(root, 'capsules'), false, { count: 5, serial });
  const ok = r.peak === 5 && r.result.maxConcurrent === 5
    && r.agents.length === 5 && r.agents.every(a => a.state === 'done')
    && new Set(r.worktrees).size === 5 && new Set(r.artifacts).size === 5
    && r.drafts.length === 5 && new Set(r.drafts).size === 5
    && r.result.envelopes.length === 5 && r.result.envelopes.every(e => e.state === 'done')
    && r.childStarts === 0 && r.left.length === 0 && r.original === 'base\n';
  return { ok, evidence: { peak: r.peak, concurrent: r.result.maxConcurrent,
    agents: r.agents, drafts: r.drafts, worktreesLeft: r.left, childStarts: r.childStarts } };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-M5-SUBAGENT-SCALE-OUT-PROOF',
  title: 'Five simultaneous isolated subagents complete and harvest independently',
  async run(ctx) {
    const { ok, evidence } = await scaleOutScene(ctx.universeRoot);
    ctx.recorder.event('subagent.scale-out', evidence);
    // In-process bodies: setsid/double-fork/sync-busy/reaper/windows/inherited-fd are n/a.
    return ok ? { ok: true } : { ok: false, reason: 'N=5 capsule concurrency or harvest failed', diff: JSON.stringify(evidence) };
  },
}];
