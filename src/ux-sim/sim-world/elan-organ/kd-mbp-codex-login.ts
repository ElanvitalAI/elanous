import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import {
  createKdHandlers, RunLog, type Bag, type Requirements,
} from '../../../../scripts/demo-kd-event-prep/handlers.js';
import { inferProviderFromModel } from '../../../llm.js';
import { lookupLlmTierSpec } from '../../../model-tier/llm-tier-map.js';
import type { SimWorldScenario } from '../types.js';

interface KdWorldFacts {
  readonly host: string;
  readonly graphId: string;
  readonly requirements: Pick<Requirements, 'goals' | 'budgetKrw'>;
  readonly budgetPlan: {
    readonly items: readonly unknown[];
    readonly milestones: readonly unknown[];
    readonly contingencyPct: number;
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'KD-MBP-CODEX-LOGIN',
  title: 'Admin records Codex as the successful brain after sign-in',
  async run(ctx) {
    const facts = parse(readFileSync(new URL('./kd-admin-codex.facts.yaml', import.meta.url), 'utf8')) as KdWorldFacts;
    const codexModel = lookupLlmTierSpec('openai-codex', 'better').model;
    const nodeId = 'budget-plan';
    const adminId = 'elan-admin';

    for (const signedIn of [false, true]) {
      const runId = signedIn ? 'signed-in' : 'signed-out';
      ctx.recorder.event('kd.codex.login', { host: facts.host, signedIn, synthetic: true });
      const out = join(ctx.universeRoot, runId);
      const log = new RunLog(out, Date.now(), true);
      const attempts: Array<string | undefined> = [];
      const bag: Bag = {
        input: { out }, outDir: out, log, rfpText: '', rfpPath: '',
        req: facts.requirements as Requirements,
        credits: 0, needs: [], hints: [], laneOf: () => 'admin', brainsUsed: {},
        readCodexModelOverride: () => undefined,
        llm: {
          codexOAuthAvailable: () => signedIn,
          streamLLM: async (_messages, _onChunk, options) => {
            attempts.push(options?.model);
            if (options?.model === codexModel && !signedIn) throw new Error('Sign-in required');
            return JSON.stringify(facts.budgetPlan);
          },
        },
      };
      const result = await createKdHandlers(bag)[nodeId]!({
        graphId: facts.graphId, runId, nodeId, input: bag.input, outputs: {},
      });
      const [brain, ...extraBrains] = bag.brainsUsed[adminId] ?? [];
      const successfulModel = attempts.at(-1);
      const skippedCodex = log.all.some(event =>
        event.elan === adminId && (event.data as { skip?: string } | undefined)?.skip === 'no-login');
      ctx.recorder.event('kd.admin.brains-used', { host: facts.host, runId, attempts, brainsUsed: bag.brainsUsed });
      if (!result.ok || !successfulModel || brain !== `${nodeId}=${successfulModel}` || extraBrains.length) {
        return { ok: false, diff: 'Admin must record exactly the model that completed the budget plan' };
      }
      if (signedIn && (attempts.length !== 1 || successfulModel !== codexModel ||
          inferProviderFromModel(successfulModel) !== 'openai-codex' || skippedCodex)) {
        return { ok: false, diff: 'After sign-in, the first Admin attempt must succeed on Codex' };
      }
      if (!signedIn && (!successfulModel.startsWith('agy:') ||
          !skippedCodex || attempts.length !== 1)) {
        return { ok: false, diff: 'Before sign-in, Admin must use the Antigravity fallback and log the missing login' };
      }
    }
    return { ok: true };
  },
}];
