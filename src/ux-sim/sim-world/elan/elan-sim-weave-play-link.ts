// Shared assumptions are read through the production file runner; this does not claim the Weave node link is implemented.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { REPO_ROOT } from '../../elan-sim/policy.js';
import { runElanSimFile } from '../../elan-sim/run.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-SIM-WEAVE-PLAY-LINK',
  title: 'Elan simulation reads shared Weave assumptions',
  async run(ctx) {
    const dir = join(ctx.universeRoot, 'shared-assumptions');
    mkdirSync(dir, { recursive: true });
    const text = readFileSync(join(REPO_ROOT, 'graphs/loop-agents/brd/BRD-KPI-OK-QUIET.yaml'), 'utf8');
    const sceneFile = join(dir, 'scene.yaml');
    writeFileSync(sceneFile, text);
    const defaults = await runElanSimFile(sceneFile, 'brd', { universeRoot: ctx.universeRoot });
    if (defaults.receipt?.seed !== 1 || defaults.receipt.ticks[0]?.at !== '2026-12-12T03:00:00.000Z')
      return simWorldFailure('Default scene assumptions not retained');
    writeFileSync(join(dir, 'weave.play.yaml'), JSON.stringify({ apiVersion: 'elanous.dev/simkit-assumptions/v1', graph: 'example', default: 'shared', sets: [{ name: 'shared', seed: 27, clock: '2026-12-13T00:00:00Z', llm: 'stub' }] }));
    writeFileSync(sceneFile, text.replace('assumptions: { seed: 1, clock: "2026-12-12T12:00:00+09:00", llm: stub }', 'assumptions: weave.play.yaml#shared'));
    const shared = await runElanSimFile(sceneFile, 'brd', { universeRoot: ctx.universeRoot });
    if (shared.receipt?.schema !== 'elan-sim-receipt@1' || shared.receipt.seed !== 27 || shared.receipt.ticks[0]?.at !== '2026-12-13T00:00:00.000Z' || shared.receipt.verdict !== 'pass')
      return simWorldFailure(JSON.stringify(shared), 'Shared set must drive one real Elan sim receipt');
    writeFileSync(sceneFile, text.replace('assumptions: { seed: 1, clock: "2026-12-12T12:00:00+09:00", llm: stub }', 'assumptions: weave.play.yaml#missing'));
    const missing = await runElanSimFile(sceneFile, 'brd', { universeRoot: ctx.universeRoot });
    if (missing.receipt !== null || !missing.errors.some(e => e.includes('assumption set not found'))) return simWorldFailure('Missing set must not produce a receipt');
    ctx.recorder.event('shared-assumptions', { verdict: shared.receipt.verdict, seed: shared.receipt.seed });
    return { ok: true };
  },
}];
