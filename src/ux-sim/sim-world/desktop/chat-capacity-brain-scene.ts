import { join } from 'node:path';
import { AcpLlmPool, defaultPoolPolicy } from '../../../llm/acp-llm/pool.js';
import { ACP_LLM_BACKENDS } from '../../../llm/acp-llm/backends.js';
import { makeAcpLlmProvider } from '../../../llm/acp-llm/provider.js';
import { testFakeLlmProvider } from '../../fake-llm.js';
import { bridgeCoreTurnToAcp } from '../../../acp/core-turn-bridge.js';
import { formatElanousUiEnvelope } from '../../../acp/elanous-extensions.js';
import type { AcpTurnContext } from '../../../acp/server.js';
import { observeChatCapacity } from '../../../../apps/pwa/src/test-devices/chat-context-capacity-scene.js';

/** A synthetic ACP brain runs through the actual provider, core turn and panel. */
export async function brainToPanel(root: string): Promise<string[]> {
  const base = ACP_LLM_BACKENDS.agy;
  const profile = { ...base, spec: async () => ({ id: 'fixture', label: 'fixture', command: 'bun', args: [join(process.cwd(), 'test/fixtures/fake-acp-llm-server.ts')], npmPackage: '', npmVersion: '', transport: 'acp' as const }), mcp: { ...base.mcp, transports: [] } };
  const pool = new AcpLlmPool(profile, { policy: { ...defaultPoolPolicy(16 * 1024 ** 3), startProbeMs: 3000, sessionOpenMs: 3000 }, env: { FAKE_ACP_LLM_STATE: root }, readRssMb: async () => 100 });
  const provider = makeAcpLlmProvider('agy', { pool, installed: () => true });
  const original = testFakeLlmProvider.streamChat;
  const oldMode = process.env.ELANOUS_LLM_MODE;
  process.env.ELANOUS_LLM_MODE = 'fake';
  testFakeLlmProvider.streamChat = provider.streamChat;
  try {
    return await observeChatCapacity(async receive => {
      const run = bridgeCoreTurnToAcp({ getMessages: () => [{ role: 'user', content: 'MARK:echo' }], getTools: () => [], dispatchTool: async () => null });
      await run({
        sessionId: 'scene-session', cwd: root, userText: 'MARK:echo', promptBlocks: [{ type: 'text', text: 'MARK:echo' }], isAborted: () => false,
        push: async () => {}, pushWithMeta: async () => {}, pushToolCall: async () => {}, pushToolResult: async () => {}, requestApproval: async () => 'deny-once',
        pushSessionUpdate: async (update: unknown) => { receive(update); },
        pushUsage: async (usage: Record<string, unknown>) => { receive({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: formatElanousUiEnvelope({ method: 'usage', payload: { ...usage, id: 'turn:scene' } }) } }); },
      } as unknown as AcpTurnContext);
    });
  } finally {
    testFakeLlmProvider.streamChat = original;
    if (oldMode === undefined) delete process.env.ELANOUS_LLM_MODE; else process.env.ELANOUS_LLM_MODE = oldMode;
    await pool.dispose();
  }
}
