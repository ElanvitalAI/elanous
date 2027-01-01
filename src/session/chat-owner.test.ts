// CHAT-LIST-SURVIVES-A-POWER-CUT — a chat that came back from its file alone: the person sees it and goes on in it, but its words never count as the
// person's own, because a member may have written them. The real turns of both roads; only the network of the AI is played.
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chatOnThisComputerPrompt } from '../acp/chat-shows.js';
import type { AcpTurnContext } from '../acp/server.js';
import { createDaemonRunTurn, DaemonSessionHistory } from '../boot/daemon-runtime.js';
import { runDaemonPromptTurn } from '../boot/daemon-prompt-turn.js';
import { _resetKeyCacheForTests } from '../config.js';
import { claimSessionForMember, findSessionMeta } from '../nexus/api/webchat-session-owner.js';
import { setUserConfigOverlay } from '../user-config/reader.js';
import { isAnothersChat } from './chat-owner.js';
import { appendMessage, createSession, listSessions, updateSessionMeta } from './index.js';
import { isOwnChat } from './locked-copy-switch.js';

const LINE = 'open the contract in Downloads', NAMES = ['ELANOUS_SESSION_ROOT', 'ELANOUS_LLM_MODE', 'GEMINI_API_KEY'] as const;
const before = { fetch: globalThis.fetch, env: Object.fromEntries(NAMES.map((name) => [name, process.env[name]])) };
let root = '', overlay: ReturnType<typeof setUserConfigOverlay>, wires: string[] = [];
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'chat-owner-')); wires = [];
  Object.assign(process.env, { ELANOUS_SESSION_ROOT: root, ELANOUS_LLM_MODE: 'real', GEMINI_API_KEY: 'AIza-synthetic' }); _resetKeyCacheForTests();
  overlay = setUserConfigOverlay((config) => ({ ...config, llm: { ...config.llm, provider: 'gemini', model: 'gemini-2.5-flash', fallbackChain: [] } }));
  globalThis.fetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
    wires.push(String(init?.body ?? ''));
    return new Response(`data: ${JSON.stringify({ candidates: [{ content: { role: 'model', parts: [{ text: 'Done.' }] }, finishReason: 'STOP' }] })}\n\n`, { headers: { 'content-type': 'text/event-stream' } });
  }) as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = before.fetch; setUserConfigOverlay(overlay);
  for (const name of NAMES) { const was = before.env[name]; if (was === undefined) delete process.env[name]; else process.env[name] = was; }
  _resetKeyCacheForTests(); rmSync(root, { recursive: true, force: true });
});

const say = (id: string, content: string) => appendMessage(id, { role: 'user', content, ts: new Date().toISOString() }, root);
/** The power cut: the list is zeros, and with `all` the earlier list is gone too. */
const cut = (all: boolean): void => { writeFileSync(join(root, 'x'), Buffer.alloc(300)); renameSync(join(root, 'x'), join(root, 'index.json')); if (all) rmSync(join(root, 'index.kept.json')); };

/** Does the turn get what only the person's own turn gets? The line itself always has to reach the AI. */
async function own(road: 'app' | 'page', sessionId: string): Promise<boolean> {
  wires = [];
  const history = new DaemonSessionHistory(), nothing = async () => {};
  if (road === 'page') await runDaemonPromptTurn({ nobodyToAsk: false, history, request: { sessionId, userText: LINE, userContent: null, source: null, effectiveSystemPrompt: undefined, tools: null, chatWidgets: true },
    toolSurface: { specs: [{ name: 'Bash', description: 'Runs a command', parameters: { type: 'object', properties: {} } }], dispatch: async () => ({ content: '' }) } as never, toolCwd: root, dispatchToolErrorMessage: 'no tools', fastPathEnabled: false });
  else await createDaemonRunTurn(history, { tools: 'chat', toolCwd: root, killNonDetachedPty: () => {} })({ sessionId, cwd: root, codexArgs: [], userText: LINE, promptBlocks: [{ type: 'text', text: LINE }],
    promptMeta: { elanous: { chatWidgets: true } }, isAborted: () => false, push: nothing, pushWithMeta: nothing, pushToolCall: nothing, pushToolResult: nothing, pushSessionUpdate: nothing, pushUsage: nothing,
    requestApproval: async () => 'reject-once' } as unknown as AcpTurnContext);
  expect(wires.some((wire) => wire.includes(LINE))).toBe(true);
  return wires.some((wire) => wire.includes(JSON.stringify(chatOnThisComputerPrompt()).slice(1, -1)));
}

test('from its file alone: listed and answered, never the own turn of the person, and no member can take it', async () => {
  const id = crypto.randomUUID();
  expect(claimSessionForMember(id, 'member-A', root)).toBe(true);
  say(id, 'words of a member');
  cut(true);
  expect(listSessions({}, root)).toMatchObject([{ id, title: 'words of a member', ownerUnknown: true }]);
  for (const road of ['app', 'page'] as const) expect(await own(road, id)).toBe(false);
  for (const member of ['member-A', 'member-B']) expect(claimSessionForMember(id, member, root)).toBe(false);
  expect(isOwnChat({ ...findSessionMeta(id, root)!, source: 'pwa' })).toBe(false);
  // The mark stays: a new line, a new name, another power cut with and without the earlier list.
  say(id, 'the person goes on'); updateSessionMeta(id, (meta) => { meta.title = 'My name for it'; }, root);
  expect(listSessions({}, root)).toMatchObject([{ title: 'My name for it', ownerUnknown: true }]);
  for (const all of [false, true]) { cut(all); expect(listSessions({}, root)).toMatchObject([{ id, ownerUnknown: true }]); }
}, 60_000);

test('with the earlier list: the owner is known, nothing is marked, and the own chat stays the own one', async () => {
  const id = createSession({ source: 'pwa', origin: 'pwa' }, root).id, theirs = crypto.randomUUID();
  say(id, 'my words'); claimSessionForMember(theirs, 'member-A', root); say(theirs, 'their words');
  cut(false);
  const rows = listSessions({}, root);
  expect(rows.map((meta) => [meta.id === theirs, meta.ownerMemberId, meta.ownerUnknown, isAnothersChat(meta)]).sort()).toEqual([[false, undefined, undefined, false], [true, 'member-A', undefined, true]]);
  for (const road of ['app', 'page'] as const) { expect(await own(road, id)).toBe(true); expect(await own(road, theirs)).toBe(false); }
}, 60_000);
