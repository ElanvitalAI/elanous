// A normal Elanous with its real server: nothing is open until the owner says yes, a device joins and works through that door, the yes outlives a
// restart, and no headquarters or server is ever offered it. Only the network is named by the test (a build machine has no home).
import { afterEach, expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerDeviceCommands } from '../cli/device-cli.js';
import { DecisionLedger } from '../decisions/decision-ledger.js';
import { ExecRequestRunner } from '../exec-requests/runner.js';
import { ExecRequestStore } from '../exec-requests/store.js';
import { NexusEventBus } from '../nexus/api/event-bus.js';
import { startNexusHttpServer } from '../nexus/api/http-server.js';
import { createNexusState } from '../nexus/state/state.js';
import { TabRegistry } from '../nexus/state/tab-registry.js';
import { deviceLine, type KeptKey, type LineNews } from './device-line.js';
import { elanousConfigDir } from '../nexus/config/paths.js';
import { loadOrCreateRelayHostIdentity } from '../relay/host-connector.js';
import { startRelayServer } from '../relay/relay-server.js';
import { setUserConfigOverlay } from '../user-config.js';
import { createHouseDevices, type HouseDevicesOptions } from './house-devices.js';
import { macRoute, routerMark, windowsRoute } from './network.js';

const undo: (() => void)[] = [];
afterEach(() => { for (const f of undo.splice(0).reverse()) f(); });
async function until<T>(f: () => T | undefined | null | false | Promise<T | undefined | null | false>, what: string, ms = 3_000): Promise<T> {
  for (let n = 0; n < ms / 10; n++) { const v = await f(); if (v) return v; await Bun.sleep(10); }
  throw new Error(`not within ${ms} ms: ${what}`);
}
const freePort = (): Promise<number> => new Promise((done) => { const s = createServer().listen(0, '127.0.0.1', () => { const at = (s.address() as { port: number }).port; s.close(() => done(at)); }); });
const answers = (port: number): Promise<boolean> => fetch(`http://127.0.0.1:${port}/device`).then(() => true, () => false);

async function elanous(more: Partial<HouseDevicesOptions> = {}, home = mkdtempSync(join(tmpdir(), 'house-devices-')), appHost?: Parameters<typeof startNexusHttpServer>[0]['appHost']) {
  undo.push(() => rmSync(home, { recursive: true, force: true }));
  const port = more.port ?? await freePort(), runner = new ExecRequestRunner({ root: home, store: new ExecRequestStore(home), graphs: async () => [], plan: async () => [] });
  const net = { now: { id: 'home', address: '127.0.0.1' } as { id: string; address: string } | null, face: 'a' };
  const state = createNexusState({ nexusVersion: 'test', phase: 'test' }), eventBus = new NexusEventBus(); state.bus = eventBus;
  const server = startNexusHttpServer({ state, eventBus, registry: new TabRegistry(state), startPort: await freePort(), portProbe: () => 'available', metaApi: { bearerToken: 'owner-secret', noAuth: false }, execRequests: runner, ...(appHost ? { appHost } : {}),
    houseDevices: createHouseDevices({ dir: home, runner: () => runner, ledger: new DecisionLedger({ stateDir: home }), root: home, federation: () => false, platform: 'darwin', network: async () => net.now, faces: () => net.face, lookMs: 20, port, ...more }) });
  let up = true; const stop = () => { if (up) server.stop(); up = false; }; undo.push(stop);
  const call = async (method: string, path = '', body?: unknown, key = 'owner-secret') => { const r = await fetch(`${server.url}/v1/house-devices${path}`, { method, headers: { authorization: `Bearer ${key}` }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }); return { status: r.status, body: await r.json().catch(() => ({})) as Record<string, unknown> }; };
  const cli = async (...words: string[]): Promise<string> => { const said: string[] = [], program = new Command().exitOverride(); registerDeviceCommands(program, { call: (method, path, body) => call(method, path, body), out: (l) => said.push(l), fail: (l) => said.push(`! ${l}`) }); await program.parseAsync(['device', ...words], { from: 'user' }); return said.join('\n'); };
  return { home, port, net, runner, stop, call, cli };
}
function device(port: number, kept?: KeptKey) {
  const news: LineNews[] = [], line = deviceLine({ address: `127.0.0.1:${port}`, kind: 'appletv', name: '거실', ...(kept ? { kept } : {}), news: (m) => news.push(m) }); undo.push(line.stop);
  return { line, last: <K extends LineNews['k']>(k: K) => news.filter((m): m is Extract<LineNews, { k: K }> => m.k === k).at(-1) };
}

