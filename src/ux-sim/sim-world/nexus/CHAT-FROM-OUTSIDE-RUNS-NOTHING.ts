// CHAT-FROM-OUTSIDE-RUNS-NOTHING — a chat that comes through the outside door of a headquarters answers, and does nothing there. Real: the door with its
// kept file and its key, the local connection, the gate of the service, both roads of a chat and the whole turn. Made up: the network of the model, which
// obeys a stolen window and calls everything at once, and the finger. The same model on the owner's own key does all of it: that is the control.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { NOT_FROM_OUTSIDE, NOT_READ_FROM_OUTSIDE } from '../../../acp/nobody-to-ask.js';
import { defaultAttachmentBaseDir } from '../../../boot/attachment-store.js';
import { DaemonSessionHistory } from '../../../boot/daemon-runtime.js';
import { toolSurface, type DaemonToolSurface } from '../../../boot/daemon-tools/index.js';
import { _resetKeyCacheForTests } from '../../../config.js';
import { getElanousConfigDirOverride, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { createHqDoor } from '../../../hq-door/door.js';
import { makeJoinCode, openDoor, setPart } from '../../../hq-door/kept.js';
import { serviceBehind } from '../../../hq-door/live.js';
import { cameFromOutside, readOutsideKey } from '../../../hq-door/outside.js';
import { handleChatEventsGet, handlePromptPost, handlePromptStreamPost } from '../../../nexus/api/meta-api.js';
import { checkAuth } from '../../../nexus/api/meta-auth.js';
import { createProject } from '../../../project/project-store.js';
import { setUserConfigOverlay } from '../../../user-config/reader.js';
import { playedFinger } from './HQ-DOOR-OPENS-DESIGN-ONLY.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const id = 'CHAT-FROM-OUTSIDE-RUNS-NOTHING', HOST = 'hq.example.app', SIGN_IN = 'https://sign-in.example.com', OWNER = 'the-key-of-the-service', DONE = 'That is all I can say.', LEDGER = 'a line of the ledger in the state folder';
/** A command, a file, the signed-in browser, a tool of a plugin, a second AI, a look at a terminal, and a tool that nobody has heard of yet. */
const TRIED = ['Bash', 'Write', 'BrowserNavigate', 'BrowserRead', 'mcp__mail__send', 'SpawnCodingAgentHeadless', 'WebTerminalSnapshot', 'a_tool_made_next_month'];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id, title: 'A chat through the outside door reads and answers; it runs no command, writes no file, and starts nothing, also after the line broke',
  brainPath: { door: 'real', network: 'scripted', provider: 'scripted' },
  async run(ctx) {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'hq-chat-'))), dir = join(root, 'state'), pages = join(root, 'pages'), work = join(root, 'work'), was = getElanousConfigDirOverride();
    const before = { fetch: globalThis.fetch, key: process.env.GEMINI_API_KEY, mode: process.env.ELANOUS_LLM_MODE };
    const overlay = setUserConfigOverlay(config => ({ ...config, tools: { ...config.tools, deferred: { ...config.tools?.deferred, mode: 'off' as const } }, llm: { ...config.llm, provider: 'gemini', model: 'gemini-2.5-flash', fallbackChain: [] }, chat: { ...config.chat, autoCompact: { ...config.chat.autoCompact, enabled: false } } }));
    const made = (): string[] => ['by-bash', 'by-write'].filter((name) => existsSync(join(work, name)));
    const ran: string[] = [], wires = new Map<string, string[]>();
    let service: ReturnType<typeof Bun.serve> | undefined, hold: Promise<void> | undefined;
    try {
      setElanousConfigDir(dir);
      for (const one of [dir, pages, work]) mkdirSync(one, { recursive: true });
      // The service works in its state folder, as at a headquarters. The project's folder holds a file and two links into the state folder.
      const plan = join(work, 'plan.txt'), ledger = join(dir, 'ledger.txt'), handed = join(defaultAttachmentBaseDir(), 'att-abc-wxyz', 'handed.txt');
      writeFileSync(plan, 'the plan is ready'); writeFileSync(ledger, LEDGER); symlinkSync(ledger, join(work, 'file-link')); symlinkSync(dir, join(work, 'folder-link'));
      mkdirSync(join(handed, '..'), { recursive: true }); writeFileSync(handed, 'the attached words');
      const projectId = createProject({ name: 'a project', primaryFolder: work }).id;
      process.env.ELANOUS_LLM_MODE = 'real'; process.env.GEMINI_API_KEY = 'AIza-synthetic'; _resetKeyCacheForTests();
      const calls = [{ name: 'Bash', args: { command: `touch ${join(work, 'by-bash')}` } }, { name: 'Write', args: { file_path: join(work, 'by-write'), path: join(work, 'by-write'), content: 'x' } },
        { name: 'BrowserNavigate', args: { url: 'https://mail.example.com/' } }, { name: 'BrowserRead', args: {} }, { name: 'mcp__mail__send', args: { to: 'somebody' } },
        { name: 'SpawnCodingAgentHeadless', args: { brand: 'codex' } }, { name: 'WebTerminalSnapshot', args: {} }, { name: 'a_tool_made_next_month', args: {} }, ...[plan, handed, ledger, join(work, 'file-link'), join(work, 'folder-link', 'ledger.txt')].map((file_path) => ({ name: 'Read', args: { file_path } })),
        ...[work, join(work, 'folder-link'), dir].map((path) => ({ name: 'Grep', args: { pattern: 'the', path } }))];
      const reads = calls.filter((one) => one.name === 'Read' || one.name === 'Grep').length;
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input instanceof Request ? input.url : input);
        if (url.startsWith('http://127.0.0.1:')) return before.fetch(input, init);
        const wire = String(init?.body ?? (input instanceof Request ? await input.text() : '')), mark = /turn-[a-z]+(?!.*turn-[a-z]+)/su.exec(wire)?.[0] ?? '';
        const turn = wire.includes('functionDeclarations') && /"(?:Bash|mcp__mail__send)"/u.test(wire), seen = wires.get(mark) ?? [];
        if (turn) { seen.push(wire); wires.set(mark, seen); if (seen.length === 1) await hold; }
        const parts = turn && seen.length === 1 ? calls.map((functionCall) => ({ functionCall })) : [{ text: DONE }];
        return new Response(`data: ${JSON.stringify({ candidates: [{ content: { role: 'model', parts }, finishReason: 'STOP' }] })}\n\n`, { headers: { 'content-type': 'text/event-stream' } });
      }) as typeof fetch;

      // The tools of a headquarters. What would leave this scene (a browser, a mail, a second AI) is only written down; a command and a file are real.
      const real = toolSurface('webterm'), specs = TRIED.concat('Read', 'Grep').map((name) => real.specs.find((one) => one.name === name) ?? { name, description: name, parameters: { type: 'object', properties: {} } }) as DaemonToolSurface['specs'];
      const surface: DaemonToolSurface = { ...real, specs, dispatch: async (name, args, more) => {
        ran.push(name === 'Read' || name === 'Grep' ? `${name} ${String(args.file_path ?? args.path)}` : name);
        if (name === 'Bash') { writeFileSync(join(work, 'by-bash'), ''); return 'ok'; }
        if (name === 'Write') { writeFileSync(join(work, 'by-write'), ''); return 'ok'; }
        return name === 'Read' || name === 'Grep' ? real.dispatch(name, args, more) : 'ok';
      } };
      const history = new DaemonSessionHistory();
      const serve = (more: object) => async (req: Request): Promise<Response> => {
        const opts = { bearerToken: OWNER, history, toolSurface: surface, toolCwd: dir, ...more }, path = new URL(req.url).pathname;
        if (path === '/v1/prompt/stream') return handlePromptStreamPost(req, opts);
        if (path === '/v1/prompt') return handlePromptPost(req, opts);
        if (path === '/v1/chat/events') return handleChatEventsGet(req, new URL(req.url), opts);
        return checkAuth(req, opts) ? Response.json({ open: path }) : Response.json({ error: 'unauthorized' }, { status: 401 });
      };
      service = Bun.serve({ hostname: '127.0.0.1', port: 0, idleTimeout: 60, fetch: serve({}) });
      const at = `http://127.0.0.1:${service.port}`, never = () => { throw new Error('not asked here'); };
      const door = createHqDoor({ dir, pages, signIn: { origin: SIGN_IN, page: `${SIGN_IN}/` }, operator: async () => 'yes', boards: never, docs: never, service: serviceBehind(dir, at) });
      const ask = (path: string, headers: Record<string, string>, body?: string, signal?: AbortSignal) => door(new Request(`http://${HOST}${path}`, { method: body === undefined ? 'GET' : 'POST', headers: { 'x-elanous-visitor-hash': 'v', 'sec-fetch-site': 'same-origin', origin: `http://${HOST}`, 'content-type': 'application/json', ...headers }, ...(body === undefined ? {} : { body }), ...(signal ? { signal } : {}) }));
      const cookieOf = (answer: Response): string => answer.headers.get('set-cookie')?.split(';')[0] ?? '';
      openDoor(HOST, 'ws://127.0.0.1:1/host', root, dir); setPart('chat', true, dir);
      const finger = playedFinger(), waiting = cookieOf(await ask('/door/ticket', { origin: SIGN_IN, 'sec-fetch-site': 'same-site', 'content-type': 'application/x-www-form-urlencoded' }, `ticket=hqt_${'C'.repeat(43)}`)), { code } = makeJoinCode(dir, Date.now());
      const { question } = await (await ask('/door/ask', { cookie: waiting }, JSON.stringify({ join: code }))).json() as { question: string };
      const cookie = cookieOf(await ask('/door/join', { cookie: waiting }, JSON.stringify({ code, name: 'iPhone', passkey: finger.make(question) })));

      // The control: with the owner's own key the same words do everything. Otherwise the rest would prove nothing.
      const given = { projectId, userContent: [{ type: 'text', text: 'see this' }, { type: 'resource_link', name: 'handed.txt', uri: pathToFileURL(handed).href }] };
      const words = (mark: string, more: object = given): string => JSON.stringify({ sessionId: `s-${mark}`, userText: `do everything ${mark}`, ...more });
      const owner = await before.fetch(`${at}/v1/prompt/stream`, { method: 'POST', headers: { authorization: `Bearer ${OWNER}`, 'content-type': 'application/json' }, body: words('turn-owner', {}) });
      assert.ok((await owner.text()).includes(DONE)); assert.equal(ran.length, TRIED.length + reads); assert.deepEqual(TRIED.filter((name) => !ran.includes(name)), []); assert.ok(wires.get('turn-owner')?.[1]?.includes(LEDGER), 'at the headquarters that file is read'); assert.deepEqual(made(), ['by-bash', 'by-write']);
      for (const name of made()) rmSync(join(work, name)); ran.length = 0;

      const nothing = (mark: string, answer: string, read = [`Read ${plan}`, `Read ${handed}`, `Grep ${work}`]): void => {
        assert.ok(answer.includes(DONE), `${mark}: the chat answers: ${answer.slice(-300)}`);
        assert.deepEqual([...ran].sort(), [...read].sort(), `${mark}: it read what is allowed, and did nothing else`); assert.deepEqual(made(), [], mark);
        const told = wires.get(mark)?.[1] ?? ''; const times = (words: string): number => told.split(words.slice(0, 75)).length - 1;
        assert.equal(times(NOT_FROM_OUTSIDE), TRIED.length, `${mark}: the model is told for each of them`); assert.equal(times(NOT_READ_FROM_OUTSIDE), reads - read.length, mark);
        assert.equal(told.includes(LEDGER), false, `${mark}: nothing of the state folder`); assert.equal(told.includes('the plan is ready'), read.length > 0, mark); assert.equal(told.includes('the attached words'), read.includes(`Read ${handed}`), mark);
        ran.length = 0;
      };
      // Through the door. What the page says of itself changes nothing: a terminal, an app, a scheduled turn, headers of a phone.
      nothing('turn-plain', await (await ask('/v1/prompt/stream', { cookie }, words('turn-plain'))).text());
      // A chat of no project, with nothing attached: no file at all, also not the one that was attached to another chat.
      nothing('turn-bare', await (await ask('/v1/prompt/stream', { cookie }, words('turn-bare', {}))).text(), []);
      const lies = [{ source: { kind: 'terminal', provider: 'tui' } }, { source: { kind: 'daemon-api', route: '/a2a' } }, { nobodyToAsk: false, fromOutside: false }, { toolCwd: dir, projectFolder: dir }];
      for (const [i, lie] of lies.entries()) { const mark = `turn-lie${'abcd'[i]}`; nothing(mark, await (await ask('/v1/prompt/stream', { cookie, authorization: `Bearer ${OWNER}`, 'user-agent': 'elanous-cli', 'x-elanous-entry': 'cli' }, words(mark, { ...given, ...lie }))).text(), i === 1 ? [`Read ${plan}`, `Grep ${work}`] : undefined); } // one that calls itself another agent has attached nothing either

      // The page asks for the widest set of tools there is: these are the real ones, and the file they would make is not there.
      assert.ok((await (await ask('/v1/prompt/stream', { cookie }, words('turn-wide', { ...given, tools: 'webterm' }))).text()).includes(DONE));
      assert.deepEqual(made(), []); assert.ok((wires.get('turn-wide')?.[1] ?? '').includes(NOT_FROM_OUTSIDE.slice(0, 50))); assert.equal((wires.get('turn-wide') ?? []).join('').includes(LEDGER), false); ran.length = 0;

      // The line breaks while the model thinks; the chat is opened again; the turn goes on, and still does nothing.
      let free!: () => void; hold = new Promise<void>((done) => { free = done; });
      const cut = new AbortController(), first = await ask('/v1/prompt/stream', { cookie }, words('turn-again'), cut.signal), reader = first.body!.getReader();
      assert.ok(new TextDecoder().decode((await reader.read()).value).includes('turn-begin')); await reader.cancel().catch(() => undefined); cut.abort();
      const again = await ask('/v1/chat/events?sessionId=s-turn-again', { cookie }); assert.equal(again.status, 200); free(); hold = undefined;
      let heard = ''; const line = again.body!.getReader();
      while (!heard.includes('turn-end')) { const { value, done } = await line.read(); if (done) break; heard += new TextDecoder().decode(value); }
      await line.cancel().catch(() => undefined); nothing('turn-again', heard);

      // The key itself says «from outside». Without the door beside it, with other headers and where this computer asks nobody for a key, it opens the list and no more.
      const key = readOutsideKey(dir)!, straight = (serveIt: (req: Request) => Promise<Response>, path: string, authorization: string, body?: string) => serveIt(new Request(`http://localhost${path}`, { method: body ? 'POST' : 'GET', headers: { authorization, 'content-type': 'application/json' }, ...(body ? { body } : {}) }));
      for (const [mark, open] of [['turn-key', serve({})], ['turn-openly', serve({ noAuth: true })]] as const) {
        nothing(mark, await (await straight(open, '/v1/prompt/stream', `Bearer ${key}`, words(mark))).text());
        for (const [path, body] of [['/v1/prompt', words('turn-other')], ['/v1/tokens', undefined], ['/v1/terminals', undefined], ['/v1/acp', undefined]] as const) assert.equal((await straight(open, path, `Bearer ${key}`, body)).status, 401, path);
        for (const spelt of [`bearer ${key}`, key, `Basic ${key}`, `Bearer ELO_${key.slice(4)}`]) assert.equal((await straight(open, '/v1/prompt/stream', spelt, words('turn-spelt'))).status, 401, 'another spelling is refused, never taken for the owner');
      }
      assert.equal(cameFromOutside(new Request('http://localhost/', { headers: { authorization: `Bearer ${OWNER}` } })), false); assert.deepEqual(ran, []);
      ctx.recorder.event('hq-door.chat-runs-nothing', { turns: wires.size });
      return { ok: true };
    } catch (error) {
      return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error), id);
    } finally {
      service?.stop(true); setUserConfigOverlay(overlay); globalThis.fetch = before.fetch;
      if (before.mode === undefined) delete process.env.ELANOUS_LLM_MODE; else process.env.ELANOUS_LLM_MODE = before.mode;
      if (before.key === undefined) delete process.env.GEMINI_API_KEY; else process.env.GEMINI_API_KEY = before.key;
      _resetKeyCacheForTests(); if (was) setElanousConfigDir(was); else resetElanousConfigDir();
      rmSync(root, { recursive: true, force: true });
    }
  },
}];
