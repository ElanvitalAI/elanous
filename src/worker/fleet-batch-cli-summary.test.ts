import { expect, test } from 'bun:test';
import { catalogModelId } from '../kit/resource-facts/llm-catalog.js';
import type { BatchEnvelope } from './fleet-batch.js';
import { nameOtherBrain } from './fleet-batch-cli-summary.js';

const row = (provider?: string, model?: string): BatchEnvelope => ({ id: 'one', goal: 'g', lane: 'l', workerId: 'w', state: 'done', summary: 'made it', left: [],
  ...(provider && model ? { answeredBy: [{ provider, model }] } : {}) });
const named = (asked: string | undefined, provider?: string, model?: string) => nameOtherBrain([row(provider, model)], () => asked)[0]!;
const terra = catalogModelId('tier.balanced'), hydrogen = catalogModelId('gemini-acp');

test('an answer from another brain is named in the envelope and its summary', () => {
  const got = named('gemini-acp-medium', 'openai-codex', terra);
  expect(got.otherBrain).toEqual({ asked: 'gemini-acp-medium', answered: terra });
  expect(got.summary).toBe(`other brain: asked gemini-acp-medium, ${terra} answered · made it`);
  expect(nameOtherBrain([got], () => 'gemini-acp-medium')[0]).toBe(got); // read again on another host: said once
  expect(named('hq:agy', 'openai-codex', terra).otherBrain?.asked).toBe('hq:agy');
});

test('the asked brain, a launch that named none, and a body that did not say stay as they are', () => {
  for (const got of [named('terra-team', 'openai-codex', terra), named('gemini-acp-medium', 'acp:agy', `agy:${hydrogen}-medium`),
    named('hq:agy', 'hq', `agy:${hydrogen}-medium`), named(undefined, 'openai-codex', terra), named('hq:agy')]) {
    expect(got.otherBrain).toBeUndefined(); expect(got.summary).toBe('made it');
  }
});
