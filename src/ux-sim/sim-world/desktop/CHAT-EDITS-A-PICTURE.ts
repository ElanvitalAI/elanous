// CHAT-EDITS-A-PICTURE — «make the red cup blue» with a shared picture. 01-01: that turn answered «I will do it when you allow it in the
// chat», and no chat could. The real share door, prompt door, turn and tool; the model's network is scripted, and Codex and Google's
// `agy` are small programs of this universe that leave a picture where the real ones leave theirs.
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';
import { markShared } from '../../../acp/nobody-to-ask.js';
import { defaultAttachmentBaseDir } from '../../../boot/attachment-store.js';
import { DaemonSessionHistory } from '../../../boot/daemon-runtime.js';
import { toolSurface } from '../../../boot/daemon-tools/index.js';
import { _resetKeyCacheForTests } from '../../../config.js';
import { handleChatFile, CHAT_FILE_PATH } from '../../../nexus/api/chat-file-route.js';
import { wireDaemonHistoryToStore } from '../../../nexus/api/session-history-mirror.js';
import { handleSessionsStoreGet } from '../../../nexus/api/sessions-store.js';
import { handlePromptStreamPost } from '../../../nexus/api/meta-api.js';
import { handleShare } from '../../../share/share-door.js';
import { loadSession } from '../../../session/index.js';
import { setUserConfigOverlay } from '../../../user-config/reader.js';
import { madePictureFromOutput, type MadePicture } from '../../../works/made-picture.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const id = 'CHAT-EDITS-A-PICTURE', THREAD = '0a1b2c3d-1111-4222-8333-444455556666';
const flat = (r: number, g: number, b: number, width = 64): Promise<Buffer> => sharp({ create: { width, height: 48, channels: 3, background: { r, g, b } } }).png().toBuffer();

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id, title: 'A picture handed over is changed at an account the person has, and never promised for later',
  brainPath: { door: 'real', network: 'scripted', provider: 'scripted' },
  async run(ctx) {
    const fail = (reason: string) => simWorldFailure(reason, id);
    const home = join(ctx.universeRoot, `home-${ctx.seed}-${ctx.engine}`), bin = join(home, '.local', 'bin'), images = join(home, 'images'), brain = join(home, '.gemini', 'antigravity-cli');
    const log = join(home, 'calls.txt'), folders: string[] = [];
    const names = ['HOME', 'GEMINI_API_KEY', 'ELANOUS_LLM_MODE', 'ELANOUS_BOOTH_CODEX_BIN', 'ELANOUS_BOOTH_CODEX_IMAGE_DIR'] as const;
    const before = Object.fromEntries(names.map((name) => [name, process.env[name]])), realFetch = globalThis.fetch;
    const red = await flat(200, 20, 20), blue = await flat(20, 20, 200, 80), green = await flat(20, 160, 20, 96);
    let calls: { name: string; args: Record<string, unknown> }[] = [], wires: string[] = [];
    const overlay = setUserConfigOverlay(config => ({ ...config, llm: { ...config.llm, provider: 'gemini', model: 'gemini-2.5-flash', fallbackChain: [] }, chat: { ...config.chat, autoCompact: { ...config.chat.autoCompact, enabled: false } } }));
    const program = (path: string, lines: string[]): void => { writeFileSync(path, ['#!/bin/sh', ...lines, ''].join('\n')); chmodSync(path, 0o755); };
    const codex = (signedIn: boolean, draws = true): void => program(join(bin, 'codex'), [
      'case " $* " in', `  *" login status "*) ${signedIn ? 'echo "Logged in using ChatGPT"; exit 0' : 'echo "Not logged in"; exit 1'};;`, 'esac',
      `echo codex >> '${log}'`, ...(draws ? [`mkdir -p '${images}/${THREAD}'`, `cp '${home}/blue.png' '${images}/${THREAD}/ig_1.png'`] : []),
      `echo '{"type":"thread.started","thread_id":"${THREAD}"}'`]);
    /** One shared picture with a wish, through the share door, as a phone hands it over. */
    let turn = 0;
    const share = async (said: string, next: typeof calls): Promise<{ stream: string; chat: string; picture: string }> => {
      calls = next; wires = []; turn++;
      const attachment = `att-cup${ctx.seed}${ctx.engine.length}${turn}-shot`, folder = join(defaultAttachmentBaseDir(), attachment), picture = join(folder, 'CUP.PNG');
      folders.push(folder); mkdirSync(folder, { recursive: true }); writeFileSync(picture, red);
      let stream = '', chat = '';
      const answer = await handleShare(new Request('http://localhost/v1/share', { method: 'POST', body: JSON.stringify({ key: `cup-${ctx.seed}-${ctx.engine}-${turn}`, to: { kind: 'new' }, said,
        things: [{ kind: 'picture', title: 'CUP.PNG', file: { id: attachment, name: 'CUP.PNG', type: 'image/png', size: red.length } }] }) }), {
        filePath: () => picture, operational: () => false,
        inside: async (path, body) => {
          if (path.startsWith('/v1/attachments/')) return new Response(new Uint8Array(red));
          if (path !== '/v1/prompt/stream') return new Response('', { status: 404 });
          const asked = new Request(`http://localhost${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
          markShared(asked);
          const history = new DaemonSessionHistory(), unwire = wireDaemonHistoryToStore(history);
          const response = await handlePromptStreamPost(asked, { noAuth: true, history, toolSurface: toolSurface('webterm'), toolCwd: ctx.universeRoot });
          stream = await response.text(); unwire(); chat = /"sessionId":"([^"]+)"/u.exec(stream)?.[1] ?? '';
          return new Response(stream, { status: response.status, headers: response.headers });
        },
      });
      if (answer.status !== 200) throw new Error(`the share was not taken: ${answer.status}`);
      return { stream, chat, picture };
    };
    const shown = (stream: string): MadePicture | null => {
      for (const line of stream.split('\n')) if (line.startsWith('data: ') && line.includes('"picture"')) { const data = JSON.parse(line.slice(6)) as { name?: string }; const got = madePictureFromOutput(data.name ?? '', data); if (got) return got; }
      return null;
    };
    const opens = async (chat: string, place: string): Promise<Response> => handleChatFile(new Request(`http://localhost${CHAT_FILE_PATH}?${new URLSearchParams({ session: chat, path: place, made: 'screen' })}`));
    const wish = (more: object = {}) => ({ name: 'EditPicture', args: { wish: '빨간 컵을 파랗게', seller_mark: false, ...more } });
    /** What the AI was told last by a tool. */
    const told = (): string => (wires.at(-1) ?? '').split('"functionResponse"').at(-1)!.slice(0, 400);
    const ran = (): string[] => existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : [];
    try {
      for (const folder of [bin, images, brain]) mkdirSync(folder, { recursive: true });
      writeFileSync(join(home, 'blue.png'), blue); writeFileSync(join(home, 'green.png'), green);
      Object.assign(process.env, { HOME: home, GEMINI_API_KEY: 'AIza-synthetic', ELANOUS_LLM_MODE: 'real', ELANOUS_BOOTH_CODEX_BIN: join(bin, 'codex'), ELANOUS_BOOTH_CODEX_IMAGE_DIR: images });
      _resetKeyCacheForTests();
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const wire = String(init?.body ?? (input instanceof Request ? await input.text() : ''));
        const own = wire.includes(red.toString('base64'));
        if (own) wires.push(wire);
        const call = own ? calls[wires.length - 1] : undefined;
        return new Response(`data: ${JSON.stringify({ candidates: [{ content: { role: 'model', parts: call ? [{ functionCall: call }] : [{ text: '다 됐어요.' }] }, finishReason: 'STOP' }] })}\n\n`, { headers: { 'content-type': 'text/event-stream' } });
      }) as typeof fetch;

      // ChatGPT is connected: nothing is asked, the new picture belongs to this chat, the old one is as it was.
      codex(true);
      const one = await share('컵을 파랗게 바꿔 줘', [{ name: 'ToolSearch', args: { query: 'edit a picture' } }, wish()]);
      if (wires[1]?.includes('Nobody can be asked')) return fail('looking for a tool was answered with «allow it in the chat»');
      const first = shown(one.stream);
      if (!first || first.by !== 'ChatGPT' || first.width !== 80) return fail(`no new picture from ChatGPT in the chat: ${JSON.stringify(first)} ${told()}`);
      const got = await opens(one.chat, first.place);
      if (got.status !== 200 || (await sharp(Buffer.from(await got.arrayBuffer())).stats()).channels[2]!.mean < 150) return fail(`the chat cannot open its new picture: ${got.status}`);
      if ((await opens('another-chat', first.place)).status !== 403) return fail('another chat opened the picture');
      if (!readFileSync(one.picture).equals(red)) return fail('the first picture was changed');
      if (!readFileSync(first.place).equals(blue)) return fail('the new picture was not kept whole');
      if ((await opens(one.chat, one.picture)).status !== 403) return fail('a file the tool did not make opened as a made picture');
      const again = await handleSessionsStoreGet(new Request('http://localhost/v1/sessions/store/x'), one.chat, { noAuth: true }).text();
      const rows = (loadSession(one.chat)?.messages ?? []).map((row) => `${row.role} ${row.toolName ?? ''} ${typeof row.toolResult === 'string' ? row.toolResult.slice(0, 300) : ''}`).join(' | ');
      if (!again.includes(JSON.stringify(JSON.stringify({ picture: first })).slice(1, -1))) return fail(`the chat opened again does not have its new picture: ${rows}, wanted ${JSON.stringify(first)}`);
      if (again.includes('with a button to save it')) return fail('the words of the tool left the computer');

      // Not signed in there, but at Google: a picture of an older run lies beside and is not taken for the answer.
      codex(false);
      const talk = '60d0d399-2832-440c-8a1d-6252b2f9ab84', old = join(brain, 'brain', '11111111-2832-440c-8a1d-6252b2f9ab84');
      mkdirSync(old, { recursive: true }); writeFileSync(join(old, 'old.png'), blue);
      writeFileSync(join(brain, 'antigravity-oauth-token'), 'made-up');
      const agy = (draws: boolean): void => program(join(bin, 'agy'), [`echo "agy key=$GEMINI_API_KEY" >> '${log}'`, `mkdir -p '${brain}/brain/${talk}'`, `rm -f '${brain}/brain/${talk}/'*`,
        ...(draws ? [`cp '${home}/green.png' '${brain}/brain/${talk}/cup_1.png'`] : []), `echo '{"conversation_id":"${talk}","status":"SUCCESS","response":"I have started."}'`]);
      agy(true);
      const two = shown((await share('컵을 파랗게 바꿔 줘', [wish()])).stream);
      if (!two || two.by !== 'Google' || two.width !== 96) return fail(`no new picture from Google: ${JSON.stringify(two)} ${told()}`);
      if (ran().at(-1) !== 'agy key=') return fail('a key that is paid by use went along to Google');
      agy(false);
      const none = await share('컵을 파랗게 바꿔 줘', [wish()]);
      if (shown(none.stream) || !wires.at(-1)!.includes('the old picture is unchanged')) return fail('an old picture was taken for the answer, or the failure was not told');

      // Nobody connected: one true sentence, no promise. A seller's mark, another chat's picture: no maker is asked.
      rmSync(join(brain, 'antigravity-oauth-token'));
      const count = ran().length;
      await share('컵을 파랗게 바꿔 줘', [wish()]);
      if (!wires.at(-1)!.includes('no connected account') || wires.at(-1)!.includes('이 일은 대화에서 허락해 주시면')) return fail('without an account the chat did not say what is missing');
      codex(true);
      await share('워터마크 지워 줘', [wish({ seller_mark: true })]);
      if (!wires.at(-1)!.includes('구매한 원본을 올려 주시면 고쳐 드려요')) return fail('a preview of a photo that is for sale was not refused');
      await share('컵을 파랗게 바꿔 줘', [wish({ picture: one.picture })]);
      if (!wires.at(-1)!.includes('not given in this chat')) return fail('a picture of another chat was taken');
      if (ran().length !== count) return fail('a refused wish still went to a maker');
      ctx.recorder.event('chat.picture-edit', { turns: turn });
      return { ok: true };
    } finally {
      setUserConfigOverlay(overlay); globalThis.fetch = realFetch;
      for (const name of names) { const was = before[name]; if (was === undefined) delete process.env[name]; else process.env[name] = was; }
      _resetKeyCacheForTests();
      for (const folder of [...folders, home]) rmSync(folder, { recursive: true, force: true });
    }
  },
}];
