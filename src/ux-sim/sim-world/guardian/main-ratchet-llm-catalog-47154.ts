import { join } from 'node:path';
import { simWorldScenarios as judge } from '../judge/review-route-engine-args.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MAIN-RATCHET-LLM-CATALOG-47154',
  title: 'Keep routed review evidence free of model literals and verify engine arguments',
  async run(ctx) {
    const script = join(import.meta.dir, '../../../../scripts/ratchets/llm-catalog-literals.ts');
    const ratchet = Bun.spawnSync([process.execPath, script], { cwd: ctx.universeRoot });
    ctx.recorder.event('llm-catalog-literals', { exitCode: ratchet.exitCode, summary: ratchet.stdout.toString().trim() });
    if (ratchet.exitCode !== 0) return simWorldFailure(`Expected exit 0, got ${ratchet.exitCode}: ${ratchet.stderr}`);

    // Replay the judge's fake reviewers and isolated ledger, including missing and mismatched responders.
    const review = judge.find(scene => scene.id === 'REVIEW-ROUTE-ENGINE-ARGS-JUDGE');
    if (!review) return simWorldFailure('Missing REVIEW-ROUTE-ENGINE-ARGS-JUDGE');
    return review.run(ctx);
  },
}];
