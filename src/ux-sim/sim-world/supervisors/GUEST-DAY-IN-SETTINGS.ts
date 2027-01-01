import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { createServer } from 'node:net';
import { chromium } from 'playwright-core';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import { guestsNow, HOME_GRAPHS, offeredGraphs } from '../../../device-door/can-do.js';
import { setGuestGraphs } from '../../../device-door/guest-day.js';
import { deviceLine, type LineNews } from '../../../device-door/device-line.js';
import { createHouseDevices } from '../../../device-door/house-devices.js';
import { ExecRequestRunner } from '../../../exec-requests/runner.js';
import { ExecRequestStore } from '../../../exec-requests/store.js';
import { getElanousConfigDir, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { createDevProxyRuntimeRef } from '../../../nexus/api/admin-dev-proxy.js';
import { routeRequest, type NexusHttpServerOpts } from '../../../nexus/api/http-server.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const owner = 'scene-owner-key';
const port = () => new Promise<number>((done) => { const s = createServer().listen(0, '127.0.0.1', () => { const n = (s.address() as { port: number }).port; s.close(() => done(n)); }); });

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GUEST-DAY-IN-SETTINGS', title: 'The owner opens and closes guest time on the phone',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'guest-day-settings'); mkdirSync(root, { recursive: true });
    const oldSource = getElanousConfigDirOverrideSource(), oldConfig = oldSource ? getElanousConfigDir() : undefined;
    setElanousConfigDir(root);
    let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
    let server: ReturnType<typeof Bun.serve> | undefined;
    const lines: ReturnType<typeof deviceLine>[] = [];
    let house: ReturnType<typeof createHouseDevices> | undefined;
    try {
      const wait = async <T>(find: () => T | undefined | false, what: string): Promise<T> => {
        for (let n = 0; n < 600; n++) { const result = find(); if (result) return result; await Bun.sleep(10); } // not-policy: bound the scene to six seconds; wait-reason: the real device and runner answer asynchronously
        throw new Error(`expected ${what}; observed no such event within six seconds`);
      };
      const devicePort = await port();
      const runner = new ExecRequestRunner({ root, store: new ExecRequestStore(root), graphs: async () => [], plan: async () => [] });
      house = createHouseDevices({ dir: root, root, runner: () => runner, ledger: new DecisionLedger({ stateDir: root }), federation: () => false, platform: 'darwin', port: devicePort, network: async () => ({ id: 'home', address: '127.0.0.1' }), announce: () => () => {}, stayAwake: { acquire: () => () => {} } });
      const opts = { metaApi: { bearerToken: owner, noAuth: false }, houseDevices: house } as unknown as NexusHttpServerOpts;
      const dispatch = async (req: Request) => await routeRequest(req, opts, {} as never, null, createDevProxyRuntimeRef()) ?? new Response(null, { status: 404 });
      const send = (path: string, init?: RequestInit) => dispatch(new Request(`http://localhost${path}`, init));
      const opened = await send('/v1/house-devices/door', { method: 'POST', headers: { authorization: `Bearer ${owner}` }, body: JSON.stringify({ on: true }) });
      assert.equal(opened.status, 200, `expected the real home door to open; observed ${opened.status}`);
      const connect = async (name: string) => {
        const news: LineNews[] = [];
        const line = deviceLine({ address: `127.0.0.1:${devicePort}`, kind: 'lg', name, news: (m) => news.push(m) }); lines.push(line);
        const digits = await wait(() => news.find((m) => m.k === 'digits'), `${name} pairing digits`);
        const accepted = await send('/v1/house-devices/accept', { method: 'POST', headers: { authorization: `Bearer ${owner}` }, body: JSON.stringify({ digits: digits.digits, may: ['see', 'say'], titles: true, answers: true }) });
        assert.equal(accepted.status, 200, `expected ${name} to pair; observed HTTP ${accepted.status}`);
        await wait(() => news.find((m) => m.k === 'welcome'), `${name} welcome`);
        return { line, news };
      };
      const screen = await connect('거실'), guest = await connect('손님');
      const bundle = await Bun.build({ entrypoints: [join(import.meta.dir, '../../../../apps/pwa/src/components/settings/guest-day-page.fixture.tsx')], target: 'browser', minify: false });
      assert.equal(bundle.success, true, `expected the real card to build; observed ${JSON.stringify(bundle.logs)}`);
      const js = await bundle.outputs[0]!.text();
      const pwa = join(import.meta.dir, '../../../../apps/pwa'), requirePwa = createRequire(join(pwa, 'package.json'));
      const postcss = requirePwa('postcss'), tailwind = requirePwa('@tailwindcss/postcss');
      const stylesheet = join(pwa, 'src/app/globals.css');
      const css: string = (await postcss([tailwind({ base: pwa })]).process(readFileSync(stylesheet, 'utf8'), { from: stylesheet })).css;
      let failSave = false;
      server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch(req) {
        const path = new URL(req.url).pathname;
        if (path === '/') return new Response('<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/page.css"></head><body><main id="root"></main><script src="/page.js"></script></body></html>', { headers: { 'content-type': 'text/html; charset=utf-8' } });
        if (path === '/page.css') return new Response(css, { headers: { 'content-type': 'text/css; charset=utf-8' } });
        if (path === '/page.js') return new Response(js, { headers: { 'content-type': 'application/javascript; charset=utf-8' } });
        if (failSave && path === '/v1/guest-day' && req.method === 'POST') return Response.json({ error: 'save-failed' }, { status: 500 });
        return dispatch(req);
      } });
      browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH || '/usr/local/bin/chromium', env: { ...process.env, TMPDIR: '/tmp' }, args: ['--no-sandbox'] });
      const page = await browser.newPage({ viewport: { width: 320, height: 720 } }); // not-policy: a narrow phone viewport
      page.setDefaultTimeout(6_000); // not-policy: bound an absent control; wait-reason: the real browser and server render asynchronously
      await page.goto(`http://127.0.0.1:${server.port}/`);
      const sw = page.getByRole('switch', { name: '손님이 와요' });
      try { await sw.waitFor(); } catch { throw new Error(`expected the guest-day switch on the page; observed ${await page.locator('body').innerText()}`); }
      assert.equal(await sw.isChecked(), false, `expected guest time initially off; observed ${await sw.isChecked()}`);
      await page.locator('input:not([type=checkbox])').fill('친구들과 저녁');
      failSave = true; await sw.click();
      try { await page.getByRole('alert').waitFor(); } catch { throw new Error(`expected a visible save failure explanation; observed ${await page.locator('body').innerText()}`); }
      assert.equal(await sw.isChecked(), false, `expected failed save to leave switch off; observed ${await sw.isChecked()}`);
      assert.match(await page.getByRole('alert').innerText(), /저장하지 못했습니다/, 'expected a save failure explanation; observed a different alert');
      assert.equal(guestsNow(root), 'none', `expected failed save not to change state; observed ${guestsNow(root)}`);
      failSave = false; await sw.click();
      try { await page.waitForFunction(() => (document.querySelector('[role=switch]') as HTMLInputElement)?.checked); } catch { throw new Error(`expected the switch to turn on; observed checked=${await sw.isChecked()} and state=${guestsNow(root)}`); }
      assert.equal(guestsNow(root), 'here', `expected the switch to start guest time; observed ${guestsNow(root)}`);
      const drawing = page.getByRole('checkbox', { name: '그림 한 장 그리기' });
      try { await drawing.waitFor(); } catch { throw new Error(`expected the list of what a guest may start; observed ${await page.locator('body').innerText()}`); }
      assert.ok(await drawing.isChecked() && offeredGraphs(root).includes('guest-drawing'), `expected the drawing offered; observed ${JSON.stringify(offeredGraphs(root))}`);
      await drawing.click(); await wait(() => !offeredGraphs(root).includes('guest-drawing'), 'the drawing taken off the list');
      assert.deepEqual([...offeredGraphs(root)].sort(), HOME_GRAPHS.filter((id) => id !== 'guest-drawing').sort(), `expected the others still offered; observed ${JSON.stringify(offeredGraphs(root))}`);
      // Something on the list that is never for guests: once taken off it stays to be read, and cannot be put back.
      setGuestGraphs(root, [...offeredGraphs(root), 'not-installed']); await page.reload();
      const odd = page.getByRole('checkbox', { name: /^not-installed/ }); await odd.waitFor(); assert.ok(await odd.isChecked() && await odd.isEnabled(), 'expected it on the list, and that it can be taken off');
      await odd.click(); await wait(() => !offeredGraphs(root).includes('not-installed'), 'it is off the list'); await page.waitForFunction(() => [...document.querySelectorAll('fieldset input')].some((box) => (box as HTMLInputElement).disabled && !(box as HTMLInputElement).checked));
      assert.ok(await odd.isDisabled() && !await odd.isChecked() && /Never started for a guest|손님은 시작할 수 없어요/u.test(await page.locator('fieldset').innerText()), `expected it to stay with its reason; observed ${await page.locator('fieldset').innerText()}`);
      const disk = () => {
        const paths = [join(root, 'occasion.txt'), ...readdirSync(join(root, 'device-door')).map((name) => join(root, 'device-door', name))];
        return paths.filter((path) => /(?:occasion\.txt|can-do\.json|guest-day-before\.json|guest-day-intervals\.json)$/u.test(path)).map((path) => [path, readFileSync(path, 'utf8')]);
      };
      const beforeUnauthorized = disk();
      for (const authorization of [undefined, 'Bearer wrong-key']) {
        const forbidden = await send('/v1/guest-day', { method: 'POST', headers: authorization ? { authorization } : {}, body: JSON.stringify({ on: false }) });
        assert.equal(forbidden.status, 401, `expected no without owner key (${authorization ?? 'missing'}); observed HTTP ${forbidden.status}`);
        assert.deepEqual(disk(), beforeUnauthorized, `expected unauthorized request to leave guest-day files unchanged; observed ${JSON.stringify(disk())}`);
        assert.equal(guestsNow(root), 'here', `expected unauthorized request to leave guest time on; observed ${guestsNow(root)}`);
      }
      const secret = `손님 ${ctx.seed} 의 읽지 않은 문장`;
      const id = guest.line.say(secret), taken = await wait(() => guest.news.find((m) => (m.k === 'ok' || m.k === 'no') && m.id === id), 'guest sentence accepted');
      assert.equal(taken.k, 'ok', `expected the guest sentence accepted; observed ${JSON.stringify(taken)}`);
      assert.ok(taken.i, `expected an actual runner request; observed ${JSON.stringify(taken)}`);
      const item = await wait(() => screen.news.flatMap((m) => m.k === 'work' ? m.list : []).find((w) => w.i === taken.i), 'the request on the other screen');
      const allWork = screen.news.flatMap((m) => m.k === 'work' ? m.list : []);
      assert.ok(!JSON.stringify(allWork).includes(secret), `expected unread sentence hidden from the other screen; observed ${JSON.stringify(item)}`);
      const bounds = await page.evaluate(() => ({ width: document.documentElement.clientWidth, scroll: document.documentElement.scrollWidth, cut: [...document.querySelectorAll('section,header,h3,label,input,button,[role=switch]')].map((e) => { const r = e.getBoundingClientRect(); return { element: e.tagName, left: r.left, right: r.right }; }).filter((r) => r.left < 0 || r.right > document.documentElement.clientWidth) }));
      assert.ok(bounds.scroll <= bounds.width && bounds.cut.length === 0, `expected controls to fit phone width; observed ${JSON.stringify(bounds)}`);
      await sw.click();
      try { await page.waitForFunction(() => !(document.querySelector('[role=switch]') as HTMLInputElement)?.checked); } catch { throw new Error(`expected the switch to turn off; observed checked=${await sw.isChecked()} and state=${guestsNow(root)}`); }
      assert.equal(guestsNow(root), 'none', `expected second switch press to end guest time; observed ${guestsNow(root)}`);
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error)); }
    finally { for (const line of lines) line.stop(); await browser?.close(); server?.stop(true); house?.stop(); if (oldConfig && oldSource) setElanousConfigDir(oldConfig, oldSource); else resetElanousConfigDir(); }
  },
}];
