import assert from 'node:assert/strict';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { JSDOM, VirtualConsole } from 'jsdom';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import { deviceLine, type KeptKey } from '../../../device-door/device-line.js';
import { createDeviceList, doorKeys } from '../../../device-door/device-list.js';
import { createDeviceDoor } from '../../../device-door/door.js';
import { createElanousSources } from '../../../device-door/elanous-sources.js';
import { installedGraphs } from '../../../exec-requests/planner.js';
import { ExecRequestRunner } from '../../../exec-requests/runner.js';
import { ExecRequestStore } from '../../../exec-requests/store.js';
import { getElanousConfigDir, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { _setPushSubsPathForTest } from '../../../web-push/subscriptions.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const HOME = join(process.cwd(), 'apps/stage-devices/tv/home');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TV-PAGE-HEALS-ITSELF', title: 'The television page recovers after a drawing fault',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'tv-heal'); mkdirSync(root, { recursive: true });
    const oldSource = getElanousConfigDirOverrideSource(), oldConfig = oldSource ? getElanousConfigDir() : undefined;
    setElanousConfigDir(root); _setPushSubsPathForTest(join(root, 'no-subscriptions.json'));
    const undo: (() => void)[] = [];
    try {
      const wait = async <T>(find: () => T | undefined | false, what: string): Promise<T> => { for (let i = 0; i < 1000; i++) { const found = find(); if (found) return found; await Bun.sleep(10); } throw new Error(`Expected ${what}; observed no event within ten seconds`); }; // wait-reason: encrypted local connections and runner finish asynchronously
      const graphs = await installedGraphs();
      const store = new ExecRequestStore(root);
      let release: (() => void) | undefined;
      const runner = new ExecRequestRunner({ root, store, graphs: async () => graphs, callLLM: async () => { await new Promise<void>((resolve) => { release = resolve; }); return ['yes', '푸른 고래', '<svg viewBox="0 0 160 90">', ...Array.from({ length: 12 }, (_, n) => `<circle cx="${10 + n * 11}" cy="45" r="6" fill="#789A83"/>`), '</svg>'].join('\n'); } });
      undo.push(() => release?.());
      const door = createDeviceDoor({ keys: await doorKeys(root), devices: createDeviceList(root), lookMs: 15, sources: createElanousSources({ runner, ledger: new DecisionLedger({ stateDir: root }), root, configDir: root }) }); // not-policy: local simulated observation interval
      undo.push(() => door.close());
      const address = `127.0.0.1:${door.listen('127.0.0.1', 0)}`;
      const events: any[] = [];
      const author = deviceLine({ address, kind: 'ipad', name: 'speaker', news: (m) => events.push(m) }); undo.push(author.stop);
      const digits = await wait(() => events.find((m) => m.k === 'digits'), 'pairing');
      assert.ok(door.accept(digits.digits, { may: ['see', 'say'], titles: true, answers: true }).ok, 'Expected pairing acceptance; observed rejection');
      await wait(() => events.find((m) => m.k === 'welcome'), 'welcome');
      let kept: KeptKey | undefined;
      const viewerEvents: any[] = [];
      const paired = deviceLine({ address, kind: 'lg', name: 'wall', news: (m) => { viewerEvents.push(m); if (m.k === 'keep') kept = m.kept; } }); undo.push(paired.stop);
      const pairing = await wait(() => viewerEvents.find((m) => m.k === 'digits'), 'wall pairing');
      assert.ok(door.accept(pairing.digits, { may: ['see'], titles: true, answers: true }).ok, 'Expected wall acceptance; observed rejection');
      await wait(() => kept, 'stored wall key'); paired.stop();
      let history: string | null = null, now = Date.now(), reloads = 0;
      let timers: { fn: () => void; ms: number; due: number; active: boolean }[] = [];
      const pages: JSDOM[] = [];
      function makePage() {
        const console = new VirtualConsole();
        console.on('jsdomError', (e: Error) => { if (e.message.includes('navigation')) reloads++; });
        const page = new JSDOM('<!doctype html><body><nav></nav><main></main></body>', { url: 'http://tv.local/', runScripts: 'outside-only', virtualConsole: console }); pages.push(page);
        const win = page.window as any; win.Date.now = () => now;
        timers = []; win.setInterval = (fn: () => void, ms: number) => { timers.push({ fn, ms, due: now + ms, active: true }); return timers.length; };
        win.clearInterval = (id: number) => { if (timers[id - 1]) timers[id - 1]!.active = false; };
        win.localStorage.setItem('elanous-home', JSON.stringify(kept)); if (history) win.localStorage.setItem('elanous-home-restarts', history);
        for (const file of ['alive.js', 'gallery.js', 'home.js']) win.eval(readFileSync(join(HOME, file), 'utf8'));
        win.HOME.may = ['see']; win.HOME.draw();
        return page;
      }
      undo.push(() => pages.forEach((p) => p.window.close()));
      let page = makePage();
      for (let i = 0; i < 3600; i++) { now += 1000; for (const t of timers) if (t.active && now >= t.due) { t.due = now + t.ms; t.fn(); } } // not-policy: one quiet hour in simulated seconds
      assert.equal(reloads, 0, `E1 expected no restart in a quiet hour; observed ${reloads}`);
      const wish = author.say('푸른 고래 그려 줘');
      const accepted = await wait(() => events.find((m) => m.k === 'ok' && m.id === wish), 'wish accepted');
      await wait(() => store.list().find((w) => w.id === accepted.i && w.status === 'running'), 'running work persisted');
      await wait(() => release, 'model called');
      let faulty = true, delivered = false; const began = Date.now();
      let line = deviceLine({ address, kind: 'lg', name: 'wall', kept, news: (m) => {
        if (m.k !== 'work' || !m.list.some((w) => w.i === accepted.i && w.s === 'run')) return;
        delivered = true;
        const win = page.window as any;
        if (faulty) {
          faulty = false;
          const original = win.document.createElement.bind(win.document);
          win.document.createElement = () => { throw new Error('drawing failed'); };
          try { win.HOME.take(m); } catch (e) { win.dispatchEvent(new win.ErrorEvent('error', { error: e })); } finally { win.document.createElement = original; }
        } else win.HOME.take(m);
      } }); undo.push(() => line.stop());
      await wait(() => delivered, 'work reaches the page');
      assert.equal(reloads, 1, `C1/U1 expected reload after drawing error; observed ${reloads}`);
      history = page.window.localStorage.getItem('elanous-home-restarts'); line.stop();
      page = makePage(); let after: any[] = [];
      line = deviceLine({ address, kind: 'lg', name: 'wall', kept, news: (m) => { after.push(m); if (m.k === 'work') (page.window as any).HOME.take(m); } });
      await wait(() => after.some((m) => m.k === 'work' && m.list.some((w: any) => w.i === accepted.i && w.s === 'run')), 'present work on fresh page');
      assert.ok(page.window.document.body.textContent?.includes('그림 한 장'), `U1 expected present work; observed ${page.window.document.body.textContent}`);
      assert.ok(Date.now() - began < 15000, `C1 expected recovery within fifteen seconds; observed ${Date.now() - began}ms`);
      assert.equal(after.filter((m) => m.k === 'digits').length, 0, 'C1 expected no pairing digits after restart');
      assert.doesNotMatch(page.window.document.body.textContent ?? '', /[0-9]/u, 'C1 expected no digits displayed');
      assert.equal(page.window.document.body.textContent?.match(/그림 한 장/g)?.length, 1, 'E2 expected the present wish once');
      release!();
      await wait(() => after.some((m) => m.k === 'work' && m.list.some((w: any) => w.i === accepted.i && w.s === 'done')), 'wish to finish after the restart');
      assert.equal(page.window.document.body.textContent?.match(/푸른 고래/g)?.length, 1, `E2 expected completed wish once; observed ${page.window.document.body.textContent}`);
      for (let i = 0; i < 2; i++) { page.window.dispatchEvent(new page.window.Event('error')); history = page.window.localStorage.getItem('elanous-home-restarts'); page = makePage(); }
      page.window.dispatchEvent(new page.window.Event('error'));
      assert.equal(reloads, 3, `C2 expected three reloads; observed ${reloads}`);
      assert.equal(page.window.document.body.textContent, '화면을 다시 켜 주세요', `C2 expected restart instruction; observed ${page.window.document.body.textContent}`);
      return { ok: true };
    } catch (e) { return simWorldFailure(e instanceof Error ? e.stack ?? e.message : String(e)); }
    finally { for (const f of undo.reverse()) f(); if (oldConfig && oldSource) setElanousConfigDir(oldConfig, oldSource); else resetElanousConfigDir(); _setPushSubsPathForTest(null); }
  },
}];
