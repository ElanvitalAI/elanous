// The real listener with real keys, the real chat server and its real Bash tool, which goes through the closed place where a computer has one. Made up: the files
// and the two plain clients, which answer without any page.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { acpApprovalGatedDispatch } from '../../../acp/core-turn-bridge.js';
import type { FingerAsk } from '../../../auth/finger-proof.js';
import { runAcpServer } from '../../../acp/server.js';
import type { AcpConnectionHandler } from '../../../acp/transport/index.js';
import { CLOSED_PLACE_ELSEWHERE } from '../../../shell-primitive/closed-place.js';
import { toolSurface } from '../../../boot/daemon-tools/index.js';
import type { DaemonToolDispatchCtx } from '../../../boot/daemon-tools/types.js';
import { claimPhoneInvite, makePhoneInvite } from '../../../auth/phone-keys.js';
import { buildNexusWsBridgeAuth } from '../../../nexus/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { shareWorld } from './share-needs-the-key.js';

export interface Ask { readonly id: unknown; readonly needsFinger: boolean; readonly finger?: FingerAsk; readonly plain?: { readonly en: string; readonly ko: string }; readonly options: readonly { readonly optionId: string; readonly kind: string }[] }
export const until = async <T>(find: () => T | undefined | false, what: string): Promise<T> => { for (let n = 0; n < 500; n += 1) { const got = find(); if (got) return got; await Bun.sleep(10); } throw new Error(`not within five seconds: ${what}`); };

/** A client without a page: it says what it wants, as somebody with a stolen key would. */
export async function chat(base: string, key: string) {
  const ws = new WebSocket(`${base.replace('http', 'ws')}/v1/acp`, { headers: { authorization: `Bearer ${key}` } } as never), asks: Ask[] = [], answers = new Map<unknown, { result?: Record<string, unknown>; error?: unknown }>(); let n = 0;
  ws.binaryType = 'arraybuffer';
  ws.onmessage = (m) => { for (const line of (typeof m.data === 'string' ? m.data : new TextDecoder().decode(m.data as ArrayBuffer)).split('\n')) { if (!line.trim()) continue; const d = JSON.parse(line);
    if (d.method === 'session/request_permission') asks.push({ id: d.id, needsFinger: d.params._meta?.elanousNeedsFinger === true, finger: d.params._meta?.elanousFinger, plain: d.params._meta?.elanousApprovalPlain, options: d.params.options }); else if (d.id !== undefined && !d.method) answers.set(d.id, d); } };
  await until(() => ws.readyState === 1, 'the chat opens');
  const send = (body: object): void => ws.send(`${JSON.stringify({ jsonrpc: '2.0', ...body })}\n`);
  const call = async (method: string, params: object) => { const id = `c${n += 1}`; send({ id, method, params }); const got = await until(() => answers.get(id), method); if (got.error) throw new Error(`${method}: ${JSON.stringify(got.error)}`); return got.result!; };
  await call('initialize', { protocolVersion: 1, clientCapabilities: {} });
  return { asks, call, send, close: () => ws.close(), say: (ask: Ask, kind: string, finger?: object) => { const option = ask.options.find((o) => o.kind === kind); assert.ok(option, kind); send({ id: ask.id, result: { outcome: { outcome: 'selected', optionId: option.optionId }, ...(finger ? { _meta: { elanousFinger: finger } } : {}) } }); } };
}

/** The real listener and chat server; one turn runs one command in `folder`. `ran`: what really ran there, outside the closed place.
 *  `tools`: a tool that this computer does not have (PowerShell of Windows), behind the same questions. */
