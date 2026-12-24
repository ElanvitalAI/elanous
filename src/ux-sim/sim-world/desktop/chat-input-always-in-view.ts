// CHAT-INPUT-ALWAYS-IN-VIEW — a long conversation never pushes the message box off the screen. Real: the work list, the waiting
// lines, the message box and the page's style rules, laid out by a real Chromium when this computer has one. Fake: the history.
// Done-when: after an ordinary answer (one line of work, nothing waiting) three lines of it show at window height 761 (84 px of text, the line under it and the gaps: 160 px), and something of it at 600.
// Done-when: with 30 finished tools and 5 waiting lines the box is inside the column at window heights 600 and 761, in the chat
//            beside a terminal and in the chat alone, with the list folded and unfolded; the 30 tools can still be read.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { chatColumnCss, renderChatColumn } from '../../../../apps/pwa/src/lib/chat-column-scene';
import { desktopSidesGrid } from '../../../../apps/pwa/src/lib/desktop-sides';
import { desktopSpacePolicy } from '../../../../apps/pwa/src/lib/desktop-space';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

// Column sizes the desktop app gives: the window less its bars (123 px); beside a terminal the page's own row rule, and in it the 81 px conductor bar.
const COLUMNS = [600, 761].flatMap((window) => [
  { name: `chat alone, window ${window}`, width: 1215, height: window - 123, rows: '100% 0%', bar: 0 },
  { name: `beside a terminal, window ${window}`, width: 437, height: window - 123, rows: desktopSidesGrid('terminal', { left: true, right: true }, desktopSpacePolicy).rows, bar: 81 },
]);

function chromium(): string | null {
  const cache = [join(homedir(), 'Library/Caches/ms-playwright'), join(homedir(), '.cache/ms-playwright')].filter(existsSync)
    .flatMap((dir) => readdirSync(dir).filter((name) => name.startsWith('chromium_headless_shell')).flatMap((name) =>
      ['chrome-headless-shell-mac-arm64', 'chrome-headless-shell-linux64', 'chrome-linux'].flatMap((os) =>
        ['chrome-headless-shell', 'headless_shell'].map((bin) => join(dir, name, os, bin)))));
  return [...cache, '/usr/bin/chromium', '/usr/bin/google-chrome', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(existsSync) ?? null;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CHAT-INPUT-ALWAYS-IN-VIEW',
  title: 'The message box stays on the screen however many tools a conversation used',
  async run(ctx) {
    const failures: string[] = [];
    const html = renderChatColumn(30, 5);
    const ordinary = renderChatColumn(1, 0);
    const rows = html.match(/<li>/g)?.length ?? 0;
    if (rows !== 30) failures.push(`the list keeps ${rows} of 30 tools`);
    if (!/<details(?![^>]*\sopen)/.test(html)) failures.push('the work list is not folded');
    const browser = chromium();
    ctx.recorder.event('desktop.check', { name: 'laid out by', browser: browser ?? 'none on this computer — markup only' });
    if (browser) {
      const dir = join(ctx.universeRoot, 'chat-column');
      mkdirSync(dir, { recursive: true });
      const css = await chatColumnCss(html);
      const boxes = COLUMNS.flatMap((column) => [{ open: false }, { open: true }, { open: false, ordinary: true }].map((how) => ({ ...column, ordinary: false, ...how })));
      writeFileSync(join(dir, 'page.html'), `<!doctype html><meta charset="utf-8"><style>${css}</style>${boxes.map((box) =>
        `<div style="display:grid;grid-template-rows:${box.rows};width:${box.width}px;height:${box.height}px"><div style="display:flex;flex-direction:column;min-height:0;overflow:hidden"><div style="flex:none;height:${box.bar}px"></div>
          <div data-box style="position:relative;flex:1;min-height:0">${box.ordinary ? ordinary : box.open ? html.replace('<details', '<details open') : html}</div></div><div></div></div>`).join('')}
        <pre id="out"></pre><script>document.getElementById('out').textContent=JSON.stringify([...document.querySelectorAll('[data-box]')].map(b=>{
          const o=b.getBoundingClientRect(),i=[...b.querySelectorAll('textarea')].at(-1).getBoundingClientRect(),d=b.querySelector('[aria-label="Chat work"]').getBoundingClientRect();
          return {top:Math.round(i.top-o.top),bottom:Math.round(i.bottom-o.top),room:Math.round(o.height),history:Math.round(b.querySelector('[data-history]').getBoundingClientRect().height),list:Math.round(d.height)}}))</script>`);
      const ran = spawnSync(browser, ['--headless', '--no-sandbox', '--disable-gpu', `--user-data-dir=${join(dir, 'profile')}`, '--window-size=1400,900', '--dump-dom', `file://${join(dir, 'page.html')}`],
        { encoding: 'utf8', timeout: 60_000 });
      const found = ran.stdout?.match(/<pre id="out">(.*?)<\/pre>/)?.[1];
      const places = found ? JSON.parse(found) as Array<{ top: number; bottom: number; room: number; history: number; list: number }> : [];
      if (places.length !== boxes.length) failures.push(`the browser measured ${places.length} of ${boxes.length} columns`);
      places.forEach((place, index) => {
        const box = boxes[index]!;
        ctx.recorder.event('desktop.check', { name: box.name, listOpen: box.open, height: box.height, ...place });
        if (place.top < 0 || place.bottom > place.room) failures.push(`${box.name}, list ${box.open ? 'open' : 'folded'}: the box is at ${place.top}–${place.bottom} of ${place.room}`);
        const want = box.name.endsWith('761') ? 160 : 100;
        if (box.ordinary && place.history < want) failures.push(`${box.name}: ${place.history} px of the conversation shows, want ${want}`);
      });
    }
    if (failures.length) return simWorldFailure(failures.join('\n'));
    // Where the box lands is the point of this scene: without a browser nobody looked, so there is no answer (the kernel says «unmeasured»).
    return browser ? { ok: true } : undefined as never;
  },
}];
