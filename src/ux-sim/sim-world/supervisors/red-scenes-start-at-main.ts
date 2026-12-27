// Run the original fleet scenes unchanged, including the independent start-at-main guard.
import { join } from 'node:path';
import { simWorldScenarios as folders } from '../fleet/capsule-folder-contract.js';
import { simWorldScenarios as answered } from '../fleet/subagent-answered-brain.js';
import { simWorldScenarios as asked } from '../fleet/subagent-asked-brain.js';
import { simWorldScenarios as cleanup } from '../fleet/subagent-cleanup-receipt.js';
import { simWorldScenarios as memory } from '../fleet/subagent-memory-in-envelope.js';
import { simWorldScenarios as stall } from '../fleet/subagent-no-stall.js';
import { simWorldScenarios as start } from '../fleet/subagent-capsule-path.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const selected = [
  'CAPSULE-FOLDER-CONTRACT-ESCAPE', 'GOAL-CAPSULE-FOLDER-CONTRACT-PROOF',
  'SUBAGENT-ANSWERED-BRAIN', 'SUBAGENT-ASKED-BRAIN-L0', 'SUBAGENT-ASKED-BRAIN-L2B',
  'SUBAGENT-CAPSULE-CLEANUP-RECEIPT-LIGHT', 'SUBAGENT-MEMORY-WORKTREE-BODY',
  'SUBAGENT-NO-STALL', 'SUBAGENT-NO-STALL-THREAD-DIES', 'SUBAGENT-STARTS-AT-MAIN',
] as const;
const fleet = [...folders, ...answered, ...asked, ...cleanup, ...memory, ...stall, ...start];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RED-SCENES-START-AT-MAIN',
  title: 'Nine fleet scenes keep their checks and the start-at-main guard stays live',
  async run(ctx) {
    const failures: string[] = [];
    for (const id of selected) {
      const scene = fleet.find(row => row.id === id);
      if (!scene) { failures.push(`Missing fleet scene: ${id}`); continue; }
      const outcome = await scene.run({ ...ctx, universeRoot: join(ctx.universeRoot, id), scenarioId: id });
      ctx.recorder.event('fleet-scene', { id, ok: outcome.ok });
      if (!outcome.ok) failures.push(`${id}: ${outcome.diff}`);
    }
    return failures.length === 0 ? { ok: true } : simWorldFailure(failures.join(' | '));
  },
}];