test('closed from the first start; the owner opens it, a device joins and starts work; it opens again after a restart, and off is off', async () => {
  const e = await elanous(); expect(await answers(e.port)).toBe(false); expect(readdirSync(e.home)).toEqual([]);
  expect((await e.call('GET')).body).toMatchObject({ state: 'off', devices: [] }); expect(existsSync(join(e.home, 'device-door-key.json'))).toBe(false);
  for (const [method, path, body] of [['GET', '', undefined], ['POST', '/door', { on: true }], ['POST', '/accept', { digits: '123456' }]] as const) expect((await e.call(method, path, body, 'somebody')).status).toBe(401);
  expect(await answers(e.port)).toBe(false); expect((await e.call('POST', '/accept', { digits: '123456' })).body).toMatchObject({ ok: false, why: 'off' });

  expect(await e.cli('on')).toBe(`On. Type this address on the device: 127.0.0.1:${e.port}`);
  const tv = device(e.port), { digits } = await until(() => tv.last('digits'), 'digits'); expect(await e.cli('list')).toContain('waits: appletv 거실');
  expect(await e.cli('accept', digits, '--name', '사무실 TV', '--may', 'see,say')).toStartWith('Joined: ');
  await until(() => tv.last('welcome'), 'welcome'); tv.line.say('인사말 써 줘'); await until(() => tv.last('ok'), 'started'); expect(e.runner.store.list().map((w) => [w.text, w.from])).toEqual([['인사말 써 줘', 'device']]);
  const { kept } = tv.last('keep')!; tv.line.stop(); e.stop(); await until(async () => !(await answers(e.port)), 'closed with its server');

  const again = await elanous({ port: e.port }, e.home); await until(() => answers(e.port), 'open again by itself');
  const back = device(e.port, kept); await until(() => back.last('welcome'), 'back with its key');
  expect(await again.cli('off')).toStartWith('Off.'); await until(async () => !(await answers(e.port)), 'closed'); await until(() => back.last('lost'), 'the device hears it');
  expect(await again.cli('on')).toStartWith('On.'); expect(await again.cli('end', kept.id)).toBe('Ended'); const gone = device(e.port, kept); await until(() => gone.last('ended'), 'refused'); expect((await again.call('GET')).body.devices).toEqual([]);
});
test('repeated and concurrent door requests publish once and withdraw once per opening', async () => {
  let published = 0, withdrawn = 0;
  const e = await elanous({ announce: () => { published++; return () => { withdrawn++; }; } });
  const first = await Promise.all([e.call('POST', '/door', { on: true }), e.call('POST', '/door', { on: true })]);
  expect(first.map(r => r.body.state)).toEqual(['on', 'on']);
  expect(published).toBe(1); expect(withdrawn).toBe(0);
  const closed = await Promise.all([e.call('POST', '/door', { on: false }), e.call('POST', '/door', { on: false })]);
  expect(closed.map(r => r.body.state)).toEqual(['off', 'off']);
  expect(published).toBe(1); expect(withdrawn).toBe(1);
  expect((await e.call('POST', '/door', { on: true })).body.state).toBe('on');
  expect(published).toBe(2); e.stop(); expect(withdrawn).toBe(2);
});
test('a failed announcement leaves the door open, and it is tried again', async () => {
  let works = false, published = 0, withdrawn = 0;
  const e = await elanous({ announce: () => { if (!works) throw new Error('network unavailable'); published++; return () => { withdrawn++; throw new Error('gone'); }; } });
  expect((await e.call('POST', '/door', { on: true })).body.state).toBe('on');
  const tv = device(e.port), { digits } = await until(() => tv.last('digits'), 'a screen that knows the address joins'); expect((await e.call('POST', '/accept', { digits })).body.ok).toBe(true);
  await until(() => tv.last('welcome'), 'welcome'); expect(published).toBe(0);
  works = true; e.net.face = 'b'; await until(() => published === 1, 'announced at the next look'); expect(tv.last('lost')).toBeUndefined();
  expect((await e.call('POST', '/door', { on: false })).body.state).toBe('off'); expect(withdrawn).toBe(1); expect(await answers(e.port)).toBe(false);
});
test('scanned references reject another door and an expired wait without joining; typed digits still work', async () => {
  let now = 1_000_000; // not-policy: deterministic clock for the five-minute boundary
  const a = await elanous({ now: () => now }), b = await elanous({ now: () => now });
  await a.call('POST', '/door', { on: true }); await b.call('POST', '/door', { on: true });
  const one = device(a.port), two = device(b.port);
  const first = await until(() => one.last('digits'), 'first code'), second = await until(() => two.last('digits'), 'second code');
  expect((await b.call('POST', '/accept', { digits: first.digits, ref: first.ref, kind: 'appletv' })).body).toMatchObject({ ok: false, why: 'wrong' });
  expect((await b.call('POST', '/accept', { digits: second.digits, ref: second.ref, kind: 'lg' })).body).toMatchObject({ ok: false, why: 'wrong' });
  expect((await b.call('GET')).body.devices).toEqual([]);
  expect((await b.call('POST', '/accept', { digits: second.digits, ref: second.ref, kind: 'appletv' }, 'somebody')).status).toBe(401);
  expect((await b.call('POST', '/accept', { digits: second.digits, ref: second.ref })).body).toMatchObject({ ok: true });
  now += 5 * 60_000 - 1; // not-policy: one millisecond before the documented expiry boundary
  expect(((await a.call('GET')).body.waiting as unknown[]).length).toBe(1);
  now += 1; // not-policy: the documented five-minute expiry boundary
  expect(((await a.call('GET')).body.waiting as unknown[]).length).toBe(0);
  expect((await a.call('POST', '/accept', { digits: first.digits, ref: first.ref, kind: 'appletv' })).body).toMatchObject({ ok: false, why: 'wrong' });
  expect((await a.call('GET')).body.devices).toEqual([]);
});
test('glasses from outside: refused until a yes of its own, joined through a real relay by a link worth once, back after a restart, out again', async () => {
  const home = mkdtempSync(join(tmpdir(), 'house-devices-')), identityFile = join(elanousConfigDir(), 'house-devices-relay', `${randomUUID()}.json`), identity = await loadOrCreateRelayHostIdentity(identityFile);
  const relayAt = (port: number) => startRelayServer({ hostname: '127.0.0.1', port, deviceTickets: true, autoAppRegistration: { register() {}, unregister() {} }, trustedHostKeys: new Map([[identity.serverId, identity.hostSigningPublicKey]]) }); let relay = relayAt(0); undo.push(() => { relay.stop(); rmSync(identityFile, { force: true }); });
  setUserConfigOverlay((c) => ({ ...c, nexus: { ...c.nexus, relay: { enabled: true, url: `ws://127.0.0.1:${relay.port}/host`, identityFile } } }) as typeof c); undo.push(() => setUserConfigOverlay(null));
  const apps = { handle: async () => undefined, close() {} } as unknown as Parameters<typeof startNexusHttpServer>[0]['appHost'];
  const glasses = (ticket?: string, kept?: KeptKey) => { const news: LineNews[] = [], line = deviceLine({ address: '', kind: 'glasses', name: '안경', outside: { relay: `ws://127.0.0.1:${relay.port}`, computer: identity.serverId, ...(ticket ? { ticket } : {}) }, ...(kept ? { kept } : {}), news: (m) => news.push(m) }); undo.push(line.stop); return { line, last: <K extends LineNews['k']>(k: K) => news.filter((m): m is Extract<LineNews, { k: K }> => m.k === k).at(-1), count: (k: LineNews['k']) => news.filter((m) => m.k === k).length }; };
  const e = await elanous({}, home, apps); await until(async () => (await e.call('GET')).body.outside === 'off', 'the relay line, and no yes yet');
  expect(await e.cli('invite')).toStartWith('! Off'); expect((await e.call('POST', '/outside', { on: true }, 'somebody')).status).toBe(401); expect(readdirSync(home).some((f) => f.startsWith('device'))).toBe(false);
  expect(await e.cli('outside', 'on')).toStartWith('On.'); expect(await answers(e.port)).toBe(false); // the home network has not been allowed, and stays shut
  const link = await e.cli('invite'), [, ticket, computer] = /^https:\/\/elanous-glass\.vercel\.app\/#t=(edt_[\w-]{43})&c=([a-f0-9]{64})$/u.exec(link)!; expect(computer).toBe(identity.serverId);
  const code = new URL((await e.call('POST', '/outside/invite', {})).body.code as string); expect([code.protocol, code.searchParams.get('appName')]).toEqual(['fb-viewapp:', '엘라누스']); const old = glasses(ticket); // the glasses read the same kind of link out of the code, and a new one ends the first
  const g = glasses(/#t=(edt_[\w-]{43})&/u.exec(code.searchParams.get('appUrl')!)![1]), { digits } = await until(() => g.last('digits'), 'digits'); expect(await e.cli('accept', digits)).toStartWith('Joined: ');
  // Without another word it may look and say, never decide.
  expect(await until(() => g.last('welcome'), 'welcome')).toMatchObject({ may: ['see', 'say'] }); expect((await e.call('GET')).body.devices).toMatchObject([{ kind: 'glasses', outside: true }]);
  const again = glasses(/#t=(edt_[\w-]{43})&/u.exec(code.searchParams.get('appUrl')!)![1]); await Bun.sleep(150); expect(again.last('digits')).toBeUndefined(); expect(old.last('digits')).toBeUndefined(); again.line.stop(); old.line.stop(); const { kept } = g.last('keep')!; g.line.stop(); e.stop();
  const next = await elanous({ port: e.port }, home, apps), back = glasses(undefined, kept); await until(() => back.last('welcome'), 'back by itself after the restart');
  // The relay itself starts again and remembers no ticket: the computer comes back, names them once more, and the glasses are in without a word.
  const port = relay.port!, before = Date.now(), welcomes = back.count('welcome'); relay.stop(); await until(() => back.last('lost'), 'the relay is away'); relay = relayAt(port); await until(() => back.count('welcome') > welcomes, 'back after the relay', 20_000); console.log(`relay away to glasses back: ${Date.now() - before} ms`);
  const cut = back.count('lost'); expect(await next.cli('outside', 'off')).toStartWith('Off.'); await until(() => back.count('lost') > cut, 'cut'); expect((await next.call('GET')).body).toMatchObject({ outside: 'off', state: 'off' });
}, 40_000);
test('another network closes it by itself within one look, and home opens it again', async () => {
  const e = await elanous(); await e.cli('on'); e.net.now = { id: 'cafe', address: '127.0.0.1' }; e.net.face = 'b'; await until(async () => !(await answers(e.port)), 'closed');
  expect(await e.cli('list')).toContain('another network'); e.net.now = { id: 'home', address: '127.0.0.1' }; e.net.face = 'c'; await until(() => answers(e.port), 'open at home');
});
test('a headquarters and a server are not offered it, also with the file of an earlier yes', async () => {
  const yes = await elanous(); await yes.cli('on'); yes.stop();
  for (const more of [{ federation: () => true }, { platform: 'linux' as const }]) {
    const e = await elanous({ ...more, port: yes.port }, yes.home); expect(await e.cli('on')).toStartWith('! Not here'); await Bun.sleep(60); expect(await answers(e.port)).toBe(false); expect((await e.call('GET')).body).toMatchObject({ state: 'not-offered', outside: 'not-offered' }); expect((await e.call('POST', '/outside', { on: true })).status).toBe(409); e.stop();
  }
});
test('a taken port is said, and the door opens by itself once it is free', async () => {
  const e = await elanous(), other = createServer().listen(e.port, '127.0.0.1'); undo.push(() => other.close()); await new Promise((r) => other.once('listening', r));
  expect(await e.cli('on')).toStartWith('! The port could not be opened'); await new Promise((r) => other.close(r)); await until(() => answers(e.port), 'open by itself'); expect((await e.call('GET')).body.state).toBe('on');
});
test('a network is named by its router, on a Mac and on Windows', () => {
  expect(macRoute('   route to: default\n    gateway: 192.168.0.1\n  interface: en0\n')).toEqual({ router: '192.168.0.1', face: 'en0' }); expect(macRoute('  interface: utun4\n')).toBeNull();
  expect(routerMark('? (192.168.0.1) at a4:2b:b0:c:1:ff on en0 ifscope [ethernet]\n', '192.168.0.1')).toBe('a4:2b:b0:0c:01:ff'); expect(routerMark('? (192.168.0.1) at (incomplete) on en0\n', '192.168.0.1')).toBeNull();
  expect(windowsRoute('  0.0.0.0  0.0.0.0  10.0.0.1  10.0.0.9  55\r\n  0.0.0.0  0.0.0.0  192.168.0.1  192.168.0.7  25\r\n')).toEqual({ router: '192.168.0.1', address: '192.168.0.7' });
  expect(routerMark('\r\n  192.168.0.10   11-22-33-44-55-66  dynamic\r\n  192.168.0.1    a4-2b-b0-0c-01-ff  dynamic\r\n', '192.168.0.1')).toBe('a4:2b:b0:0c:01:ff');
});

test('owner guest count follows the open door and rejects invalid and unauthorized requests', async () => {
  const e = await elanous();
  expect((await e.call('POST', '/guest-count', { direction: 'in' })).status).toBe(409);
  await e.call('POST', '/door', { on: true });
  expect((await e.call('POST', '/guest-count', { direction: 'in' }, 'somebody')).status).toBe(401);
  expect((await e.call('POST', '/guest-count', { direction: 'unknown' })).status).toBe(404);
  expect((await e.call('POST', '/guest-count', { direction: 'in' })).body).toEqual({ ok: true });
  const tv = device(e.port), { digits } = await until(() => tv.last('digits'), 'digits');
  await e.call('POST', '/accept', { digits, may: ['see'] });
  expect((await until(() => tv.last('house'), 'house count')).inside).toBe(1);
  expect((await e.call('POST', '/guest-count', { direction: 'out' })).body).toEqual({ ok: true });
  expect((await until(() => tv.last('house')?.inside === 0 && tv.last('house'), 'zero')).inside).toBe(0);
});
