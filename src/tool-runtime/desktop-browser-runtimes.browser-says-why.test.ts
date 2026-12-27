import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { debug } from '../debug/log.js';
import { callDesktopBrowser, setDesktopBrowserDeps } from './desktop-browser-runtimes.js';

test('browser tool refusal logging keeps only hosts and the stable code', async () => {
  const home = mkdtempSync(join(tmpdir(), 'browser-says-why-'));
  const events: Array<{ category?: string; event?: string; data?: unknown }> = [];
  const off = debug.registerSink({ name: 'browser-says-why-test', emit: record => events.push(record) });
  try {
    mkdirSync(join(home, '.elanous', 'desktop'), { recursive: true });
    writeFileSync(join(home, '.elanous', 'desktop', 'browser-bridge.json'), JSON.stringify({ port: 45123, token: 'token' }));
    setDesktopBrowserDeps({
      home: () => home,
      fetchImpl: async () => Response.json({ ok: false, code: 'refused', error: 'private move', url: 'https://example.test/private?query=1', title: 'Private title', blockedSite: 'other.example' }, { status: 403 }),
    });
    await callDesktopBrowser('desktop_browser_open', { url: 'https://example.test/private?typed=secret' });
    const record = events.find(event => event.category === 'browser.tool');
    expect(record).toMatchObject({ category: 'browser.tool', event: 'answer', data: { verb: 'open', code: 'refused', host: 'example.test', blockedSite: 'other.example' } });
    const serialized = JSON.stringify(record?.data);
    expect(serialized).not.toContain('/private');
    expect(serialized).not.toContain('query=1');
    expect(serialized).not.toContain('Private title');
    expect(serialized).not.toContain('typed=secret');
  } finally {
    off();
    setDesktopBrowserDeps(null);
    rmSync(home, { recursive: true, force: true });
  }
});
