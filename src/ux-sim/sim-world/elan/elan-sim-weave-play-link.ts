// Shared assumptions are read through the production file runner and Weave Play exercises the Elan node link via createSimWorld.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { playWeave } from '../../../graph-v2/play/play.js';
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
    const weaveYaml = readFileSync(join(REPO_ROOT, 'graphs/elan-sim-weave-play-link.yaml'), 'utf8');
    const weaveRoot = join(ctx.universeRoot, 'weave-play-link');
    mkdirSync(weaveRoot, { recursive: true });
    const weaveAssumptions = {
      apiVersion: 'elanous.dev/simkit-assumptions/v1' as const,
      graph: 'elan-sim-weave-play-link',
      default: 'shared',
      sets: [{ name: 'shared', seed: ctx.seed, clock: '2026-12-27T00:00:00Z', llm: 'stub' as const, trigger: { ask: 'preview one Elan node' } }],
    };
    const defaultPlay = await playWeave({ yaml: weaveYaml, root: join(weaveRoot, 'default'), stored: weaveAssumptions });
    if (!defaultPlay.ok) {
      return simWorldFailure(`Expected default Weave Play to succeed; observed error=${defaultPlay.error}`);
    }
    const defaultReceipts = defaultPlay.play.outputs.filter(o => o.contract === 'handler:elan-unit');
    const defaultElanCalls = defaultPlay.detail.calls.filter(c => c.key === 'elan-unit' && c.answer === 'pure' && c.ok);
    if (defaultPlay.play.status !== 'done' || defaultPlay.play.llmCalls.live !== 0 || defaultReceipts.length !== 1 || defaultElanCalls.length !== 1) {
      return simWorldFailure(
        `Expected default Weave Play to finish with 1 simulated elan-unit receipt and 0 live LLM calls; observed status=${defaultPlay.play.status}, receipts=${defaultReceipts.length}, elanCalls=${defaultElanCalls.length}, live=${defaultPlay.play.llmCalls.live}`,
      );
    }
    const sharedPlay = await playWeave({ yaml: weaveYaml, root: join(weaveRoot, 'shared'), stored: weaveAssumptions, set: 'shared' });
    if (!sharedPlay.ok) {
      return simWorldFailure(`Expected shared Weave Play to succeed; observed error=${sharedPlay.error}`);
    }
    const sharedReceipts = sharedPlay.play.outputs.filter(o => o.contract === 'handler:elan-unit');
    const sharedElanCalls = sharedPlay.detail.calls.filter(c => c.key === 'elan-unit' && c.answer === 'pure' && c.ok);
    if (sharedPlay.play.status !== 'done' || sharedPlay.play.llmCalls.live !== 0 || sharedReceipts.length !== 1 || sharedElanCalls.length !== 1) {
      return simWorldFailure(
        `Expected shared Weave Play to finish with 1 simulated elan-unit receipt and 0 live LLM calls; observed status=${sharedPlay.play.status}, receipts=${sharedReceipts.length}, elanCalls=${sharedElanCalls.length}, live=${sharedPlay.play.llmCalls.live}`,
      );
    }
    ctx.recorder.event('shared-assumptions', { verdict: shared.receipt.verdict, seed: shared.receipt.seed });
    ctx.recorder.event('weave-play-link', { seed: ctx.seed, status: sharedPlay.play.status, receipts: sharedReceipts.length });
    return { ok: true };
  },
}];
