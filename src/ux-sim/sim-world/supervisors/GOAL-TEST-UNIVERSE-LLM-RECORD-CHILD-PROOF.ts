import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createSimWorldLlm, testFakeLlmProvider, type SimLlmRouter } from '../../fake-llm.js';
import { replayLlmCassette } from '../../sim-llm-record.js';
import type { LLMProvider } from '../../../llm/types.js';
import type { SimWorldScenario } from '../types.js';

const base = 'GOAL-TEST-UNIVERSE-LLM-RECORD-CHILD-PROOF';
// Two dispatches leave one after the parent. The deadline scene advances time synthetically.
export const budget = { maxCalls: 2, maxWallMs: 60_000 };
const request = [{ role: 'user' as const, content: 'Read synthetic PR ref A' }];
const read = async (router: SimLlmRouter, node = base) =>
  (await Array.fromAsync(router.forNode(node).chat(request))).join('');

export const simWorldScenarios: readonly SimWorldScenario[] = [
  ['', 'Replay the recorded answer without dispatch and mark fake answers separately'],
  ['-SIBLINGS', 'Two siblings compete for the final call after a parent dispatch'],
  ['-SECRET', 'A credential crosses text deltas and appears in a tool argument'],
  ['-MISSING-REF', 'A missing PR reference does not block the next replay'],
  ['-DEADLINE', 'An expired parent cannot buy another wall window by spawning'],
].map(([suffix, title]) => ({
  id: base + suffix, title,
  async run({ universeRoot, recorder }) {
    let calls = 0;
    let clock = 0;
    const secret = 'private-fixture-value';
    const provider: LLMProvider = {
      name: 'synthetic-dispatch', available: () => true, defaultModel: testFakeLlmProvider.defaultModel,
      async *chat() { throw new Error('Unexpected fallback'); },
      async *streamChat() {
        calls++;
        if (suffix === '-SECRET') {
          yield { type: 'text', delta: '{"tok' };
          yield { type: 'usage', usage: { inputTokens: 7 } };
          yield { type: 'text', delta: 'en":"' + secret + '"}' };
          yield { type: 'tool_call', id: 'fixture', name: 'check', args: { token: secret } };
        } else yield { type: 'text', delta: 'Reviewed' };
        yield { type: 'usage', usage: { inputTokens: 7, outputTokens: 1 } };
      },
    };
    const recordingFile = join(universeRoot, 'llm-cassette.json');
    const runtime = { recordingFile, sharedCredentialProvider: provider, now: () => clock };
    const parent = createSimWorldLlm({ mode: 'real', budget, outboundAllowlist: ['llm'] }, runtime);
    const answer = await read(parent);
    const live = parent.receipts[0];
    const raw = readFileSync(join(recordingFile + '.records', live.requestHash + '.json'), 'utf8');
    const row = JSON.parse(raw);
    let ok = false;
    if (suffix === '-SIBLINGS') {
      const env = parent.childEnvironment();
      const children = [parent.forChild(), parent.forChild()];
      const results = await Promise.allSettled(children.map((child, i) => read(child, 'child-' + i)));
      ok = env.HOME === universeRoot && env.ELANOUS_CONFIG_DIR === universeRoot && env.ELANOUS_STATE_DIR === universeRoot
        && results.some(r => r.status === 'fulfilled' && r.value === 'Reviewed')
        && results.some(r => r.status === 'rejected' && /call budget exceeded/.test(r.reason.message))
        && parent.budgetSnapshot().calls === 2 && calls === 2;
    } else if (suffix === '-DEADLINE') {
      clock = budget.maxWallMs;
      const failure = await read(parent.forChild()).catch(error => error.message);
      ok = /wall-time budget exceeded/.test(failure) && calls === 1;
    } else if (suffix === '-SECRET') {
      ok = answer.includes(secret) && !raw.includes(secret) && raw.includes('[REDACTED]');
    } else if (suffix === '-MISSING-REF') {
      const batch = await replayLlmCassette({ cassettePath: recordingFile, calls: [
        { nodeId: base, messages: [{ role: 'user', content: 'Missing PR ref' }] },
        { nodeId: base, messages: request },
      ] });
      ok = batch.results.length === 2 && !batch.results[0].hit && batch.results[1].text === 'Reviewed'
        && batch.results[1].source === 'replayed' && !batch.results[1].realRunEvidence && calls === 1;
    } else {
      const later = createSimWorldLlm({ mode: 'replay', nodeModes: { offline: 'fake' } }, runtime);
      const replay = await read(later);
      await read(later, 'offline');
      const [hit, fake] = later.receipts;
      ok = answer === 'Reviewed' && replay === answer && calls === 1 && !raw.includes(request[0].content)
        && row.key === live.requestHash && row.model === provider.defaultModel && row.usage[0].inputTokens === 7
        && live.source === 'live' && live.realRunEvidence && hit.source === 'replayed' && !hit.realRunEvidence
        && fake.source === 'fake' && !fake.realRunEvidence && later.budgetSnapshot().calls === 0;
    }
    recorder.event('synthetic-brain', { calls, ok, source: live.source });
    return ok ? { ok: true } : { ok: false, reason: title, diff: JSON.stringify({ calls, live }) };
  },
}));
