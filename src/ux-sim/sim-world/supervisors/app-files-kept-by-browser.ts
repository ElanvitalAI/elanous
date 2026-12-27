// APP-FILES-KEPT-BY-BROWSER — a member opens the app through the relay again and again, and the computer behind it is updated in between.
// The relay, the computer's connection to it and the serving code are the real ones; the files on the disk are laid out as an install lays them.
// The browser here keeps exactly what the answers' own headers allow (RFC 9111: a year / ask first / never).
import { strict as assert } from 'node:assert';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { routeBareWebChatHostRequest } from '../../../nexus/api/http-server.js';
import { generateDaemonKeyPair, serverIdFromPublicKey } from '../../../relay/channel.js';
import { connectRelayHost } from '../../../relay/host-connector.js';
import { startRelayServer } from '../../../relay/relay-server.js';
import type { SimWorldScenario } from '../types.js';

const HOST = 'owner.elanous.app';
const FONT = '/app/fonts/JetBrainsMonoNerdFontMono-Regular.ttf';
const PICTURE = '/app/icons/elanous-32.png';
const digits = (n: number) => String(n).repeat(16);
const start = (v: number) => `/app/_next/static/chunks/main-app-${digits(v)}.js`;
const lazy = (v: number) => `/app/_next/static/chunks/terminal.${digits(v + 4)}.js`;
const code = (what: string, v: number) => `/* ${what} of version ${v} */\n${'function drawOneMoreRow(row){return row+1}\n'.repeat(3_000)}`;

