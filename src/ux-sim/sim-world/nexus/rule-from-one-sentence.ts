import { deepStrictEqual, strictEqual } from 'node:assert';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createEventRulesApi } from '../../../nexus/api/event-rules.js';
import type { EventRuleHands } from '../../../event-rules/run.js';
import type { SimWorldScenario } from '../types.js';

const sentences = [
  ['택배 메일이 오면 갈무리에 넣고 알려 줘', undefined, undefined, true],
  ['when an email arrives, tell me', undefined, undefined, true],
  ['when my phone rings, tell me', 'phone', 'notify', false],
  ['when I arrive at Office, tell me', 'place', 'notify', false],
  ['when I leave Office, save it', 'place', 'keep', false],
  ['when my job is done, tell me', 'inside', undefined, false],
  ['every day at 8 remind me', undefined, undefined, false],
  ['pay the electricity bill automatically', undefined, undefined, true],
  ['make a purchase when the price drops', undefined, undefined, true],
  ['tell me something', undefined, undefined, false],
  ['', undefined, undefined, false],
  ['when a server fails, tell me', 'server', 'notify', false],
] as const;

const hands: EventRuleHands = {
  notify: () => undefined, asks: () => undefined, failed: () => undefined, answered: () => undefined,
  keep: async () => undefined, work: async () => 'unused',
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RULE-FROM-ONE-SENTENCE',
  title: 'Twelve sentences produce proposals or honest unsupported results without activation',
  brainPath: { door: 'real', network: 'scripted', provider: 'scripted' },
  async run(ctx) {
    const dir = mkdtempSync(join(ctx.universeRoot, `rule-proposal-${ctx.seed}-`));
    const api = createEventRulesApi({ dir, root: ctx.universeRoot, hands });
    try {
      for (const [sentence, trigger, action, unsupported] of sentences) {
        const response = await api.propose(new Request('http://nexus/v1/event-rules/propose', {
          method: 'POST', body: JSON.stringify({ sentence }), headers: { 'content-type': 'application/json' },
        }));
        const result = await response.json() as { input: Record<string, unknown>; summary: string; unsupported?: string; schedule?: unknown };
        if (unsupported) {
          strictEqual(typeof result.unsupported, 'string', `Expected an unsupported explanation for case ${sentences.indexOf(sentences.find((row) => row[0] === sentence)!)}; saw ${typeof result.unsupported}`);
          deepStrictEqual(result.input, {}, 'Expected no proposed fields for an unsupported request');
        }
        else if (sentence.startsWith('every')) strictEqual(result.schedule !== undefined, true, 'Expected a schedule proposal');
        else if (trigger) { strictEqual(result.input.trigger, trigger, 'Expected the proposed trigger'); if (action) strictEqual(result.input.action, action, 'Expected the proposed action'); }
        else strictEqual(typeof result.summary, 'string', 'Expected a summary');
        strictEqual((await api.owner(new Request('http://nexus/v1/event-rules'))).status, 200);
        const list = await (await api.owner(new Request('http://nexus/v1/event-rules'))).json() as { rules: unknown[] };
        deepStrictEqual(list.rules, []);
        ctx.recorder.event('sentence-checked', { index: sentences.indexOf(sentences.find((row) => row[0] === sentence)!), supported: !result.unsupported });
      }
      return { ok: true };
    } finally { api.stop(); rmSync(dir, { recursive: true, force: true }); }
  },
}];
