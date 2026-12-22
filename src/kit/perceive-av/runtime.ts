import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { policiesDir } from '../ops-values/reader.js';
import { AcpAgent } from '../../acp/client.js';
import { getSecretAsync, selectBackendFromConfig } from '../../nexus/config/secrets/index.js';
import type { ContentBlock } from '@agentclientprotocol/sdk';
import type { PerceptionPolicy, Recording } from './index.js';

export interface PerceptionIO {
  policy(): unknown;
  secret(id: string): Promise<string | undefined>;
  frames(p: PerceptionPolicy, input: Recording, prompt: string): Promise<string>;
  fetch(url: string, init: RequestInit): Promise<Response>;
}
export const perceptionIO: PerceptionIO = {
  policy: () => parse(readFileSync(join(policiesDir(), 'multimodal-perception.yaml'), 'utf8')),
  async secret(id) { selectBackendFromConfig(); return getSecretAsync(id); },
  fetch: (...args) => globalThis.fetch(...args),
  async frames(p, input, prompt) {
    const agent = new AcpAgent({ backendId: p.cli.backend, cwd: process.cwd(), permissionApprover: async () => false, log: () => {} });
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([(async () => {
        await agent.start();
        const session = await agent.newSession();
        if (!(await agent.selectSessionModel(session, p.cli.model))) throw Error('model unavailable');
        const blocks: ContentBlock[] = [{ type: 'text', text: prompt }];
        for (const f of input.frames) blocks.push({ type: 'text', text: `Time: ${f.at}s` },
          { type: 'image', mimeType: f.mime, data: f.data });
        let text = '';
        const result = await agent.prompt(session, blocks, u => {
          if (u.sessionUpdate === 'agent_message_chunk' && u.content.type === 'text') text += u.content.text;
        });
        if (result.stopReason !== 'end_turn') throw Error('incomplete frame analysis');
        return text;
      })(), new Promise<never>((_, reject) => { timer = setTimeout(() => reject(Error('CLI timeout')), p.timeout_ms); })]);
    } finally { clearTimeout(timer); await agent.stop(); }
  },
};

/** Files are caller-owned uploads; this adapter neither captures nor silently uploads media. */
export async function responses(p: PerceptionPolicy, input: Recording, prompt: string, key: string, io: PerceptionIO) {
  const content: unknown[] = [{ type: 'input_text', text: prompt }];
  if (input.kind === 'frames') for (const frame of input.frames) content.push(
    { type: 'input_text', text: `Time: ${frame.at}s` },
    { type: 'input_image', image_url: `data:${frame.mime};base64,${frame.data}` });
  else content.push(input.kind === 'audio' ? { type: 'input_audio', file_id: input.file_id }
    : { type: 'input_video_reference', execution: 'server', file_id: input.file_id });
  const response = await io.fetch(p.api.endpoint, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(p.timeout_ms),
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: p.api.model, service_tier: 'default', store: false, max_output_tokens: p.api.output_tokens,
      max_tool_calls: p.api.tool_calls, tools: input.kind === 'video' ? [{ type: 'video_read', execution: 'server' }] : [],
      input: [{ role: 'user', content }] }) });
  if (!response.ok) throw Error('provider request failed'); // Never echo a provider body or credential.
  const body = await response.json() as { usage?: { input_tokens: number; output_tokens: number }; output?: Array<{ content?: Array<{ type: string; text?: string }> }> };
  return { usage: body.usage, text: body.output?.flatMap(o => o.content ?? []).filter(c => c.type === 'output_text').map(c => c.text ?? '').join('') ?? '' };
}