/** One installed version, as the installer leaves it: the page build in a generation folder and `out` pointing at it. */
function install(root: string, version: number, font: Uint8Array, picture: Uint8Array): string {
  const app = join(root, 'versions', `0.4.${version}`, 'node_modules/elanous/apps/pwa');
  const build = join(app, '.pwa-generations', `generation-${version}`);
  for (const dir of ['chat', '_next/static/chunks', 'fonts', 'icons']) mkdirSync(join(build, dir), { recursive: true });
  const put = (path: string, body: string | Uint8Array) => writeFileSync(join(build, path.replace(/^\/app\//, '')), body);
  put('/app/chat/index.html', `<!doctype html><html><head><script src="${start(version)}"></script></head><body data-version="${version}" data-later="${lazy(version)}">${'<i></i>'.repeat(400)}</body></html>`);
  put(start(version), code('start', version));
  put(lazy(version), code('terminal', version));
  put(FONT, font);
  put(PICTURE, picture);
  symlinkSync(join('.pwa-generations', `generation-${version}`), join(app, 'out'));
  return join(app, 'out');
}

interface Seen { status: number; text: string; bytes: number; asked: boolean; packed: boolean }

/** A browser's own store, following each answer's headers and nothing else. */
class Browser {
  private readonly kept = new Map<string, { body: Uint8Array; rule: string; tag: string | null; packed: boolean }>();
  constructor(private readonly origin: string) {}
  async get(path: string): Promise<Seen> {
    const have = this.kept.get(path);
    const read = (body: Uint8Array, packed: boolean) => new TextDecoder().decode(packed ? gunzipSync(body as Uint8Array<ArrayBuffer>) : body);
    if (have?.rule.includes('immutable')) return { status: 200, text: read(have.body, have.packed), bytes: 0, asked: false, packed: have.packed };
    const answer = await fetch(this.origin + path, {
      headers: { host: HOST, 'accept-encoding': 'gzip', ...(have?.tag ? { 'if-none-match': have.tag } : {}) }, decompress: false,
    } as RequestInit);
    const body = new Uint8Array(await answer.arrayBuffer());
    if (answer.status === 304) {
      assert.ok(have, `${path}: «not changed» without having it`);
      return { status: 200, text: read(have.body, have.packed), bytes: body.byteLength, asked: true, packed: have.packed };
    }
    const rule = answer.headers.get('cache-control') ?? '', packed = answer.headers.get('content-encoding') === 'gzip';
    if (rule && !rule.includes('no-store')) this.kept.set(path, { body, rule, tag: answer.headers.get('etag'), packed }); else this.kept.delete(path);
    return { status: answer.status, text: read(body, packed), bytes: body.byteLength, asked: true, packed };
  }
  keeps(path: string): boolean { return this.kept.has(path); }
  /** Opens the chat page and everything it starts with. */
  async open(): Promise<{ version: number; later: string; bytes: number; scripts: Seen[] }> {
    const page = await this.get('/app/chat/');
    assert.equal(page.status, 200);
    const scripts: Seen[] = [];
    for (const [, src] of page.text.matchAll(/src="([^"]+)"/g)) scripts.push(await this.get(src!));
    const rest = [await this.get(FONT), await this.get(PICTURE)];
    return { version: Number(/data-version="(\d+)"/.exec(page.text)![1]), later: /data-later="([^"]+)"/.exec(page.text)![1]!,
      bytes: [page, ...scripts, ...rest].reduce((n, s) => n + s.bytes, 0), scripts };
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'APP-FILES-KEPT-BY-BROWSER',
  title: 'The app\'s files come through the relay once; an update never mixes two versions in one window',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'install');
    const picture = new Uint8Array(randomBytes(20_000)), fontOne = new Uint8Array(200_000).fill(1), fontTwo = new Uint8Array(200_000).fill(2);
    const one = install(root, 1, fontOne, picture);
    let staticDir = one;
    const keys = await generateDaemonKeyPair(new Uint8Array(32).fill(7));
    const serverId = serverIdFromPublicKey(keys.publicKey);
    const signing = generateKeyPairSync('ed25519');
    const publicKey = (signing.publicKey.export({ format: 'der', type: 'spki' }) as Buffer).subarray(-32).toString('base64url');
    const relay = startRelayServer({ port: 0, hostname: '127.0.0.1', trustedHostKeys: new Map([[serverId, publicKey]]),
      publicDomain: 'elanous.app', publicServerId: serverId, publicUserId: 'owner' });
    let host: Awaited<ReturnType<typeof connectRelayHost>> | undefined;
    try {
      host = await connectRelayHost({ relayUrl: `ws://127.0.0.1:${relay.port}/host`, daemonKeys: keys, hostSigningKey: signing.privateKey,
        async handleRequest(request) {
          return (await routeBareWebChatHostRequest(request, { pinnedHandles: new Set(['owner']), staticDir })) ?? new Response(null, { status: 404 });
        } });
      const origin = `http://127.0.0.1:${relay.port}`;
      const browser = new Browser(origin);

      // The first visit brings everything, packed; pictures travel as they are.
      const first = await browser.open();
      assert.equal(first.version, 1);
      assert.ok(first.scripts.every((s) => s.status === 200 && s.packed), 'the code did not travel packed');
      const plain = Buffer.byteLength(code('start', 1));
      assert.ok(first.scripts[0]!.bytes < plain / 5, `packed ${first.scripts[0]!.bytes} of ${plain}`);
      assert.equal((await new Browser(origin).get(PICTURE)).packed, false, 'a picture was packed again');
      assert.equal(browser.keeps('/app/chat/'), false, 'the page itself was kept');

      // The second visit brings the page only; the rest is kept or «not changed».
      const second = await browser.open();
      assert.ok(second.scripts.every((s) => !s.asked), 'a kept build file was asked for again');
      assert.ok(second.bytes < 2_000, `the second visit brought ${second.bytes} bytes`);

      // The computer is updated while a window of version 1 stays open and has not opened a terminal yet.
      const two = install(root, 2, fontTwo, picture);
      staticDir = two;
      const late = await browser.get(first.later);
      assert.equal(late.status, 200, 'the old window lost its own file');
      assert.match(late.text, /terminal of version 1 /);
      // The next opening is version 2 as a whole, with the changed typeface.
      const third = await browser.open();
      assert.equal(third.version, 2);
      assert.ok(third.scripts.every((s) => s.text.includes('of version 2 ')), 'a new page ran old code');
      assert.match((await browser.get(third.later)).text, /terminal of version 2 /);
      const font = await fetch(origin + FONT, { headers: { host: HOST } });
      assert.equal(new Uint8Array(await font.arrayBuffer())[0], 2);
      assert.equal((await browser.get(FONT)).text.charCodeAt(0), 2, 'the old typeface stayed');

      // Edge: the old version was cleaned away. The answer is a plain «not here» that no browser keeps, never a page in place of code.
      rmSync(join(root, 'versions', '0.4.1'), { recursive: true, force: true });
      const gone = await fetch(origin + lazy(1), { headers: { host: HOST } });
      assert.equal(gone.status, 404);
      assert.match(gone.headers.get('cache-control') ?? '', /no-store/);
      ctx.recorder.event('app-files-kept', { first: first.bytes, second: second.bytes, oldWindow: late.status, afterCleaning: gone.status });
      return { ok: true };
    } finally { host?.close(); relay.stop(); }
  },
}];
