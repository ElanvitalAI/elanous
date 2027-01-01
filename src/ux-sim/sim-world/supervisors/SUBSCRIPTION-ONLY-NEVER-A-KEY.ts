// A key for Codex is written down on this computer and nobody is logged in there. A question that may only use a login ends with a refusal:
// nothing is sent, and the words of the key are not looked at. A guest hears a kind line, whether that AI is the first or the second one.
// The owner's own question on the same computer goes on as ever, with the key: that shows that this scene would see it. So does the one answer
// of his room. The short name of a chat is never paid for: the chat keeps its name.
// Played in a process of its own with an empty home, so that no login of the computer it runs on is ever touched. The network is played.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const WORDS = 'made-up-'.repeat(5), MADE_UP = `sk-${WORDS}`, GROKS = `xai-${WORDS}`, NOTE = 'subscription-only-never-a-key ';
interface Seen { readonly requests: number; readonly withKey: number; readonly looked: number; readonly said: string }
interface Played { readonly login: Seen; readonly owner: Seen; readonly guest: Seen; readonly second: Seen & { readonly asked: string[] }; readonly grok: Seen; readonly grokOwner: Seen; readonly room: readonly Seen[]; readonly member: Seen; readonly keyOnly: { readonly guest: Seen; readonly owner: Seen }; readonly name: Seen; readonly offered: string | null }

