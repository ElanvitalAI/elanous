// SHARED-PICTURE-IS-SEEN — the walk of 12-29 17:18: a picture from the phone's share sheet into a new chat without words, then
// «여기는 어디로 보이나요». The real share door and the real turn; only the provider's network is scripted. The picture itself
// must be in what leaves for the model, and no command may run and no question may be asked.
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { AcpTurnContext } from '../../../acp/server.js';
import { defaultAttachmentBaseDir, saveAttachmentBlob, tmpAttachmentDir } from '../../../boot/attachment-store.js';
import { createDaemonRunTurn, DaemonSessionHistory } from '../../../boot/daemon-runtime.js';
import { conversationAttachment } from '../../../browser-shared/browser-file-authority.js';
import { _resetKeyCacheForTests } from '../../../config.js';
import { handleShare } from '../../../share/share-door.js';
import { makeSessionStoreReadThrough, wireDaemonHistoryToStore } from '../../../nexus/api/session-history-mirror.js';
import { setUserConfigOverlay } from '../../../user-config/reader.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const id = 'SHARED-PICTURE-IS-SEEN';
const BYTES = Buffer.from('a-picture-of-a-beach');
const QUESTION = '여기는 어디로 보이나요';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id, title: 'A picture shared without words is seen by the model when the question comes',
  brainPath: { door: 'real', network: 'scripted', provider: 'scripted' },
  async run(ctx) {
    const fail = (reason: string) => simWorldFailure(reason, id);
    const folder = join(defaultAttachmentBaseDir(), `att-scene${ctx.seed}-shot`);
    const picture = join(folder, 'IMG_0596.JPG');
    const paper = join(folder, 'plan.txt');
    const before = { fetch: globalThis.fetch, key: process.env.GEMINI_API_KEY, mode: process.env.ELANOUS_LLM_MODE };
    const wires: string[] = [];
    let asked = 0;
    const tools: string[] = [];
    let uploaded: string | undefined;
    const overlay = setUserConfigOverlay(config => ({ ...config, llm: { ...config.llm, provider: 'gemini', model: 'gemini-2.5-flash', fallbackChain: [] }, chat: { ...config.chat, autoCompact: { ...config.chat.autoCompact, enabled: false } } }));
    try {
      mkdirSync(folder, { recursive: true });
      writeFileSync(picture, BYTES);
      writeFileSync(paper, 'plan');
      process.env.ELANOUS_LLM_MODE = 'real';
      process.env.GEMINI_API_KEY = 'AIza-synthetic';
      _resetKeyCacheForTests();
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        wires.push(String(init?.body ?? (input instanceof Request ? await input.text() : '')));
        return new Response(`data: ${JSON.stringify({ candidates: [{ content: { role: 'model', parts: [{ text: '바닷가로 보입니다.' }] }, finishReason: 'STOP' }] })}\n\n`, { headers: { 'content-type': 'text/event-stream' } });
      }) as typeof fetch;

      const history = new DaemonSessionHistory();
      // Each play shares anew: the door takes a key it has seen as the same share.
      const shared = await handleShare(new Request('http://localhost/v1/share', { method: 'POST', body: JSON.stringify({
        key: `scene-key-${ctx.seed}-${ctx.engine}`, to: { kind: 'new' }, things: [
          { kind: 'picture', title: 'IMG_0596.JPG', file: { id: 'att-scene-0001', name: 'IMG_0596.JPG', type: 'image/jpeg', size: BYTES.length } },
          { kind: 'file', title: 'plan.txt', file: { id: 'att-scene-0002', name: 'plan.txt', type: 'text/plain', size: 4 } },
        ] }) }), {
        filePath: (file) => (file === 'att-scene-0001' ? picture : paper), operational: () => false,
        inside: async (path, body) => {
          const chat = /^\/v1\/sessions\/store\/([^/]+)\/messages$/.exec(path)?.[1];
          if (!chat) return new Response('', { status: 404 });
          history.append(decodeURIComponent(chat), [body as { role: 'user'; content: string }]);
          return new Response('{}');
        },
      });
      const sent = await shared.json() as { id?: string; answers?: boolean };
      if (shared.status !== 200 || !sent.id || sent.answers !== false) return fail(`the share was not taken: ${shared.status}`);
      if (wires.length) return fail('a share without words started a turn');

      const daemon = createDaemonRunTurn(history, { tools: 'webterm', toolCwd: ctx.universeRoot, killNonDetachedPty: () => {} });
      const noop = async () => {};
      const say = async (line: string, kind?: string) => daemon({ sessionId: sent.id!, cwd: ctx.universeRoot, codexArgs: [], userText: line, promptBlocks: [{ type: 'text', text: line }], promptMeta: { elanous: { chatWidgets: true, ...(kind ? { inputSource: { kind } } : {}) } }, isAborted: () => false, push: noop, pushWithMeta: noop, pushToolCall: async (event: unknown) => { tools.push(JSON.stringify(event)); }, pushToolResult: noop, pushSessionUpdate: noop, pushUsage: noop, requestApproval: async () => { asked += 1; return 'allow-once'; } } as unknown as AcpTurnContext);

      await say(QUESTION);
      const first = wires.at(-1) ?? '';
      if (!first.includes(BYTES.toString('base64')) || !first.includes(QUESTION)) return fail('the model was asked without the picture');
      if (asked || tools.length) return fail(`a question or a tool came first: ${asked} ${tools.join(' ')}`);
      if (!conversationAttachment(sent.id, paper)) return fail('Read may not open the shared text file');
      if (history.get(sent.id).some((message) => Array.isArray(message.content) && message.content.some((block) => block.type === 'image'))) return fail('the picture was written into the kept history');

      await say('그 사진 다시 봐 주세요');
      if (!(wires.at(-1) ?? '').includes(BYTES.toString('base64'))) return fail('asked again later, the picture is gone');

      // PICTURE-GOES-WITH-A-LATER-QUESTION — the CEO's walk of 12-29: a turn broke off, the computer started again (/tmp is
      // empty, the service new), and hours later the chat is opened again and asked.
      // The histories as the service makes them: what is appended is saved, and a new one reads it back.
      const service = () => { const kept = new DaemonSessionHistory({ readThrough: makeSessionStoreReadThrough() }); wireDaemonHistoryToStore(kept); return kept; };
      const other = service();
      // Each file of a phone has its own folder in the store. This one was sent before the store left /tmp.
      const alone = join(tmpAttachmentDir(), `att-scene${ctx.seed}${ctx.engine}-view`, 'IMG_0596.JPG');
      mkdirSync(dirname(alone), { recursive: true });
      writeFileSync(alone, BYTES);
      const later = await handleShare(new Request('http://localhost/v1/share', { method: 'POST', body: JSON.stringify({
        key: `scene-later-${ctx.seed}-${ctx.engine}`, to: { kind: 'new' }, things: [{ kind: 'picture', title: 'IMG_0596.JPG', file: { id: 'att-scene-0001', name: 'IMG_0596.JPG', type: 'image/jpeg', size: BYTES.length } }] }) }), {
        filePath: () => alone, operational: () => false,
        inside: async (path, body) => {
          other.append(decodeURIComponent(/^\/v1\/sessions\/store\/([^/]+)\/messages$/.exec(path)![1]!), [body as { role: 'user'; content: string }]);
          return new Response('{}');
        },
      });
      const chat = (await later.json() as { id: string }).id;
      other.append(chat, [{ role: 'user', content: QUESTION }, { role: 'assistant', content: 'Try again' }]);
      rmSync(dirname(alone), { recursive: true, force: true });
      const restarted = createDaemonRunTurn(service(), { tools: 'webterm', toolCwd: ctx.universeRoot, killNonDetachedPty: () => {} });
      const askIn = async (run: typeof restarted, sessionId: string) => run({ sessionId, cwd: ctx.universeRoot, codexArgs: [], userText: QUESTION, promptBlocks: [{ type: 'text', text: QUESTION }], promptMeta: { elanous: { chatWidgets: true } }, isAborted: () => false, push: noop, pushWithMeta: noop, pushToolCall: async (event: unknown) => { tools.push(JSON.stringify(event)); }, pushToolResult: noop, pushSessionUpdate: noop, pushUsage: noop, requestApproval: async () => { asked += 1; return 'allow-once'; } } as unknown as AcpTurnContext);
      await askIn(restarted, chat);
      if (!(wires.at(-1) ?? '').includes(BYTES.toString('base64'))) return fail('after a restart the picture did not go with the question');
      if (asked || tools.length) return fail(`a question or a tool came first: ${asked} ${tools.join(' ')}`);
      // Another chat that only names the file gets no picture, and a picture nobody kept is said to be gone.
      const stranger = service();
      stranger.append(`stranger-${ctx.seed}`, [{ role: 'user', content: `[attached] ${alone}` }, { role: 'assistant', content: 'x' }]);
      await askIn(createDaemonRunTurn(stranger, { tools: 'webterm', toolCwd: ctx.universeRoot, killNonDetachedPty: () => {} }), `stranger-${ctx.seed}`);
      if ((wires.at(-1) ?? '').includes(BYTES.toString('base64'))) return fail('another chat was given the picture');
      const lost = join(defaultAttachmentBaseDir(), `att-lost${ctx.seed}-gone`, 'IMG_1.JPG');
      stranger.append(`stranger-${ctx.seed}`, [{ role: 'user', content: `[attached] ${lost}` }]);
      await askIn(createDaemonRunTurn(stranger, { tools: 'webterm', toolCwd: ctx.universeRoot, killNonDetachedPty: () => {} }), `stranger-${ctx.seed}`);
      if (!(wires.at(-1) ?? '').includes('사진 파일이 지워져서 다시 볼 수 없어요')) return fail('a lost picture was not said to be gone');

      // ATTACHMENTS-LEAVE-TMP — an upload of today lies beside the conversations: a restart and an emptied /tmp take nothing.
      const up = await saveAttachmentBlob({ blob: new Blob([BYTES]), filename: 'IMG_0600.JPG' });
      if (!up.ok) return fail(`the upload was not taken: ${up.reason}`);
      uploaded = dirname(up.entry.path);
      if (up.entry.path.startsWith(`${tmpAttachmentDir()}/`) || !up.entry.path.startsWith(`${defaultAttachmentBaseDir()}/`)) return fail(`a new upload lies in the wrong place: ${up.entry.path}`);
      const today = `today-${ctx.seed}-${ctx.engine}-${up.entry.id}`;
      service().append(today, [{ role: 'user', content: `[attached] ${up.entry.path}` }, { role: 'assistant', content: 'x' }]);
      rmSync(tmpAttachmentDir() + `/${up.entry.id}`, { recursive: true, force: true });
      await askIn(createDaemonRunTurn(service(), { tools: 'webterm', toolCwd: ctx.universeRoot, killNonDetachedPty: () => {} }), today);
      if (!(wires.at(-1) ?? '').includes(BYTES.toString('base64'))) return fail('a new upload did not go with the question after a restart');
      if (asked || tools.length) return fail(`a question or a tool came first: ${asked} ${tools.join(' ')}`);

      ctx.recorder.event('chat.shared-picture-is-seen', { turns: wires.length, asked });
      return { ok: true };
    } finally {
      setUserConfigOverlay(overlay);
      globalThis.fetch = before.fetch;
      if (before.mode === undefined) delete process.env.ELANOUS_LLM_MODE; else process.env.ELANOUS_LLM_MODE = before.mode;
      if (before.key === undefined) delete process.env.GEMINI_API_KEY; else process.env.GEMINI_API_KEY = before.key;
      _resetKeyCacheForTests();
      rmSync(folder, { recursive: true, force: true });
      if (uploaded) rmSync(uploaded, { recursive: true, force: true });
    }
  },
}];
