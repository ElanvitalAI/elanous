import { isDeepStrictEqual } from 'node:util';
import { resolve } from 'node:path';
import { AcpAgent } from '../../../acp/client.js';
import { ACP_BACKENDS, type AcpBackendSpec } from '../../../acp/backend-registry.js';
import { readPromptUsage, readSessionUpdate, type AcpCallEvent } from '../../../llm/acp-llm/protocol.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

const cases = [
  { name: 'native-v2', shape: 'v2', refusesV2: false, version: 2 },
  { name: 'v1-fallback', shape: 'v1', refusesV2: false, version: 1 },
  { name: 'v1-retry', shape: 'v1', refusesV2: true, version: 1 },
] as const;

async function observeTurn(ctx: SimWorldScenarioContext, peer: typeof cases[number]) {
  const backendSpec: AcpBackendSpec = {
    id: 'sim-acp-shape',
    label: 'Synthetic ACP peer',
    command: process.execPath,
    args: [resolve(import.meta.dir, '../../../../test/fixtures/fake-acp-shape-server.ts')],
    npmPackage: '',
    npmVersion: '',
    transport: 'acp',
    protocolVersions: ACP_BACKENDS.claude!.protocolVersions,
  };
  const agent = new AcpAgent({
    backendId: backendSpec.id,
    backendSpec,
    cwd: ctx.universeRoot,
    env: {
      ACP_FAKE_SHAPE: peer.shape,
      ACP_FAKE_REFUSE_V2: peer.refusesV2 ? '1' : '0',
    },
    log: () => {},
  });
  try {
    await agent.start();
    const events: AcpCallEvent[] = [];
    const session = await agent.newSession();
    const result = await agent.prompt(session, [{ type: 'text', text: 'Summarize the first line.' }], update => {
      events.push(...readSessionUpdate(update).filter(event => event.type !== 'ignored'));
    });
    return {
      version: agent.negotiatedProtocolVersion,
      events,
      usage: readPromptUsage(result.usage, undefined, result.stopReason),
    };
  } finally {
    await agent.stop();
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ACP-SDK-UPGRADE-V2',
  title: 'Native ACP v2 and legacy fallback deliver the same LLM turn',
  async run(ctx) {
    let passed = 0;
    for (const peer of cases) {
      ctx.recorder.step(peer.name);
      const actual = await observeTurn(ctx, peer);
      const expected = {
        version: peer.version,
        events: [
          { type: 'thought' },
          { type: 'tool', id: 'call_1', status: 'in_progress', label: 'Read README.md' },
          { type: 'tool', id: 'call_1', status: 'completed', label: null },
          { type: 'text', delta: 'The README opens ' },
          { type: 'text', delta: 'with the brand mark.' },
          { type: 'usage_window', used: 4096, size: 200000 },
        ],
        usage: { inputTokens: 1200, outputTokens: 34, stopReason: 'end_turn' },
      };
      const ok = isDeepStrictEqual(actual, expected);
      ctx.recorder.event('acp-sdk-upgrade.turn', { peer: peer.name, ok, actual });
      if (ok) passed++;
      else return { ok: false, reason: `${peer.name} turn diverged`, diff: JSON.stringify({ expected, actual }) };
    }
    ctx.recorder.event('simkit.metric', { checks: cases.length, passed });
    return { ok: true };
  },
}];
