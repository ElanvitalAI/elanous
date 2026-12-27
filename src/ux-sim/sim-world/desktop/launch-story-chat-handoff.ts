import { createDaemonRunTurn, DaemonSessionHistory } from '../../../boot/daemon-runtime.js';
import type { AcpTurnContext } from '../../../acp/server.js';
import { createSession } from '../../../session/index.js';
import { listWorks, readPage, readWork } from '../../../works/works.js';
import { runChatTurnAcp } from '../../../../apps/pwa/src/lib/chat-runtime.js';
import type { AcpConnection, AcpFrame, AcpFrameHandler } from '../../../../apps/pwa/src/lib/daemon-client.js';

/** Runs in a fresh process: session and configuration paths are captured on import. */
export async function launchStoryChatHandoff(root: string, line: string) {
  process.env.ELANOUS_TEST_FAKE_LLM = '1';
  process.env.ELANOUS_TEST_FAKE_LLM_RESPONSE = '```html-page\n<!doctype html><html lang="en"><head><title>Oak Salon</title></head><body><h1>Oak Salon</h1></body></html>\n```';
  delete process.env.ELANOUS_TEST_FAKE_LLM_TOOL_CALL;
  const history = new DaemonSessionHistory();
  const run = createDaemonRunTurn(history, { tools: 'chat', toolCwd: root });
  const session = createSession();
  const results: Array<{ name: string; result: unknown }> = [];
  let listener: AcpFrameHandler | undefined;
  const emit = (update: Record<string, unknown>) => listener?.({ kind: 'sessionUpdate', method: 'session/update', params: { sessionId: session.id, update } } as AcpFrame);
  const noop = async () => {};
  const acp = {
    on: (_kind: string, cb: AcpFrameHandler) => { listener = cb; return () => { listener = undefined; }; },
    send: async (method: string, params: { sessionId: string; prompt: Array<{ type: string; text: string }> }) => {
      if (method !== 'session/prompt') throw new Error(`Unexpected ACP method ${method}`);
      await run({ sessionId: params.sessionId, cwd: root, codexArgs: [], userText: params.prompt.map(block => block.text).join('\n'), promptBlocks: params.prompt, audience: 'operator', isAborted: () => false,
        push: async chunk => emit({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: chunk } }),
        pushWithMeta: async (chunk, meta) => emit({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: chunk }, _meta: meta }),
        pushToolCall: async call => emit({ sessionUpdate: 'tool_call', toolCallId: call.id, title: call.name }),
        pushToolResult: async call => { results.push(call); emit({ sessionUpdate: 'tool_call_update', toolCallId: call.id, status: 'completed', rawOutput: call.result }); },
        pushSessionUpdate: noop, pushUsage: noop, requestApproval: async () => 'allow-once' } as AcpTurnContext);
      return { stopReason: 'end_turn' };
    },
  } as unknown as AcpConnection;
  const options = { sessionId: session.id, provider: '', client: {} as never, setSessionId: () => {} };
  await runChatTurnAcp(acp, line, options);
  const bookingLine = 'Add a booking part to the page';
  process.env.ELANOUS_TEST_FAKE_LLM_RESPONSE = 'The booking page is ready.';
  process.env.ELANOUS_TEST_FAKE_LLM_TOOL_CALL = JSON.stringify({
    when: bookingLine, name: 'PagePart', args: { kind: 'booking', title: 'Book a visit' },
  });
  const turn = await runChatTurnAcp(acp, bookingLine, options);
  const result = results.find(item => item.name === 'PagePart')?.result as { workId?: string } | undefined;
  if (!result?.workId) throw new Error(`PagePart did not produce a work: ${JSON.stringify(results)}`);
  await runChatTurnAcp(acp, bookingLine, options);
  const repeated = results.filter(item => item.name === 'PagePart').at(-1)?.result as { workId?: string } | undefined;
  const work = readWork(root, result.workId);
  const page = readPage(root, result.workId);
  const visible = JSON.stringify(turn.message.blocks ?? []);
  return { parts: work?.parts.map(part => ({ kind: part.kind, title: part.title })) ?? [], page, visible,
    workId: result.workId, repeatedWorkId: repeated?.workId, workCount: listWorks(root).length };
}
