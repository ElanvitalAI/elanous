import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { mkdirSync, readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import { deviceLine, type LineNews } from '../../../device-door/device-line.js';
import { createDeviceList, doorKeys } from '../../../device-door/device-list.js';
import { createDeviceDoor } from '../../../device-door/door.js';
import { createElanousSources } from '../../../device-door/elanous-sources.js';
import { installedGraphs } from '../../../exec-requests/planner.js';
import { ExecRequestRunner } from '../../../exec-requests/runner.js';
import { ExecRequestStore } from '../../../exec-requests/store.js';
import { getElanousConfigDir, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { _setPushSubsPathForTest } from '../../../web-push/subscriptions.js';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerDeviceCommands } from '../../../cli/device-cli.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ANY-COMPUTER-IS-A-SPARE-SCREEN',
  title: 'A browser opens a spare shared screen',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'spare-world'); mkdirSync(root, { recursive: true });
    const oldSource = getElanousConfigDirOverrideSource(), oldConfig = oldSource ? getElanousConfigDir() : undefined;
    setElanousConfigDir(root); _setPushSubsPathForTest(join(root, 'no-subscriptions.json'));
    const undo: (() => void)[] = [];
    try {
      const wait = async <T>(get: () => T | undefined | false, expected: string): Promise<T> => { for (let n = 0; n < 1500; n++) { const value = get(); if (value) return value; await Bun.sleep(10); } throw new Error(`Expected ${expected}; observed no matching event within fifteen seconds`); }; // wait-reason: the local runner and encrypted door are asynchronous
      const graphs = await installedGraphs();
      const runner = new ExecRequestRunner({ root, store: new ExecRequestStore(root), graphs: async () => graphs, callLLM: async () => `yes\n푸른 고래\n<svg viewBox="0 0 160 90">\n${Array.from({ length: 8 }, (_, n) => `<circle cx="${10 + n * 15}" cy="40" r="6" fill="#789A83"/>`).join('\n')}\n</svg>` });
      const door = createDeviceDoor({ keys: await doorKeys(root), devices: createDeviceList(root), lookMs: 15, sources: createElanousSources({ runner, ledger: new DecisionLedger({ stateDir: root }), root, configDir: root }) }); // not-policy: quick observations in the simulated world
      undo.push(() => door.close());
      const port = door.listen('127.0.0.1', 0);
      const file = join(ctx.universeRoot, 'spare.html'), output: string[] = [];
      const program = new Command().exitOverride();
      registerDeviceCommands(program, {
        call: async () => ({ status: 200, body: { state: 'on', address: '127.0.0.1', port, owner: 'OWNER_SENTINEL', key: 'SECRET_SENTINEL', digits: '739152' } }),
        out: (line) => output.push(line), fail: (line) => { throw new Error(line); },
      });
      await program.parseAsync(['device', 'page', file], { from: 'user' });
      const html = await readFile(file, 'utf8');
      assert.ok(html.startsWith('<!doctype html>'), `expected standalone HTML, observed ${html.slice(0, 40)}`);
      for (const secret of ['OWNER_SENTINEL', 'SECRET_SENTINEL', '739152']) assert.ok(!html.includes(secret), `expected no ${secret}, observed it in exported file`);
      assert.ok(html.includes('예비 화면'), 'expected spare screen name, observed none');
      assert.ok(output.some((line) => line.includes('Wrote spare screen')), `expected export confirmation, observed ${output.join(', ')}`);
      // Execute the actual written HTML in a made-up browser. Only the browser APIs are supplied; the bundled line and the real door do the pairing.
      const page = new JSDOM(html, { url: 'file:///spare.html', runScripts: 'outside-only' }); undo.push(() => page.window.close());
      const win = page.window as any;
      Object.defineProperty(win, 'crypto', { value: globalThis.crypto });
      win.WebSocket = globalThis.WebSocket; win.TextEncoder = TextEncoder; win.TextDecoder = TextDecoder;
      for (const script of Array.from(page.window.document.querySelectorAll('script'))) win.eval(script.textContent ?? '');
      const doc = page.window.document;
      const shown = await wait(() => doc.querySelector('.code')?.textContent, 'six pairing digits in the exported browser');
      const digits = shown.replace(/\s/gu, '');
      assert.match(digits, /^[0-9]{6}$/u, `C1 expected six pairing digits; observed ${JSON.stringify(shown)}`);
      const pending = door.waiting();
      assert.ok(pending.some((w) => w.name === '예비 화면' && w.kind === 'lg'), `C1 expected shared spare screen waiting; observed ${JSON.stringify(pending)}`);
      const accepted = door.accept(digits, { may: ['see'], titles: true, answers: true });
      assert.ok(accepted.ok, `C1 expected displayed digits to join the real door; observed ${JSON.stringify(accepted)}`);
      await wait(() => !doc.querySelector('.code') && !win.HOME.cover, 'spare screen welcome');
      const television = new JSDOM('<!doctype html><body><nav></nav><main></main></body>', { url: 'http://tv.local/', runScripts: 'outside-only' }); undo.push(() => television.window.close());
      const tv = television.window as any;
      for (const name of ['gallery.js', 'home.js']) tv.eval(readFileSync(join(process.cwd(), 'apps/stage-devices/tv/home', name), 'utf8'));
      const tvNews: LineNews[] = [], speakerNews: LineNews[] = [];
      const address = `127.0.0.1:${port}`;
      const tvLine = deviceLine({ address, kind: 'lg', name: 'television', news: (m) => { tvNews.push(m); if (m.k === 'welcome') { tv.HOME.may = m.may; tv.HOME.invite = m.invite; tv.HOME.draw(); } else if (m.k === 'work' || m.k === 'house') tv.HOME.take(m); } }); undo.push(tvLine.stop);
      const speaker = deviceLine({ address, kind: 'ipad', name: 'guest', news: (m) => speakerNews.push(m) }); undo.push(speaker.stop);
      for (const events of [tvNews, speakerNews]) {
        const code = await wait(() => events.find((m) => m.k === 'digits'), 'comparison device pairing digits');
        const result = door.accept(code.digits, { may: events === tvNews ? ['see'] : ['see', 'say'], titles: true, answers: true });
        assert.ok(result.ok, `expected comparison device accepted; observed ${JSON.stringify(result)}`);
        await wait(() => events.some((m) => m.k === 'welcome'), 'comparison device welcome');
      }
      const request = speaker.say('푸른 고래 그려 줘');
      const reply = await wait(() => speakerNews.find((m) => (m.k === 'ok' || m.k === 'no') && m.id === request), 'drawing request accepted');
      assert.equal(reply.k, 'ok', `expected drawing request accepted; observed ${JSON.stringify(reply)}`);
      await wait(() => tvNews.some((m) => m.k === 'work' && m.list.some((w) => w.s === 'done' && w.result?.svg)), 'drawing completed in television work');
      await wait(() => doc.querySelector('main svg') && doc.body.textContent?.includes('푸른 고래'), 'drawing displayed on spare screen');
      await wait(() => television.window.document.querySelector('main svg') && television.window.document.body.textContent?.includes('푸른 고래'), 'drawing displayed on television screen');
      const spareSvg = doc.querySelector('main svg')?.outerHTML, tvSvg = television.window.document.querySelector('main svg')?.outerHTML;
      assert.equal(spareSvg, tvSvg, `C1 expected same drawing as television; observed spare=${spareSvg} television=${tvSvg}`);
      ctx.recorder.event('spare-page-written', { standalone: true });
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error)); }
    finally { for (const stop of undo.reverse()) stop(); if (oldConfig && oldSource) setElanousConfigDir(oldConfig, oldSource); else resetElanousConfigDir(); _setPushSubsPathForTest(null); }
  },
}];
