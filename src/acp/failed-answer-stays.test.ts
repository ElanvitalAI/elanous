// FAILED-ANSWER-STAYS — a person's question failed (the connected AI refused), the app was started again, and only the question stood
// there. The line that says why must be in the conversation when it is read again, and the model must not read it as an answer.
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as acp from '@agentclientprotocol/sdk';
import { createInProcessAcpBridge } from '../tui-client/acp-transport-local.js';
import { appendMessage, createSession, loadSession } from '../session/index.js';
import { toLLM } from '../session/chat.js';
import { keepWhileWriting, read } from './half-answer.js';
import { runAcpServer } from './server.js';
import type { AcpConnectionHandler, AcpTransportServer } from './transport/index.js';

let root: string;
const before = process.env.ELANOUS_SESSION_ROOT;
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'failed-answer-')); process.env.ELANOUS_SESSION_ROOT = root; });
afterEach(() => { if (before === undefined) delete process.env.ELANOUS_SESSION_ROOT; else process.env.ELANOUS_SESSION_ROOT = before; rmSync(root, { recursive: true, force: true }); });
const ask = (sessionId: string) => appendMessage(sessionId, { role: 'user', content: 'hello', ts: new Date().toISOString() });
const said = (sessionId: string) => loadSession(sessionId)!.messages.filter((m) => m.role === 'assistant');

/** One question over the app's own line; the engine saves the question, writes `words`, and fails. */
async function failingTurn(words: string): Promise<string> {
  const sessionId = createSession().id;
  const bridge = createInProcessAcpBridge();
  const stop = new AbortController();
  const close = async () => { try { await bridge.a.writable.close(); } catch { /* closed */ } };
  const server = runAcpServer({
    shutdownSignal: stop.signal, hasSession: (id) => loadSession(id) !== null,
    transportFactory: async (onConnection: AcpConnectionHandler): Promise<AcpTransportServer> => {
      void onConnection({ readable: bridge.a.readable, writable: bridge.a.writable, peerId: 'failed-test', close });
      return { kind: 'in-process', address: 'test://failed', close };
    },
    runTurn: async ({ push }) => { ask(sessionId); if (words) await push(words); throw new Error('LLM API 402: {"error":{"message":"Insufficient credits"}}'); },
  });
  const client = acp.client({ name: 'failed-test' })
    .onRequest(acp.methods.client.session.requestPermission, async () => ({ outcome: { outcome: 'cancelled' as const } }))
    .connect(acp.ndJsonStream(bridge.b.writable, bridge.b.readable));
  try {
    await client.agent.request(acp.methods.agent.initialize, { protocolVersion: 1, clientCapabilities: {} });
    await client.agent.request(acp.methods.agent.session.load, { sessionId, cwd: process.cwd(), mcpServers: [] });
    await expect(client.agent.request(acp.methods.agent.session.prompt, { sessionId, prompt: [{ type: 'text', text: 'hello' }] })).rejects.toThrow('Internal error');
  } finally { stop.abort(); await server; }
  return sessionId;
}

test('a question whose answer failed keeps the line that says so, and the model does not read it', async () => {
  const sessionId = await failingTurn('');
  expect(said(sessionId)).toMatchObject([{ answerFailure: 'spent', replyFailure: true, replyFinal: false, content: 'The connected AI has no allowance left. Wait until it renews, or connect another AI in Settings.' }]);
  expect(read(sessionId)).toEqual({ kind: 'missing' });
  expect(toLLM(loadSession(sessionId)!.messages)).toEqual([{ role: 'user', content: 'hello' }]);
});

test('the words that were already written stay as a half answer, with the reason', async () => {
  const sessionId = await failingTurn('The first half');
  expect(said(sessionId)).toMatchObject([{ content: 'The first half', answerFailure: 'spent', halfAnswer: { tools: [] } }]);
  expect(toLLM(loadSession(sessionId)!.messages).at(-1)).toEqual({ role: 'assistant', content: 'The first half' });
});

test('the first message of a new chat (not over that line) keeps it too, once', () => {
  const sessionId = createSession().id;
  const half = keepWhileWriting(sessionId);
  ask(sessionId);
  half.failed('sign-in');
  half.failed('sign-in');
  half.end();
  expect(said(sessionId).map((m) => m.answerFailure)).toEqual(['sign-in']);
});