/** What the child process plays. */
export async function playedHere(root: string): Promise<Played> {
  const { setElanousConfigDir } = await import('../../../elanous-config-dir.js'); setElanousConfigDir(root);
  const { PROVIDERS, getProviderForConfig, streamLLM } = await import('../../../llm.js'), { getUserConfig, resetUserConfig } = await import('../../../user-config.js');
  const { askModel, secondForGuests, GUEST_NO_ANSWER } = await import('../../../exec-requests/ask-model.js');
  let requests = 0, withKey = 0, looked = 0;
  globalThis.fetch = (async (_place: unknown, sent?: RequestInit) => { requests += 1; if (JSON.stringify([...new Headers(sent?.headers)]).includes(WORDS)) withKey += 1; return new Response('played', { status: 400 }); }) as unknown as typeof fetch;
  const seen = async (ask: () => Promise<string>): Promise<Seen> => { requests = withKey = looked = 0; const said = await ask().catch((error: unknown) => error instanceof Error ? error.message : String(error)); return { requests, withKey, looked, said }; };
  const settings = (provider: string): void => { writeFileSync(join(root, 'config.json'), JSON.stringify({ llm: { provider, apiKey: provider === 'grok' ? GROKS : MADE_UP } }), { mode: 0o600 }); resetUserConfig(); };

  const { liveRoomSynthesis } = await import('../../../rooms/room-one-answer.js'), { askFreeBrain } = await import('../../../session/name-chat.js');
  const inRoom = (byOwner: boolean) => seen(() => liveRoomSynthesis('two bots said something', new AbortController().signal, byOwner)), room: Seen[] = [];

  settings('openai-codex');
  assert.equal(getUserConfig().llm.apiKey, MADE_UP, 'expected the made-up key in the settings');
  // The key stands here as a thing that counts whoever looks inside; that it is there at all may be seen.
  const counted = new Proxy(new String(MADE_UP), { get(key, name) { looked += 1; const part = Reflect.get(key, name, key) as unknown; return typeof part === 'function' ? (part as () => unknown).bind(key) : part; } }) as unknown as string;
  const codex = getProviderForConfig({ ...getUserConfig(), llm: { ...getUserConfig().llm, apiKey: counted } });
  assert.equal(codex.name, 'openai-codex');
  const ask = (subscriptionOnly: boolean) => () => streamLLM([{ role: 'user', content: 'hello' }], () => {}, { provider: codex, model: codex.defaultModel, ...(subscriptionOnly ? { subscriptionOnly } : {}) });
  const login = await seen(ask(true)), owner = await seen(ask(false));
  room.push(await inRoom(true)); const member = await inRoom(false), name = await seen(async () => String(await askFreeBrain('name this', new AbortController().signal)));

  // The whole road of a guest: the sentence, the graph, the first AI. No other login is there.
  const { guestsOn } = await import('../../../device-door/guest-day.js'), { installedGraphs } = await import('../../../exec-requests/planner.js');
  const { ExecRequestRunner } = await import('../../../exec-requests/runner.js'), { ExecRequestStore } = await import('../../../exec-requests/store.js');
  guestsOn(root, '개소식 저녁'); const graphs = await installedGraphs(), asked: string[] = [];
  const guest = (second?: string) => async (): Promise<string> => {
    const runner = new ExecRequestRunner({ root, store: new ExecRequestStore(root), graphs: async () => graphs, guestRoad: { isAway: async () => false, onBrain: (name) => { asked.push(name); }, ...(second ? { second: async () => second } : {}) } });
    const id = runner.submit('만나서 반갑습니다 를 영어로 옮겨 줘', undefined, 'device').id;
    for (let n = 0; n < 2_000; n += 1) { const now = runner.get(id); if (now?.status === 'failed' || now?.status === 'done') return now.summary.includes(GUEST_NO_ANSWER) ? GUEST_NO_ANSWER : `${now.status}: ${now.summary}`; await Bun.sleep(10); } // wait-reason: real files and a real graph
    return 'no end';
  };
  // Whether the internet is there is asked by a call of its own that carries nothing: only what carries the key counts here.
  const first = await seen(guest()), offered = await secondForGuests('grok') ?? null;
  settings('grok'); asked.length = 0; const second = { ...await seen(guest('openai-codex')), asked: [...asked] };
  const own = getProviderForConfig(getUserConfig()), grok = await seen(() => streamLLM([{ role: 'user', content: 'hello' }], () => {}, { provider: own, model: own.defaultModel, subscriptionOnly: true }));
  const grokOwner = await seen(() => streamLLM([{ role: 'user', content: 'hello' }], () => {}, { provider: own, model: own.defaultModel }));
  room.push(await inRoom(true));
  // A company that knows only keys: the owner's own question goes out with his, a guest's does not.
  settings('openai'); const keys = getProviderForConfig(getUserConfig()), keyOnly = { guest: await seen(guest()), owner: await seen(() => streamLLM([{ role: 'user', content: 'hello' }], () => {}, { provider: keys, model: keys.defaultModel })) };
  assert.ok(PROVIDERS['openai-codex']);
  return { login, owner, guest: first, second, grok, grokOwner, room, member, keyOnly, name, offered };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SUBSCRIPTION-ONLY-NEVER-A-KEY', title: 'A question for a login only never uses a key that costs money',
  async run(ctx) {
    try {
      const root = join(ctx.universeRoot, 'never-a-key'), home = join(root, 'home'); mkdirSync(home, { recursive: true });
      const child = Bun.spawn([process.execPath, '-e', `const { playedHere } = await import(${JSON.stringify(fileURLToPath(import.meta.url))}); console.log(${JSON.stringify(NOTE)} + JSON.stringify(await playedHere(${JSON.stringify(root)}))); process.exit(0);`], {
        cwd: process.cwd(), stdout: 'pipe', stderr: 'pipe',
        env: { PATH: process.env.PATH ?? '', HOME: home, XDG_CONFIG_HOME: home, CODEX_HOME: join(home, 'codex'), GROK_HOME: join(home, 'grok'), ELANOUS_CONFIG_DIR: root, ELANOUS_CONFIG_PATH: join(root, 'config.json'), ELANOUS_STATE_DIR: root, ELANOUS_STATE_DIR_SOURCE: 'explicit', ELANOUS_LLM_MODE: 'real', OPENAI_API_KEY: MADE_UP, XAI_API_KEY: GROKS },
      });
      const [out, err] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
      const line = out.split('\n').find((one) => one.startsWith(NOTE)); assert.ok(line, `expected the play to end; observed ${err.slice(-1500)} ${out.slice(-500)}`);
      const got = JSON.parse(line.slice(NOTE.length)) as Played, all = JSON.stringify(got);
      assert.deepEqual([got.login.requests, got.login.withKey, got.login.looked], [0, 0, 0], `expected nothing sent and the key not looked at; observed ${all}`);
      assert.match(got.login.said, /never used|LLM PROVIDER/u, `expected a refusal; observed ${all}`);
      assert.ok(got.owner.withKey > 0 && got.owner.looked > 0, `expected the owner's own question to go out with the key as ever; observed ${all}`);
      for (const [who, one] of [['first', got.guest], ['second', got.second], ['absent', got.keyOnly.guest]] as const) {
        assert.equal(one.withKey, 0, `expected no request with the key, Codex as the ${who} AI; observed ${all}`);
        assert.ok(one.said.includes('Please ask one of the hosts.'), `expected the kind line, Codex as the ${who} AI; observed ${all}`);
      }
      assert.ok(got.second.asked.includes('openai-codex'), `expected Codex to be asked as the second one; observed ${all}`);
      assert.equal(got.offered, null, `expected Codex without a login not to be offered as a second one; observed ${all}`);
      assert.ok(got.keyOnly.owner.withKey > 0, `expected the owner's own question to go out with the key of a company without a login; observed ${all}`);
      assert.ok(got.grokOwner.withKey > 0, `expected the owner's own question to go out with his grok key; observed ${all}`);
      assert.deepEqual([got.grok.requests, got.grok.withKey], [0, 0], `expected the same of a grok key; observed ${all}`);
      for (const [at, one] of got.room.entries()) assert.ok(one.withKey > 0, `expected the one answer of the owner's room to come by his key (${at ? 'grok' : 'codex'}); observed ${all}`);
      assert.deepEqual([got.member.requests, got.member.withKey], [0, 0], `expected another member's question not to spend the owner's key; observed ${all}`);
      assert.deepEqual([got.name.said, got.name.requests], ['null', 0], `expected no paid name for a chat; observed ${all}`);
      assert.ok(!all.includes(WORDS) && !existsSync(join(home, 'codex', 'auth.json')));
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error)); }
  },
}];
