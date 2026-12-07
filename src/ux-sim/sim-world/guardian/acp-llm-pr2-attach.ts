import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { ACP_LLM_BACKENDS } from '../../../llm/acp-llm/backends.js';
import { AcpLlmPool } from '../../../llm/acp-llm/pool.js';
import type { AcpPromptBlock } from '../../../llm/acp-llm/prompt.js';
import { makeAcpLlmProvider } from '../../../llm/acp-llm/provider.js';
import { _setAcpLlmInnerProviderForTest, acpLlmProviderForModel } from '../../../llm/acp-llm/route.js';
import type { LLMMessage } from '../../../llm/types.js';
import type { SimWorldScenario } from '../types.js';

const messages: LLMMessage[] = [
  { role: 'user', content: [{ type: 'text', text: 'Earlier photo' }, { type: 'image', mediaType: 'image/png', base64: 'AAAA' }] },
  { role: 'assistant', content: 'I see it.' },
  { role: 'user', content: [
    { type: 'text', text: 'MARK:attach-wire Compare these.' },
    { type: 'image', mediaType: 'image/jpeg', base64: 'BBBB' },
    { type: 'audio', mediaType: 'audio/wav', base64: 'CCCC' },
    { type: 'video', mediaType: 'video/mp4', base64: 'DDDD' },
  ] },
];

const expectedMedia: AcpPromptBlock[] = [
  { type: 'image', mimeType: 'image/png', data: 'AAAA' },
  { type: 'image', mimeType: 'image/jpeg', data: 'BBBB' },
  { type: 'resource', resource: { uri: 'elanous://attachment/3', mimeType: 'audio/wav', blob: 'CCCC' } },
  { type: 'resource', resource: { uri: 'elanous://attachment/4', mimeType: 'video/mp4', blob: 'DDDD' } },
];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ACP-LLM-PR2-ATTACH',
  title: 'Native ACP routes deliver image history and embedded media',
  async run({ recorder, universeRoot }) {
    for (const backend of ['agy', 'claude'] as const) {
      const provider = `acp:${backend}`;
      const pool = new AcpLlmPool({
        ...ACP_LLM_BACKENDS[backend],
        spec: async () => ({
          id: 'fake-acp-llm', label: 'Synthetic ACP adapter', transport: 'acp' as const,
          command: process.execPath, args: [join(import.meta.dir, '../../../../test/fixtures/fake-acp-llm-server.ts')],
          npmPackage: '', npmVersion: '',
        }),
      }, {
        cwd: universeRoot,
        env: { FAKE_ACP_LLM_FLAVOR: backend },
        readRssMb: async () => 100,
      });
      _setAcpLlmInnerProviderForTest(backend, makeAcpLlmProvider(backend, { pool, installed: () => true }));
      try {
        const route = acpLlmProviderForModel(`${backend}:`);
        if (!route?.streamChat || route.name !== provider) {
          return { ok: false, diff: `Expected a native streaming route for ${backend}.` };
        }

        let reply = '';
        let finish: string | undefined;
        for await (const event of route.streamChat(messages, {})) {
          if (event.type === 'text') reply += event.delta;
          if (event.type === 'finish') finish = event.reason;
        }

        let blocks: AcpPromptBlock[];
        try {
          blocks = JSON.parse(reply);
        } catch {
          return { ok: false, diff: `${provider} did not return an attachment receipt.` };
        }
        recorder.event('acp-attach.receipt', { provider, blocks, finish });
        if (!Array.isArray(blocks)) return { ok: false, diff: `${provider} returned an invalid attachment receipt.` };
        const [prompt, ...media] = blocks;
        if (finish !== 'stop' || prompt?.type !== 'text' ||
            !prompt.text.includes('Earlier photo\n[image #1]') ||
            !prompt.text.includes('Compare these.\n[image #2]\n[audio #3: attachment elanous://attachment/3]\n[video #4: attachment elanous://attachment/4]') ||
            !isDeepStrictEqual(media, expectedMedia)) {
          return { ok: false, diff: `${provider} did not receive the expected attachment bytes and references.` };
        }
      } finally {
        _setAcpLlmInnerProviderForTest(backend, null);
        await pool.dispose();
      }
    }
    return { ok: true };
  },
}];
