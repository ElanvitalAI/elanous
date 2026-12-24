// RED-SCENES-SINGLE-BODIES: exercise each existing scene through the SimKit kernel.
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';
import { subagentMemoryEnvelope } from '../fleet/subagent-memory-in-envelope.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RED-SCENES-SINGLE-BODIES',
  title: 'Three single body scenes are green',
  async run(ctx) {
    const memory = await subagentMemoryEnvelope();
    ctx.recorder.event('memory-envelope', memory);
    if (!(memory.state === 'done' && memory.rss_mb === 256 && memory.source === 'shared process' && memory.ok))
      return { ok: false as const, reason: 'initial shared process peak missing', diff: JSON.stringify(memory) };
    for (const [world, scene] of [
      ['harness', 'CHILD-HARNESS-TOOLCAP-BLOCKED'],
      ['fleet', 'SUBAGENT-MEMORY-WORKTREE-BODY'],
      ['fleet', 'SUBAGENT-NO-STALL-PUSH-REPAIR'],
    ] as const) {
      const result = await runSimWorlds({ worldId: world, only: scene, seed: ctx.seed, engine: ctx.engine,
        stateRoot: join(ctx.universeRoot, scene), runId: 'evidence', expectBaseFile: null, isolate: 'inline' });
      const row = result.scenarios[0];
      ctx.recorder.event('single-scene', { scene, verdict: row?.verdict, diff: row?.diffFirstLine });
      if (result.scenarios.length !== 1 || row?.verdict !== 'pass')
        return { ok: false as const, reason: `${scene} did not pass`, diff: row?.diffFirstLine ?? 'missing scene verdict' };
    }
    return { ok: true as const };
  },
}];
