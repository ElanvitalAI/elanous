import { deepStrictEqual, strictEqual } from 'node:assert';
import { restorableChatMessages } from '../../../../apps/pwa/src/lib/session-restore';
import { startCardFollowup, waitCardFollowup } from '../../../../apps/pwa/src/lib/card-followup-client';
import { simWorldScenarios as followup } from './land-repair-62797-card-followup.js';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioContext } from '../types.js';

export async function runCardProof(ctx: SimWorldScenarioContext) {
  try {
    const restored = restorableChatMessages([
      { role: 'tool', toolName: 'work_together', toolResult: JSON.stringify({ together: {
        answer: 'Launch smaller', open: 'Confirm the date',
        members: [{ name: 'Mina', role: 'researcher', words: 'Start small', status: 'done' }],
      } }) },
      { role: 'assistant', content: 'Launch smaller' },
    ], 0);
    strictEqual(restored[0]?.text, 'Launch smaller');
    deepStrictEqual(restored[0]?.blocks?.find(block => block.kind === 'together'), {
      kind: 'together', card: { answer: 'Launch smaller', open: 'Confirm the date',
        members: [{ name: 'Mina', role: 'researcher', words: 'Start small', status: 'done' }], running: false },
    });
    const calls: Array<{ path: string; method: string; body: string | undefined }> = [];
    const client = { fetchResponse: async (path: string, init?: RequestInit) => {
      calls.push({ path, method: init?.method ?? 'GET', body: typeof init?.body === 'string' ? init.body : undefined });
      return path === '/v1/card-followup'
        ? Response.json({ id: 'job-1' }, { status: 202 })
        : Response.json({ status: 'done', replies: ['summary', 'strategy', 'followup'] });
    } };
    const id = await startCardFollowup(client, 'image-1');
    strictEqual(id, 'job-1');
    deepStrictEqual(await waitCardFollowup(client, id), { status: 'done', replies: ['summary', 'strategy', 'followup'] });
    deepStrictEqual(calls, [
      { path: '/v1/card-followup', method: 'POST', body: '{"attachmentId":"image-1"}' },
      { path: '/v1/card-followup/job-1', method: 'GET', body: undefined },
    ]);
    const scene = followup.find(row => row.id === 'LAND-REPAIR-62797-CARD-FOLLOWUP');
    if (!scene) return simWorldFailure('Card followup integration scene missing');
    const integration = await scene.run(ctx);
    if (!integration.ok) return integration;
    ctx.recorder.event('card-proof.product-path', { restored: true, followup: true, integration: true });
    return { ok: true } as const;
  } catch (error) {
    return simWorldFailure(`Card proof failed: ${String(error)}`);
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-62797-PROOF',
  title: 'Repaired behavior runs alongside newer main behavior',
  run: runCardProof,
}];
