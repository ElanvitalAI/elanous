// Partial evidence: the door sends a distinct waiting reference over each real device line.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import sharp from 'sharp';
import jsQR from '../../../../apps/pwa/node_modules/jsqr';
import { pageLine } from '../../../../scripts/device-door/page-line.js';
import { join } from 'node:path';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import { createHouseDevices } from '../../../device-door/house-devices.js';
import { createServer } from 'node:net';
import { ExecRequestRunner } from '../../../exec-requests/runner.js';
import { ExecRequestStore } from '../../../exec-requests/store.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SCREEN-JOINS-BY-CAMERA', title: 'A waiting screen receives its own join reference',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'screens'); mkdirSync(root, { recursive: true });
    const undo: (() => void)[] = [];
    try {
      const runner = new ExecRequestRunner({ root, store: new ExecRequestStore(root), graphs: async () => [], callLLM: async () => '' });
      let now = 1_000_000; // not-policy: a clock for the expiry boundary
      const freePort = (): Promise<number> => new Promise((resolve) => { const socket = createServer().listen(0, '127.0.0.1', () => { const port = (socket.address() as { port: number }).port; socket.close(() => resolve(port)); }); });
      const makeHouse = async (dir: string) => { const port = await freePort(); const house = createHouseDevices({ dir, root: dir, runner: () => runner, ledger: new DecisionLedger({ stateDir: dir }), platform: 'darwin', federation: () => false, network: async () => ({ id: 'home', address: '127.0.0.1' }), port, now: () => now }); undo.push(house.stop); const call = (path: string, body?: unknown) => house.handle(new Request(`http://owner.invalid/v1/house-devices${path}`, body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) })); assert.equal((await call('/door', { on: true })).status, 200, 'Expected owner to open door'); return { port, call }; };
      const house = await makeHouse(root), other = await makeHouse(join(root, 'other'));
      const address = `127.0.0.1:${house.port}`;
      const wait = async <T>(find: () => T | undefined, label: string): Promise<T> => {
        for (let n = 0; n < 600; n++) { const got = find(); if (got !== undefined) return got; await Bun.sleep(10); }
        throw new Error(`Expected ${label}; observed timeout`);
      }; // wait-reason: real socket handshake is asynchronous
      const screenDir = join(process.cwd(), 'apps/stage-devices/tv/home'), output = join(root, 'page');
      const lineBundle = join(root, 'line.js'); await Bun.write(lineBundle, await pageLine());
      const build = Bun.spawn(['bun', join(screenDir, 'build.mjs'), output], { env: { ...process.env, LINE: lineBundle }, stdout: 'pipe', stderr: 'pipe' });
      const result = await build.exited;
      assert.equal(result, 0, `Expected packaged screen build; observed ${result}: ${await new Response(build.stderr).text()}`);
      const pages: JSDOM[] = [];
      for (let i = 0; i < 3; i++) { // not-policy: three simultaneous screens in this scene
        const page = new JSDOM(readFileSync(join(output, 'index.html'), 'utf8'), { url: 'http://screen.invalid/', runScripts: 'outside-only' }); pages.push(page); undo.push(() => page.window.close());
        // Only the external socket and the screen's remembered address are supplied; page scripts and device line are the packaged product.
        class ScreenSocket extends WebSocket { constructor(_url: string) { super(`ws://${address}/device`); } }
        Object.defineProperty(page.window, 'WebSocket', { value: ScreenSocket });
        Object.defineProperty(page.window, 'TextEncoder', { value: TextEncoder });
        Object.defineProperty(page.window, 'TextDecoder', { value: TextDecoder });
        for (const file of ['gallery.js', 'home.js', 'line.js', 'join-code.js', 'mine.js']) page.window.eval(readFileSync(join(output, file), 'utf8'));
        // Use the real remote-control form; only the outside socket is redirected to the test door.
        for (const ch of '0.1') {
          const key = page.window.document.querySelector<HTMLButtonElement>(`button[data-id="k${ch}"]`);
          if (!key) throw new Error(`Expected address key ${ch}; observed none`);
          key.click();
        }
        page.window.document.querySelector<HTMLButtonElement>('button[data-id="go"]')!.click();
      }
      const svgs = await Promise.all(pages.map((page) => wait(() => page.window.document.querySelector('svg.join-qr') ?? undefined, 'screen QR')));
      const decoded = await Promise.all(svgs.map(async (svg) => {
        const png = await sharp(Buffer.from(svg.outerHTML)).resize(600, 600, { kernel: 'nearest' }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
        const found = jsQR(new Uint8ClampedArray(png.data), png.info.width, png.info.height);
        assert.ok(found, 'Expected camera to decode screen QR; observed no code');
        return JSON.parse(found.data) as { v: number; kind: string; ref: string; digits: string };
      }));
      assert.equal(new Set(decoded.map((m) => m.ref)).size, 3, `Expected three references; observed ${decoded.map((m) => m.ref).join(', ')}`);
      assert.ok(decoded.every((m) => m.v === 1 && m.kind === 'lg' && /^\d{6}$/.test(m.digits) && /^[0-9a-f]{8}$/.test(m.ref)), `Expected data-only kind, digits and identifier; observed ${JSON.stringify(decoded)}`);
      const state = await (await house.call('')).json() as { waiting: { ref: string; kind: string; name: string }[]; devices: { name: string }[] };
      assert.deepEqual(decoded.map((m) => m.ref).sort(), state.waiting.map((w) => w.ref).sort(), 'Expected device references to match the door');
      for (let i = 0; i < pages.length; i++) assert.equal(pages[i]!.window.document.querySelector('.code')?.textContent?.replace(/\s/g, ''), decoded[i]!.digits, 'Expected printed and scanned digits to match');
      const foreign = await other.call('/accept', decoded[1]); assert.equal(foreign.status, 409, `Expected other door to reject code; observed ${foreign.status}`); assert.equal((await foreign.json() as { why: string }).why, 'wrong', 'Expected cross-door rejection like wrong digits');
      const scan = decoded[1]!, wanted = state.waiting.find((w) => w.ref === scan.ref && w.kind === scan.kind); assert.ok(wanted, 'Expected waiting name for scanned screen');
      const accepted = await house.call('/accept', { ...scan, name: 'Second screen', may: ['see'], titles: false, answers: false }); assert.equal(accepted.status, 200, `Expected second screen to join; observed ${accepted.status}`);
      await wait(() => pages[1]!.window.document.querySelector('.join-qr') ? undefined : true, 'second screen welcome');
      const after = await (await house.call('')).json() as typeof state;
      assert.deepEqual(after.devices.map((d) => d.name), ['Second screen'], 'Expected only second screen in store');
      assert.deepEqual(after.waiting.map((w) => w.ref).sort(), [decoded[0]!.ref, decoded[2]!.ref].sort(), 'Expected first and third screens still waiting');
      assert.ok(pages[0]!.window.document.querySelector('.join-qr') && pages[2]!.window.document.querySelector('.join-qr'), 'Expected first and third screens still displaying codes');
      const typed = await house.call('/accept', { digits: decoded[2]!.digits, ref: decoded[2]!.ref }); assert.equal(typed.status, 200, `Expected typed digits to join; observed ${typed.status}`);
      now += 5 * 60_000; // not-policy: advance to the documented expiry boundary
      const expired = await house.call('/accept', decoded[0]); assert.equal(expired.status, 409, `Expected expired code refused; observed ${expired.status}`); assert.equal((await expired.json() as { why: string }).why, 'wrong', 'Expected expired rejection like wrong digits');
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error)); }
    finally { for (const f of undo.reverse()) f(); }
  },
}];
