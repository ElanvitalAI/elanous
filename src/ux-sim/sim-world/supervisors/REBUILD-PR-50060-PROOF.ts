// Rebuild proof for PR #50060: exercise the desk pass room boundary and its edge cases.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { simWorldScenarios as bounded } from './GOAL-DESK-PASS-BOUNDED-BY-ROOM-PROOF.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REBUILD-PR-50060-PROOF',
  title: 'Gate Desk pass work is bounded by the measured room',
  async run(ctx) {
    const scene = bounded[0]!;
    const universeRoot = join(ctx.universeRoot, scene.id);
    mkdirSync(universeRoot, { recursive: true });
    const result = await scene.run({ ...ctx, scenarioId: scene.id, universeRoot });
    ctx.recorder.event('rebuild.desk-pass-room', { scene: scene.id, ok: result.ok });
    return result.ok ? { ok: true } : simWorldFailure(result.diff ?? 'bounded desk pass scene failed');
  },
}];
