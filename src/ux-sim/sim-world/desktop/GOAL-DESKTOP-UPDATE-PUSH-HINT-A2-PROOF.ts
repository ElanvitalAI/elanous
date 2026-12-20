import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { JSDOM } from 'jsdom';
import { AUTO_UPDATE_STATE_FILE, startDesktopAutoUpdater } from '../../../../apps/desktop/src/auto-update.js';
import { createUpdatesFeature } from '../../../../apps/desktop/src/features/updates/index.js';
import type { FeedDeps } from '../../../../apps/desktop/src/features/whats-new/feed.js';
import { createWhatsNewFeature } from '../../../../apps/desktop/src/features/whats-new/index.js';
import { createShellContext } from '../../../../apps/desktop/src/shell/shell-context.js';
import type { ElectronMainRuntime } from '../../../../apps/desktop/src/shell/shell.contract.js';
import type { SimWorldScenario } from '../types.js';

const to = '0.4.21';
const date = '2026-12-20';
const literal = '<img onerror>';
type Mode = 'online' | '404' | 'offline' | 'partial' | 'hung';

async function launch(dir: string, mode: Mode, locale = 'ko-KR', clock?: FeedDeps['clock']) {
  const windows: Document[] = [];
  const requests: string[] = [];
  class BrowserWindow {
    dom!: JSDOM;
    async loadURL(url: string) {
      this.dom = new JSDOM(decodeURIComponent(url.slice(url.indexOf(',') + 1)), { runScripts: 'outside-only' });
    }
    webContents = { executeJavaScript: async (code: string) => this.dom.window.eval(code) };
    show() { windows.push(this.dom.window.document); }
    isDestroyed() { return false; }
    destroy() { this.dom.window.close(); }
  }
  const app = { getPath: () => dir, getVersion: () => to, isPackaged: true, getLocale: () => locale };
  const { ctx, registry } = createShellContext({
    platform: 'win32', paths: { distDir: dir, appIconPath: '' },
    electron: { app, BrowserWindow } as unknown as ElectronMainRuntime,
  });
  ctx.services.rebuildMenu = () => {};
  createUpdatesFeature({
    configure: (() => ({ check: Promise.resolve() })) as never,
    start: options => startDesktopAutoUpdater({ ...options, env: {}, loadUpdater: () => null, log() {}, warn() {} }),
  }).register(ctx);
  createWhatsNewFeature({
    clock,
    async fetch(url) {
      const file = new URL(url).pathname.split('/notes/')[1];
      requests.push(file);
      if (mode === 'offline' || (mode === 'partial' && file === '0.4.20.json')) throw new Error('offline');
      if (mode === 'hung') return new Promise<Response>(() => {});
      if (mode === '404') return new Response(null, { status: 404 });
      if (file === 'index.json') {
        const versions = ['0.4.20', '0.4.22', '0.4.19', to, to].map(version => ({ version, date }));
        return Response.json({ v: 1, versions });
      }
      const version = file.replace(/\.json$/, '');
      const lines = ['Shared', version, version + ' b', version + ' c'];
      return Response.json({ v: 1, version, date, critical: version === to,
        summary: { en: 'English', ko: '한국어' }, highlights: lines.map(en => ({ en })), items: [{ en: literal }] });
    },
  }).register(ctx);
  for (const ready of registry.ready) ready();
  const navigate = () => Promise.all(registry.fullPageLoad.map(run => run()));
  await navigate();
  assert.equal(requests.length, 0);
  ctx.state.activeBaseUrl = 'app';
  await Promise.all([navigate(), navigate()]);
  const side = join(dir, 'whats-new-state.json');
  const marked = existsSync(side) && JSON.parse(readFileSync(side, 'utf8')).whatsNewShown === to;
  const menu = registry.menuSlots.get('whats-new')!([])[0];
  return { windows, marked, requests, menu, summaryForVersion: ctx.capabilities.updateSummary };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-DESKTOP-UPDATE-PUSH-HINT-A2-PROOF',
  title: 'Show every skipped release once after restart and reopen the cached notes offline',
  async run(ctx) {
    const root = mkdtempSync(join(tmpdir(), 'notes-'));
    function update(fromVersion: string) {
      const dir = mkdtempSync(join(root, 'client-'));
      writeFileSync(join(dir, AUTO_UPDATE_STATE_FILE), JSON.stringify({ fromVersion, pendingVersion: to, platform: 'win32' }));
      return dir;
    }
    try {
      for (const [mode, locale, expected] of [
        ['online', 'ko-KR', '한국어'], ['online', 'en-US', 'English'],
        ['404', 'ko-KR', null], ['offline', 'ko-KR', null], ['hung', 'ko-KR', null],
      ] as const) {
        let expire: (() => void) | undefined;
        let timeout: number | undefined;
        const clock = {
          setTimeout(callback: () => void, ms: number) { expire = callback; timeout = ms; },
          clearTimeout() {},
        } as unknown as FeedDeps['clock'];
        const { summaryForVersion, requests } = await launch(root, mode, locale, clock);
        assert.ok(summaryForVersion);
        const pending = summaryForVersion(to);
        assert.deepEqual(requests, ['0.4.21.json']);
        if (mode === 'hung') {
          assert.equal(timeout, 8000);
          assert.ok(expire);
          expire();
        }
        assert.equal(await pending, expected);
      }
      ctx.recorder.event('notes.summary', { version: to });

      const single = await launch(update('0.4.20'), 'online');
      assert.equal(single.windows.length, 1);
      assert.equal(single.windows[0].querySelectorAll('details').length, 1);
      ctx.recorder.event('notes.single', { sections: 1 });

      const dir = update('0.4.19');
      const skipped = await launch(dir, 'online');
      assert.equal(skipped.windows.length, 1);
      const doc = skipped.windows[0];
      const details = [...doc.querySelectorAll('details')];
      assert.deepEqual(details.map(d => d.querySelector('summary')?.textContent?.split(' ')[0]), [to, '0.4.20']);
      assert.deepEqual(details.map(d => d.open), [true, false]);
      assert.deepEqual([...doc.querySelectorAll('body > ul > li')].map(li => li.textContent),
        ['Shared', to, to + ' b', to + ' c', '0.4.20']);
      assert.equal(doc.querySelector('p')?.textContent, '한국어');
      assert.equal(doc.querySelector('details li')?.textContent, literal);
      assert.equal(doc.querySelector('img'), null);
      assert.ok(skipped.marked);
      ctx.recorder.event('notes.skipped', { sections: details.length });

      const restart = await launch(dir, 'offline');
      assert.equal(restart.windows.length, 0);
      assert.equal(restart.menu.label, "What's New…");
      await restart.menu.click!({ checked: false });
      assert.equal(restart.windows[0].body.textContent, doc.body.textContent);
      assert.equal(restart.requests.length, 0);
      ctx.recorder.event('notes.cache', { requests: restart.requests.length });

      const missing = await launch(update('0.4.19'), '404');
      assert.ok(missing.marked && missing.windows.length === 0);
      ctx.recorder.event('notes.missing', { marked: missing.marked });
      for (const mode of ['offline', 'partial'] as const) {
        const retryDir = update('0.4.19');
        const failed = await launch(retryDir, mode);
        assert.ok(!failed.marked && failed.windows.length === 0);
        const retry = await launch(retryDir, 'online');
        assert.ok(retry.marked && retry.windows.length === 1);
        ctx.recorder.event('notes.retry', { mode });
      }
      return { ok: true };
    } catch (error) {
      return { ok: false, diff: String(error) };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
