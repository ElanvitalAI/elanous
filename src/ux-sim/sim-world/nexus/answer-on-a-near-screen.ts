// The real answer of the chat in a browser, the owner's route, the real door and the page of a television in the same browser. Played: the house and the picture.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import { createHouseDevices } from '../../../device-door/house-devices.js';
import { sparePage } from '../../../device-door/spare-page.js';
import { ExecRequestRunner } from '../../../exec-requests/runner.js';
import { ExecRequestStore } from '../../../exec-requests/store.js';
import { createDevProxyRuntimeRef } from '../../../nexus/api/admin-dev-proxy.js';
import { routeRequest, type NexusHttpServerOpts } from '../../../nexus/api/http-server.js';
import { generateDaemonKeyPair } from '../../../relay/channel.js';
import { createDeviceList } from '../../../device-door/device-list.js';
import { createDeviceDoor, type DoorSources } from '../../../device-door/door.js';
import { deviceLine, type KeptKey, type LineNews } from '../../../device-door/device-line.js';
import type { RawWork } from '../../../device-door/what-it-sees.js';
import { simkitPorts } from '../../simkit/isolation.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const owner = 'scene-owner-key', ANSWERS = join(import.meta.dir, '../../../../apps/pwa');
const WHALE = '<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="800" viewBox="0 0 1200 800"><rect width="1200" height="800" fill="#F7EED7"/><path d="M220 470c40-170 240-250 430-215 150 28 235 120 255 205 40-10 85-55 90-120 45 25 70 70 60 120 35-25 85-25 120 0-45 70-125 105-215 100-70 95-190 130-330 130-220 0-390-75-410-220z" fill="#1D2751"/><path d="M250 520c120 95 380 130 560 30-70 85-170 118-300 118-140 0-235-55-260-148z" fill="#DDE3F6"/><circle cx="360" cy="440" r="16" fill="#F2F1EE"/><path d="M470 215c-15-55-60-70-95-55M480 215c10-60 60-80 100-60" fill="none" stroke="#3556B8" stroke-width="16" stroke-linecap="round"/></svg>';
const freePort = () => new Promise<number>((done) => { const s = createServer().listen(0, '127.0.0.1', () => { const n = (s.address() as { port: number }).port; s.close(() => done(n)); }); });
async function styles(): Promise<string> {
  const from = createRequire(join(ANSWERS, 'package.json')), sheet = join(ANSWERS, 'src/app/globals.css');
  return (await from('postcss')([from('@tailwindcss/postcss')({ base: ANSWERS })]).process(readFileSync(sheet, 'utf8'), { from: sheet })).css;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ANSWER-ON-A-NEAR-SCREEN',
  title: 'A picture of the chat stands on the chosen screen and is taken down',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'near-screen'); mkdirSync(root, { recursive: true });
    let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined, server: ReturnType<typeof Bun.serve> | undefined, house: ReturnType<typeof createHouseDevices> | undefined;
    try {
      const at = await freePort(), runner = new ExecRequestRunner({ root, store: new ExecRequestStore(root), graphs: async () => [], plan: async () => [] });
      house = createHouseDevices({ dir: root, root, runner: () => runner, ledger: new DecisionLedger({ stateDir: root }), federation: () => false, platform: 'darwin', port: at, network: async () => ({ id: 'home', address: '127.0.0.1' }), announce: () => () => {}, stayAwake: { acquire: () => () => {} } });
      const opts = { metaApi: { bearerToken: owner, noAuth: false }, houseDevices: house } as unknown as NexusHttpServerOpts;
      const dispatch = async (req: Request) => await routeRequest(req, opts, {} as never, null, createDevProxyRuntimeRef()) ?? new Response(null, { status: 404 });
      const call = (path: string, body?: unknown, key = owner) => dispatch(new Request(`http://localhost/v1/house-devices${path}`, { headers: { authorization: `Bearer ${key}` }, ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }) }));
      const bundle = await Bun.build({ entrypoints: [join(ANSWERS, 'src/components/chat/to-screen-page.fixture.tsx')], target: 'browser', define: { 'process.env.NODE_ENV': '"production"' } });
      assert.equal(bundle.success, true, `expected the real chat answer to build; observed ${JSON.stringify(bundle.logs)}`);
      const js = await bundle.outputs.find((o) => o.kind === 'entry-point')!.text(), css = await styles(), tv = await sparePage(`127.0.0.1:${at}`), html = { 'content-type': 'text/html; charset=utf-8' };
      server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch(req) {
        const path = new URL(req.url).pathname;
        if (path === '/') return new Response('<!doctype html><html lang="ko"><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/page.css"></head><body><main id="root"></main><script>process={env:{}}</script><script type="module" src="/page.js"></script></body></html>', { headers: html });
        if (path === '/tv') return new Response(tv, { headers: html });
        if (path === '/page.css') return new Response(css, { headers: { 'content-type': 'text/css; charset=utf-8' } });
        if (path === '/page.js') return new Response(js, { headers: { 'content-type': 'application/javascript; charset=utf-8' } });
        if (path === '/whale.svg') return new Response(WHALE, { headers: { 'content-type': 'image/svg+xml' } });
        return dispatch(req);
      } });
      browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH || '/usr/local/bin/chromium', env: { ...process.env, TMPDIR: '/tmp' }, args: ['--no-sandbox'] });
      const chat = await (await browser.newContext({ viewport: { width: 402, height: 874 }, locale: 'ko-KR' })).newPage(); // not-policy: the phone of the review pictures
      const wall = await (await browser.newContext({ viewport: { width: 1920, height: 1080 } })).newPage(); // not-policy: a television
      for (const page of [chat, wall]) page.setDefaultTimeout(10_000); // not-policy: bound an absent control; wait-reason: browser, door and server answer asynchronously
      const broken: string[] = []; for (const page of [chat, wall]) page.on('pageerror', (error: Error) => broken.push(`${error.message} ${error.stack ?? ""}`.slice(0, 400)));
      const seen = async (what: string, step: () => Promise<unknown>) => { try { await step(); } catch { throw new Error(`expected ${what}; observed chat ${JSON.stringify(await chat.locator('body').innerText())}, television ${JSON.stringify(await wall.locator('body').innerText())}, errors ${JSON.stringify(broken)}`); } };
      const shot = async (page: typeof chat, name: string) => { if (process.env.SCENE_PICTURES) await page.screenshot({ path: join(process.env.SCENE_PICTURES, `${name}.png`) }); };
      const show = chat.locator('[data-el="chat.to-screen.show"]'), down = chat.locator('[data-el="chat.to-screen.down"]'), glass = wall.locator('.shown img');
      const drawn = async () => { await chat.goto(`http://127.0.0.1:${server!.port}/`); await seen('the drawing in the answer', () => chat.waitForFunction(() => { const i = document.querySelector('[data-answer=drawing] img') as HTMLImageElement | null; return !!i?.complete && i.naturalWidth > 0; })); };

      await drawn(); await Bun.sleep(300); // wait-reason: the page asks once for the screens; there is nothing to wait for when none is there
      assert.equal(await show.count(), 0, `expected no button without a screen; observed ${await show.count()}`);
      assert.equal((await call('/door', { on: true })).status, 200, 'expected the door of the house to open; observed a refusal');
      await wall.goto(`http://127.0.0.1:${server.port}/tv`); await seen('six digits on the television', () => wall.locator('.code').waitFor());
      const digits = (await wall.locator('.code').innerText()).replace(/\D/gu, '');
      assert.equal((await call('/accept', { digits, name: '사무실 큰 화면', may: ['see'], titles: true, answers: true })).status, 200, `expected the television to join with ${digits.length} digits; observed a refusal`);
      await seen('the television to be joined', () => wall.locator('.join').waitFor({ state: 'detached' }));

      await drawn(); await seen('the button under the drawing', () => show.waitFor());
      assert.equal(await chat.locator('[data-answer=question] [data-el="chat.to-screen"]').count(), 0, 'expected no button under a question; observed one');
      await shot(chat, '1-button'); await show.click(); await seen('one line about the guests', () => chat.getByText('손님이 볼 수 있어요').waitFor());
      assert.equal(await glass.count(), 0, 'expected nothing on the television before the yes; observed a picture'); await shot(chat, '2-ask');
      await chat.locator('[data-el="chat.to-screen.yes"]').click(); await seen('the drawing on the television', () => glass.waitFor());
      const size = await glass.evaluate((i: HTMLImageElement) => i.decode().then(() => [i.naturalWidth, i.naturalHeight])); assert.deepEqual(size, [1200, 800], `expected the whole drawing; observed ${size}`);
      await seen('«내리기» in the chat', () => down.waitFor()); await shot(chat, '3-down'); await shot(wall, '4-television');
      await drawn(); await seen('«내리기» also after the page was opened again', () => down.waitFor());

      const [screen] = (await (await call('/screens')).json() as { screens: { id: string; shows?: string }[] }).screens;
      assert.equal((await call('/screens', undefined, 'somebody')).status, 401, 'expected the list to be the owner\'s; observed another answer');
      assert.equal((await call('/show', { screen: screen!.id, id: screen!.shows }, 'somebody')).status, 401, 'expected only the owner to take it down; observed another answer');
      const bad = await (await call('/show', { screen: screen!.id, id: 'page', picture: 'https://example.com/a.jpg', confirmed: true })).json(); assert.deepEqual(bad, { state: 'not-allowed' }, `expected no address to go to a screen; observed ${JSON.stringify(bad)}`);
      await down.click(); await seen('the drawing to be gone from the television', () => glass.waitFor({ state: 'detached' })); await seen('the first button again', () => show.waitFor());

      await show.click(); await chat.locator('[data-el="chat.to-screen.yes"]').click(); await seen('the drawing a second time', () => glass.waitFor());
      await wall.reload(); await seen('the television back on its line', () => wall.waitForFunction(() => !!(window as unknown as { HOME?: { may?: unknown } }).HOME?.may));
      assert.equal(await glass.count(), 0, 'expected a television that left to come back empty; observed the drawing');
      await drawn(); await seen('the first button, for nothing stands there now', () => show.waitFor());
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error)); }
    finally { await browser?.close(); server?.stop(true); house?.stop(); }
  },
}, {
  // The spoken way to the same screen (bring-to-screen.ts).
  id: 'SPOKEN-RESULT-FORGOTTEN-BY-A-SCREEN-THAT-LEFT',
  title: 'A disconnected screen does not resume a previously requested result',
  async run(ctx) {
    const work: RawWork[] = [];
    const sources: DoorSources = {
      work: async () => work, asks: async () => [], answer: async () => 'gone',
      start: async () => { work.push({ id: 'drawing', text: 'draw a whale', status: 'done', start: 1, summary: '', seats: [], picture: '<svg></svg>' }); return 'drawing'; },
    };
    const devices = createDeviceList(join(ctx.universeRoot, 'devices'));
    const door = createDeviceDoor({ keys: await generateDaemonKeyPair(), devices, sources, root: ctx.universeRoot, lookMs: 25 }); // not-policy: responsive simulated devices
    const lines: ReturnType<typeof deviceLine>[] = [];
    const until = async <T>(read: () => T | undefined, label: string): Promise<T> => {
      for (let n = 0; n < 300; n++) { const found = read(); if (found !== undefined) return found; await Bun.sleep(10); } // wait-reason: allow the real encrypted sockets to exchange messages; not-policy: three second test deadline
      throw new Error(`${label}: expected within 3 seconds; observed timeout`);
    };
    try {
      const port = simkitPorts()[0]; assert.ok(port, 'expected a reserved port; observed none');
      const address = `127.0.0.1:${door.listen('127.0.0.1', port)}`;
      const connect = (kind: 'ipad' | 'lg', name: string, kept?: KeptKey) => {
        const news: LineNews[] = [];
        const line = deviceLine({ address, kind, name, ...(kept ? { kept } : {}), news: (event) => news.push(event) });
        lines.push(line);
        const last = <K extends LineNews['k']>(k: K) => news.filter((event): event is Extract<LineNews, { k: K }> => event.k === k).at(-1);
        return { line, news, last };
      };
      const joinDevice = async (kind: 'ipad' | 'lg', name: string) => {
        const d = connect(kind, name);
        const digits = await until(() => d.last('digits'), `${name} pairing`);
        const accepted = door.accept(digits.digits, { may: kind === 'ipad' ? ['see', 'say'] : ['see'], titles: true, answers: true });
        assert.equal(accepted.ok, true, `${name}: expected accepted pairing; observed ${JSON.stringify(accepted)}`);
        const kept = (await until(() => d.last('keep'), `${name} key`)).kept;
        await until(() => d.last('welcome'), `${name} welcome`);
        return { ...d, kept };
      };
      const phone = await joinDevice('ipad', 'phone');
      const screen = await joinDevice('lg', 'office');
      const say = async (text: string) => {
        const id = phone.line.say(text);
        return await until(() => phone.news.find((event) => (event.k === 'ok' || event.k === 'no') && event.id === id), `reply to ${text}`);
      };
      assert.equal((await say('draw a whale')).k, 'ok', 'expected drawing work accepted');
      assert.equal((await say('show it on the office')).k, 'ok', 'expected explicit screen request accepted');
      await until(() => screen.last('work')?.list.some((item) => item.i === 'drawing' && item.front) ? true : undefined, 'drawing in front');
      screen.line.stop();
      await until(() => door.deviceList().find((device) => device.name === 'office')?.connected === false ? true : undefined, 'screen disconnected');
      // A look while the screen is absent is the real door's disconnect path.
      await door.look();
      const back = connect('lg', 'office', screen.kept);
      await until(() => back.last('welcome'), 'screen reconnect');
      const seen = await until(() => back.last('work'), 'screen work after reconnect');
      assert.equal(seen.list.some((item) => item.i === 'drawing' && item.front), false, 'expected no resumed front request; observed drawing in front');
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error)); }
    finally { for (const line of lines) line.stop(); door.close(); }
  },
}];