export async function chatWorld(root: string, folder = join(root, 'my-folder'), tools: Record<string, (args: Record<string, unknown>, ctx: DaemonToolDispatchCtx) => Promise<unknown>> = {}) {
  let said = ''; const surface = toolSurface('chat'); for (const one of [root, folder]) mkdirSync(one, { recursive: true });
  const abort = new AbortController(), ran: string[] = []; let command = '', call: readonly [string, object] = ['Bash', {}], calls = 0, accept!: (h: AcpConnectionHandler) => void;
  const accepted = new Promise<AcpConnectionHandler>((resolve) => { accept = resolve; });
  const server = runAcpServer({ shutdownSignal: abort.signal, hasSession: () => true,
    transportFactory: async (handler) => { accept(handler); return { kind: 'websocket', address: 'loopback', close: async () => {} }; },
    runTurn: async (turn) => {
      const now = command, signal = new AbortController().signal;
      const gated = acpApprovalGatedDispatch(turn, (name, args) => (tools[name] ?? ((given, ctx) => surface.dispatch(name, given, ctx)))(args as Record<string, unknown>, { cwd: folder, signal, sessionId: turn.sessionId }), signal);
      const once = async () => await gated(...call as readonly [string, never], { callId: `call-${calls += 1}` } as never) as { exitCode?: number; sandboxed?: boolean; note?: string };
      let done = await once(); if (done.note === CLOSED_PLACE_ELSEWHERE) done = await once(); // the AI is told to try again, and does
      said = JSON.stringify(done);
      if (done.exitCode === 0 && done.sandboxed === false) ran.push(now);
    } });
  const w = await shareWorld(root, (key) => buildNexusWsBridgeAuth(key, { configDir: root }).wsAuthVerifier!, await accepted);
  return { ...w, ran, folder, said: () => said, has: (file: string) => existsSync(join(folder, file)),
    nextCall: (tool: string, args: object) => { command = tool; call = [tool, args]; },
    nextCommand: (text: string) => { command = text; call = ['Bash', { command: text }]; for (const file of text.match(/\b(?:old|my)-\w+\.txt/g) ?? []) writeFileSync(join(folder, file), 'made up\n'); }, stop: async () => { w.stop(); abort.abort(); await server; } };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PHONE-CHAT-YES-IS-REFUSED-HERE',
  title: 'A yes to a deletion that comes with the key of a phone is refused by the computer itself; a no stays free, and the computer answers as before',
  async run(ctx) {
    const root = ctx.universeRoot, w = await chatWorld(root), { ran, has } = w, open: { close(): void }[] = [];
    try {
      const key = claimPhoneInvite(makePhoneInvite({ dir: root }).code, 'iPhone', { dir: root })!.key;
      const computer = await chat(w.own, w.key), phone = await chat(w.own, key); open.push(computer, phone);
      const { sessionId } = await computer.call('session/new', { cwd: root, mcpServers: [] }) as { sessionId: string };
      await phone.call('session/load', { sessionId, cwd: root, mcpServers: [] });
      const turn = (text: string) => { w.nextCommand(text); const p = phone.asks.length, c = computer.asks.length, done = phone.call('session/prompt', { sessionId, prompt: [{ type: 'text', text: 'go' }], _meta: { elanous: { chatWidgets: true } } });
        void done.catch(() => undefined); return { done, asks: async () => ({ onPhone: await until(() => phone.asks[p], `the question on the phone: ${text}`), onComputer: await until(() => computer.asks[c], 'the question on the computer') }), again: () => until(() => phone.asks[p + 1], 'the question comes back to the phone') }; };

      // A yes of the phone to a deletion does nothing; the question stays and the computer's yes counts.
      const first = turn('rm old-photos.txt'), one = await first.asks(); assert.equal(one.onPhone.needsFinger, true);
      phone.say(one.onPhone, 'allow_once'); await first.again(); assert.deepEqual(ran, [], 'nothing ran on the word of the phone'); assert.ok(has('old-photos.txt'));
      computer.say(one.onComputer, 'allow_once'); await first.done; assert.deepEqual(ran, ['rm old-photos.txt']); assert.ok(!has('old-photos.txt'), 'gone after the yes');
      // Refused, then a no from the same phone: free, and it ends the question.
      const second = turn('rm old-films.txt'), two = await second.asks();
      phone.say(two.onPhone, 'allow_once'); phone.say(await second.again(), 'reject_once'); await second.done; assert.equal(ran.length, 1); assert.ok(has('old-films.txt'), 'the no kept it');
      // What can be taken back is answered on the phone as before.
      const third = turn('echo more >> my-notes.txt'), three = await third.asks(); assert.equal(three.onPhone.needsFinger, false);
      phone.say(three.onPhone, 'allow_once'); await third.done; assert.deepEqual(ran, ['rm old-photos.txt', 'echo more >> my-notes.txt']);
      // A program that says yes again and again is not asked for ever, and still gets nothing.
      const fourth = turn('rm old-songs.txt'), four = await fourth.asks(), from = phone.asks.length - 1;
      for (let k = 0; k < 4; k += 1) phone.say(await until(() => phone.asks[from + k], `question ${k + 1}`), 'allow_once');
      await Bun.sleep(150); assert.equal(phone.asks.length, from + 4); assert.equal(ran.length, 2);
      computer.say(four.onComputer, 'reject_once'); await fourth.done; assert.equal(ran.length, 2);
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error), 'PHONE-CHAT-YES-IS-REFUSED-HERE'); }
    finally { for (const one of open) one.close(); await w.stop(); }
  },
}];
