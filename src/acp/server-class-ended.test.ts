// CLASS-RELAY-REVOKE-FEEDBACK — the desktop chat's real ACP path: runAcpServer over the in-process ACP client, its runTurn = the
// daemon's wrapping (withClassCreditNotice) of the real core-turn bridge, the core turn's result mocked at its boundary. A refused
// class key that ended (auth_rejected 401) answers with the plain notice (end_turn); with no ended seat the failure stays. The
// notice language: the person's words, else LANG, else the machine locale (isolated).
import { afterEach, expect, mock, spyOn, test } from 'bun:test';
import * as acp from '@agentclientprotocol/sdk';
import * as core from '../core-turn/run-core-turn.js';
import { classEndedNotice, classLocale } from '../kit/compute-grant/class-ended.js';
import { createInProcessAcpBridge } from '../tui-client/acp-transport-local.js';
import { withClassCreditNotice } from './class-credit-turn.js';
import { bridgeCoreTurnToAcp } from './core-turn-bridge.js';
import { runAcpServer } from './server.js';
import type { AcpConnectionHandler, AcpTransportServer } from './transport/index.js';

const savedLang = process.env.LANG;
afterEach(() => {
  mock.restore();
  if (savedLang === undefined) delete process.env.LANG; else process.env.LANG = savedLang;
});

type Notice = (failure: string, locale: string | null) => Promise<string | null>;

async function session(notice: Notice, machineLocale = () => 'en-US') {
  const bridge = createInProcessAcpBridge();
  const abort = new AbortController();
  const texts: string[] = [];
  const runTurn = withClassCreditNotice(bridgeCoreTurnToAcp({ getMessages: () => [{ role: 'user', content: 'hi' }], getTools: () => [], dispatchTool: async () => ({}), onTurnComplete: () => {} }), { notice, machineLocale });
  const server = runAcpServer({
    shutdownSignal: abort.signal,
    transportFactory: async (onConnection: AcpConnectionHandler): Promise<AcpTransportServer> => {
      void onConnection({ readable: bridge.a.readable, writable: bridge.a.writable, peerId: 'class-ended', close: async () => { try { await bridge.a.writable.close(); } catch {} } });
      return { kind: 'in-process', address: 'test://class-ended', close: async () => { try { await bridge.a.writable.close(); } catch {} } };
    },
    runTurn,
  });
  const client = acp.client({ name: 'test' })
    .onNotification(acp.methods.client.session.update, ({ params }) => {
      const u = params.update as unknown as { sessionUpdate: string; content?: { text?: string } };
      if (u.sessionUpdate === 'agent_message_chunk' && u.content?.text) texts.push(u.content.text);
    })
    .onRequest(acp.methods.client.session.requestPermission, async () => ({ outcome: { outcome: 'cancelled' as const } }))
    .connect(acp.ndJsonStream(bridge.b.writable, bridge.b.readable));
  await client.agent.request(acp.methods.agent.initialize, { protocolVersion: 1, clientCapabilities: {} });
  const { sessionId } = await client.agent.request(acp.methods.agent.session.new, { cwd: process.cwd(), mcpServers: [] });
  const prompt = (text: string) => client.agent.request(acp.methods.agent.session.prompt, { sessionId, prompt: [{ type: 'text', text }] });
  return { prompt, texts, close: async () => { abort.abort(); await server; } };
}

const turnEnds = (result: Record<string, unknown>) => spyOn(core, 'runCoreTurn').mockResolvedValue(result as unknown as Awaited<ReturnType<typeof core.runCoreTurn>>);
// the real sentence for the locale it was given (the seat-store side is proven by meta-api-class-ended / CLASS-CREDIT-ENDED)
const realNotice = (asked: Array<{ failure: string; locale: string | null }>): Notice => async (failure, locale) => {
  asked.push({ failure, locale });
  return classEndedNotice(classLocale(locale), 'withdrawn', 'Class');
};

test('auth_rejected (401) on a withdrawn class key → the Korean notice (Hangul words), end_turn, pushed once', async () => {
  const asked: Array<{ failure: string; locale: string | null }> = [];
  turnEnds({ stopReason: 'auth_rejected', finalText: '', errorMessage: 'openrouter HTTP 401 · User not found.' });
  const s = await session(realNotice(asked));
  try {
    const r = await s.prompt('고마워');
    expect(r.stopReason).toBe('end_turn');
    expect(s.texts.join('')).toStartWith('강사가 이 수업 세션을 종료했습니다(Class).');
    expect(s.texts.join('')).not.toMatch(/openrouter|HTTP|401/);
    expect(asked).toHaveLength(1);
    expect(asked[0]!.failure).toStartWith('401 ');
  } finally { await s.close(); }
});

test('no LANG on a Korean machine (locale ko-KR) → the Korean notice · LANG en_US → English', async () => {
  delete process.env.LANG;
  turnEnds({ stopReason: 'auth_rejected', finalText: '', errorMessage: 'openrouter HTTP 401' });
  const ko = await session(realNotice([]), () => 'ko-KR');
  try {
    await ko.prompt('thanks');
    expect(ko.texts.join('')).toStartWith('강사가 이 수업 세션을 종료했습니다');
  } finally { await ko.close(); }
  process.env.LANG = 'en_US.UTF-8';
  const en = await session(realNotice([]), () => 'ko-KR');
  try {
    await en.prompt('thanks');
    expect(en.texts.join('')).toStartWith('Your instructor ended this class session');
  } finally { await en.close(); }
});

test('no ended class seat → the refusal keeps its failure · a quiet `error` turn keeps its quiet end', async () => {
  turnEnds({ stopReason: 'auth_rejected', finalText: '', errorMessage: 'Codex API 401' });
  const s = await session(async () => null);
  try {
    const failed = await s.prompt('again').then(() => false, () => true);
    expect(failed).toBe(true);
    expect(s.texts.join('')).toBe('');
    mock.restore();
    turnEnds({ stopReason: 'error', finalText: '', errorMessage: 'stream stalled' });
    const quiet = await s.prompt('again');
    expect(quiet.stopReason).toBe('end_turn');
  } finally { await s.close(); }
});
