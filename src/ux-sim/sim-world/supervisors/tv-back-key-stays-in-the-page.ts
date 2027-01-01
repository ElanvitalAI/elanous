import assert from 'node:assert/strict';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { JSDOM } from 'jsdom';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import { deviceLine, type LineNews } from '../../../device-door/device-line.js';
import { createDeviceList, doorKeys } from '../../../device-door/device-list.js';
import { createDeviceDoor } from '../../../device-door/door.js';
import { createElanousSources } from '../../../device-door/elanous-sources.js';
import { guestsOn, guestsOff } from '../../../device-door/guest-day.js';
import { ExecRequestRunner } from '../../../exec-requests/runner.js';
import { ExecRequestStore } from '../../../exec-requests/store.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TV-BACK-KEY-STAYS-IN-THE-PAGE', title: 'Back on a guest television',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'back-key'); mkdirSync(root, { recursive: true });
    const undo: (() => void)[] = [];
    try {
      const wait = async (find: () => boolean, expected: string) => { for (let n = 0; n < 600; n++) { if (find()) return; await Bun.sleep(10); } throw new Error(`expected ${expected}; observed timeout`); }; // not-policy: bounded local connection polling; wait-reason: allow the real door to deliver news
      guestsOn(root, 'evening');
      const runner = new ExecRequestRunner({ root, store: new ExecRequestStore(root), graphs: async () => [], callLLM: async () => '{}' });
      const door = createDeviceDoor({ keys: await doorKeys(root), devices: createDeviceList(root), lookMs: 15, sources: createElanousSources({ runner, ledger: new DecisionLedger({ stateDir: root }), root, configDir: root }) }); // not-policy: short local polling interval
      undo.push(() => door.close());
      const address = `127.0.0.1:${door.listen('127.0.0.1', 0)}`;
      const base = 'apps/stage-devices/tv/home/';
      const html = readFileSync(base + 'index.html', 'utf8');
      const page = new JSDOM(html, { url: 'http://tv.local/', runScripts: 'outside-only' }); undo.push(() => page.window.close());
      const w = page.window as any; let now = 10000, expiry: (() => void) | undefined;
      w.Date.now = () => now;
      const realTimeout = w.setTimeout.bind(w), realClear = w.clearTimeout.bind(w);
      w.setTimeout = (fn: () => void, ms: number) => ms === 4000 ? (expiry = fn, 99999) : realTimeout(fn, ms); // not-policy: identify the four-second page timer; wait-reason: advance the clock without waiting
      w.clearTimeout = (id: number) => { if (id === 99999) expiry = undefined; else realClear(id); }; // not-policy: fake timer handle
      const news: LineNews[] = []; let line: ReturnType<typeof deviceLine> | undefined;
      w.ELANOUS_JOIN_CODE = { render: () => w.document.createElement('div') };
      w.ELANOUS_LINE = { deviceLine: (o: any) => { line = deviceLine({ address, kind: o.kind, name: o.name, news: (m) => { news.push(m); o.news(m); } }); return line; } };
      w.localStorage.setItem('elanous-home', JSON.stringify({ address, key: 'placeholder' }));
      const scripts = [...html.matchAll(/<script src="([^"]+)"><\/script>/g)].map(m => m[1] === 'pretend.js' ? 'mine.js' : m[1]);
      for (const file of scripts) w.eval(readFileSync(base + file, 'utf8'));
      undo.push(() => line?.stop());
      await wait(() => news.some(m => m.k === 'digits'), 'pairing digits');
      const digits = news.find(m => m.k === 'digits') as { digits: string };
      assert.equal(door.accept(digits.digits, { may: ['see', 'say'], titles: true, answers: true }).ok, true, 'expected pairing accepted; observed rejection');
      await wait(() => news.some(m => m.k === 'welcome'), 'guest welcome');
      assert.deepEqual((news.find(m => m.k === 'welcome') as any).invite, ['짧은 글', '그림', '방명록'], 'expected guest invitation; observed a different invitation');
      assert.equal((news.find(m => m.k === 'welcome') as any).guests, true, 'expected guest welcome flag; observed missing flag');
      assert.equal(w.HOME.guests, true, 'expected page guest mode; observed ordinary mode');
      const press = (code: number) => { const e = new w.KeyboardEvent('keydown', { keyCode: code, bubbles: true, cancelable: true }); w.document.dispatchEvent(e); return e.defaultPrevented; };
      assert.equal(press(461), true, 'expected mixed first back held; observed exit');
      assert.equal(w.HOME.state().at, 'say', 'expected initial view say; observed another view');
      assert.equal(press(10009), true, 'expected mixed Samsung second back held; observed exit');
      assert.equal(press(461), false, 'expected mixed third back exits; observed held');
      assert.equal(w.HOME.state().at, 'say', 'expected page root on exit; observed another view');
      w.document.querySelector('[data-id="t-ask"]').click();
      assert.equal(press(10009), true, 'expected decision view back held; observed exit');
      assert.equal(w.HOME.state().at, 'ask', 'expected decision view unchanged; observed another view');
      now += 4000; expiry?.(); // not-policy: advance past the four-second window
      assert.equal(w.document.body.textContent.includes('끝내려면 뒤로를 세 번'), false, 'expected decision warning expired; observed warning');
      w.document.querySelector('[data-id="t-say"]').click();
      for (const code of [461, 10009]) { // not-policy: LG and Samsung back key numbers
        assert.equal(press(code), true, `expected ${code} first back held; observed exit`);
        assert.ok(w.document.body.textContent.includes('끝내려면 뒤로를 세 번'), `expected ${code} instruction; observed none`);
        assert.equal(press(code), true, `expected ${code} second back held; observed exit`);
        assert.equal(press(code), false, `expected ${code} third back exits; observed held`);
      }
      w.HOME.take({ k: 'work', list: [{ i: 'large', s: 'done', front: true, name: 'result', result: { kind: 'text', text: 'large result' } }] });
      const before = w.document.querySelector('main').textContent;
      assert.ok(before.includes('large result'), `expected large result visible; observed ${before}`);
      assert.equal(press(461), true, 'expected back on large result held; observed exit');
      assert.equal(w.document.querySelector('main').textContent, before, 'expected large result unchanged; observed changed view');
      now += 4000; expiry?.(); // not-policy: four-second boundary
      assert.equal(w.document.body.textContent.includes('끝내려면 뒤로를 세 번'), false, 'expected instruction cleared at four seconds; observed instruction');
      assert.equal(press(461), true, 'expected a fresh first press after expiry held; observed exit');
      guestsOff(root);
      await wait(() => news.filter(m => m.k === 'welcome').length >= 2, 'ordinary welcome');
      assert.equal(w.HOME.guests, false, 'expected ordinary page mode; observed guest mode');
      assert.equal(press(461), false, 'expected ordinary first back exits; observed held');
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error)); }
    finally { for (const f of undo.reverse()) f(); }
  },
}];
