import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { resolveSimKitPackRef } from '../../simkit/pack-ref.js';
import { simWorldScenarios as targetScenes } from '../elan-organ/subagent-fleet-canary-3.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const id = 'GOAL-FU-MAIN-66D9EE5758B887CC9ABA-PROOF';
const ref = 'elan-organ/SUBAGENT-FLEET-CANARY-3';
const worlds = resolve(import.meta.dir, '../../worlds');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id,
  title: 'Canary scene registration recovers the recorded setup failure',
  async run(ctx) {
    const resolved = resolveSimKitPackRef(ref, { packRoot: worlds });
    if (resolved.world !== 'elan-organ' || resolved.kind !== 'scene' ||
        JSON.stringify(resolved.scenes) !== '["SUBAGENT-FLEET-CANARY-3"]') {
      return simWorldFailure(`Unexpected resolution: ${JSON.stringify(resolved)}`, id);
    }
    const target = targetScenes.find(scene => scene.id === 'SUBAGENT-FLEET-CANARY-3');
    if (!target) return simWorldFailure('Registered canary module is missing its scene', id);
    const outcome = await target.run(ctx);
    if (!outcome.ok) return simWorldFailure(`Canary failed: ${outcome.diff ?? 'unknown'}`, id);

    // PR #57254 added this registration; remove only that shard in an isolated copy.
    const root = mkdtempSync(join(ctx.universeRoot, 'canary-unregistered-'));
    try {
      cpSync(worlds, root, { recursive: true });
      rmSync(join(root, 'packs/elan-organ/subagent-fleet-canary-3.yaml'));
      let message: string | undefined;
      try { resolveSimKitPackRef(ref, { packRoot: root }); }
      catch (error) { message = error instanceof Error ? error.message : String(error); }
      if (message !== 'simkit: elan-organ has no pack shard or scene named SUBAGENT-FLEET-CANARY-3') {
        return simWorldFailure(`Expected recorded setup failure, got ${message ?? 'success'}`, id);
      }
      ctx.recorder.event('fu-main-66d9.canary', { ref, resolved: resolved.scenes, outcome: 'pass', unregistered: message });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
    return { ok: true };
  },
}];
