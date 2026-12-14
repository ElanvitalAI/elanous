// ELAN-SIM-SIMKIT-PACK — every registered elan scene (src/ux-sim/elan-sim/scenes/<agent>/*.yaml) as a SimKit scene of world elan
// (pack shard src/ux-sim/worlds/packs/elan/elan-sim-scenes.yaml). One shared module for all of them: each scenario is the same pure
// runElanSimScene call `eln sim elan` makes — no per-scene TS, no fourth runner. The receipt digest rides the recorder, so a SimKit run
// and an `eln sim elan` run of the same scene can be compared byte for byte; the full elan-sim-receipt@1 rides the same event.
import { readFileSync } from 'node:fs';
import { allRegisteredElanScenes, packOutcome } from '../../elan-sim/pack.js';
import { runElanSimScene } from '../../elan-sim/run.js';
import { parseElanSimScene } from '../../elan-sim/scene.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = allRegisteredElanScenes().map(s => ({
  id: s.id,
  title: `elan-sim ${s.agent} · ${s.title}`,
  async run(ctx) {
    const p = parseElanSimScene(readFileSync(s.file, 'utf8'), s.file);
    if (!p.scene) return { ok: false, reason: 'elan-sim scene refused', diff: p.errors.join(' · ') };
    const receipt = await runElanSimScene(p.scene);
    ctx.recorder.event('elan-sim.receipt', { scene: receipt.scene, agent: receipt.agent, brain: receipt.brain, verdict: receipt.verdict, digest: receipt.digest, expectPass: receipt.totals.expectPass, expectFail: receipt.totals.expectFail, brainCalls: receipt.totals.brainCalls, receipt });
    return packOutcome(receipt);
  },
}));
