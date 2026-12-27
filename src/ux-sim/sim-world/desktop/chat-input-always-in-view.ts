// CHAT-INPUT-ALWAYS-IN-VIEW — a long conversation never pushes the message box off the screen. Real: the work list, the waiting
// lines, the message box and the page's style rules, laid out by a real Chromium when this computer has one. Fake: the history.
// Done-when: after an ordinary answer (one line of work, nothing waiting) three lines of it show at window height 761 (84 px of text, the line under it and the gaps: 160 px), and something of it at 600.
// Done-when: in the narrowest column beside a terminal the message box is still 150 px wide or more.
// Done-when: the strip under that column (the real page of the side panel, Korean words) keeps every word on one line and every shown button inside 240 px.
// Done-when: with the side question open and a long answer in it, the message box and its send button are still inside the column, in the first window's height (510) too, and the side question takes at most a third of the window.
// Done-when: with 30 finished tools and 5 waiting lines the box is inside the column at window heights 600 and 761, in the chat
//            beside a terminal and in the chat alone, with the list folded and unfolded; the 30 tools can still be read.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { chatColumnCss, renderChatColumn } from '../../../../apps/pwa/src/lib/chat-column-scene';
import { desktopSidesGrid } from '../../../../apps/pwa/src/lib/desktop-sides';
import { desktopSpacePolicy } from '../../../../apps/pwa/src/lib/desktop-space';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

// Column sizes the desktop app gives: the window less its bars (123 px); beside a terminal the page's own row rule, and in it the 81 px conductor bar (107 px in the narrowest, where its line field takes a row).
const COLUMNS = [600, 761].flatMap((window) => [
  { name: `chat alone, window ${window}`, width: 1215, height: window - 123, rows: '100% 0%', bar: 0 },
  { name: `beside a terminal, window ${window}`, width: 437, height: window - 123, rows: desktopSidesGrid('terminal', { left: true, right: true }, desktopSpacePolicy).rows, bar: 81 },
  // the narrowest column beside a terminal (right_min_width_px): the box takes its own line, so a sentence can be read in it
  { name: `narrow beside a terminal, window ${window}`, width: desktopSpacePolicy.rightMinWidthPx, height: window - 123, rows: desktopSidesGrid('terminal', { left: true, right: true }, desktopSpacePolicy).rows, bar: 107 },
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
    // renderChatColumn mounts the app's own <ChatInput>, <ChatQueueChips> and <DaemonProvider>; with the ChatInput of before this rule the box is 82 px and the scene is red.
    const html = renderChatColumn(30, 5);
    const ordinary = renderChatColumn(1, 0);
    const side = renderChatColumn(1, 1, true); // and a message waiting behind the running answer
    const longAnswer = side.replace('</section>', '<div style="height:400px"></div></section>');
    const rows = html.match(/<li>/g)?.length ?? 0;
    if (rows !== 30) failures.push(`the list keeps ${rows} of 30 tools`);
    if (!/<details(?![^>]*\sopen)/.test(html)) failures.push('the work list is not folded');
    const browser = chromium();
    ctx.recorder.event('desktop.check', { name: 'laid out by', browser: browser ?? 'none on this computer — markup only' });
    if (browser) {
      const dir = join(ctx.universeRoot, 'chat-column');
      mkdirSync(dir, { recursive: true });
      const css = await chatColumnCss(html + side);
      const boxes = [...COLUMNS.flatMap((column) => [{ open: false }, { open: true }, { open: false, ordinary: true }].map((how) => ({ ...column, ordinary: false, side: false, ...how }))),
        ...[{ name: 'the first window', width: 498, height: 387, rows: '100% 0%', bar: 0 }, ...COLUMNS].map((column) => ({ ...column, name: `${column.name}, side question open`, open: false, ordinary: false, side: true }))];
      // One page for each window height: the side question's height is a share of the real window.
      type Place = { width: number; top: number; bottom: number; room: number; history: number; list: number; side: number; send: number | null; window: number };
      const measure = (shown: typeof boxes, window: number): Place[] => {
      writeFileSync(join(dir, 'page.html'), `<!doctype html><meta charset="utf-8"><style>${css}</style>${shown.map((box) =>
        `<div style="display:grid;grid-template-rows:${box.rows};width:${box.width}px;height:${box.height}px"><div style="display:flex;flex-direction:column;min-height:0;overflow:hidden"><div style="flex:none;height:${box.bar}px"></div>
          <div data-box style="position:relative;flex:1;min-height:0">${box.side ? longAnswer : box.ordinary ? ordinary : box.open ? html.replace('<details', '<details open') : html}</div></div><div></div></div>`).join('')}
        <pre id="out"></pre><script>document.getElementById('out').textContent=JSON.stringify([...document.querySelectorAll('[data-box]')].map(b=>{
          const o=b.getBoundingClientRect(),i=[...b.querySelectorAll('textarea')].at(-1).getBoundingClientRect(),d=b.querySelector('[aria-label="Chat work"]').getBoundingClientRect(),
            q=b.querySelector('section[aria-label="Ask without changing the conversation"]'),s=[...b.querySelectorAll('button[aria-label^="Send"]')].at(-1);
          return {window:innerHeight,side:q?Math.round(q.getBoundingClientRect().height*10)/10:0,send:s?Math.round(s.getBoundingClientRect().bottom-o.top):null,width:Math.round(i.width),top:Math.round(i.top-o.top),bottom:Math.round(i.bottom-o.top),room:Math.round(o.height),history:Math.round(b.querySelector('[data-history]').getBoundingClientRect().height),list:Math.round(d.height)}}))</script>`);
      const ran = spawnSync(browser, ['--headless', '--no-sandbox', '--disable-gpu', `--user-data-dir=${join(dir, 'profile')}`, `--window-size=1400,${window}`, '--dump-dom', `file://${join(dir, 'page.html')}`],
        { encoding: 'utf8', timeout: 60_000 });
      const found = ran.stdout?.match(/<pre id="out">(.*?)<\/pre>/)?.[1];
      return found ? JSON.parse(found) as Place[] : [];
      };
      const heights = [...new Set(boxes.map((box) => box.height + 123))];
      const measured = new Map(heights.map((window) => [window, measure(boxes.filter((box) => box.height + 123 === window), window)]));
      const places = boxes.flatMap((box) => measured.get(box.height + 123)!.splice(0, 1));
      if (places.length !== boxes.length) failures.push(`the browser measured ${places.length} of ${boxes.length} columns`);
      places.forEach((place, index) => {
        const box = boxes[index]!;
        ctx.recorder.event('desktop.check', { name: box.name, listOpen: box.open, height: box.height, ...place });
        if (place.top < 0 || place.bottom > place.room) failures.push(`${box.name}, list ${box.open ? 'open' : 'folded'}: the box is at ${place.top}–${place.bottom} of ${place.room}`);
        if (place.send === null || place.send > place.room) failures.push(`${box.name}: the send button ends at ${place.send} of ${place.room}`);
        if (place.window !== box.height + 123) failures.push(`${box.name}: measured in a window ${place.window} px high, want ${box.height + 123}`);
        if (box.side && (place.side === 0 || place.side > (box.height + 123) / 3)) failures.push(`${box.name}: the side question is ${place.side} px high, want at most a third of ${box.height + 123}`);
        if (place.width < 150) failures.push(`${box.name}: the box is ${place.width} px wide, want 150`);
        const want = box.name.startsWith('narrow') ? 0 : box.name.endsWith('761') ? 160 : 100;
        if (box.ordinary && place.history < want) failures.push(`${box.name}: ${place.history} px of the conversation shows, want ${want}`);
      });
    }
    if (browser) {
      const dir = join(ctx.universeRoot, 'panel-strip');
      mkdirSync(dir, { recursive: true });
      const page = readFileSync(join(import.meta.dir, '../../../../apps/desktop/src/right-panel-strip.html'), 'utf8')
        .replace('<script>', "<script>Object.defineProperty(navigator, 'language', { value: 'ko-KR' });");
      const width = desktopSpacePolicy.rightMinWidthPx;
      const states = [{}, { files: true, mode: 'files' }, { browser: true, files: true, mode: 'tabs', active: 'browser', splitEnabled: true }];
      states.forEach((state, index) => {
        const file = join(dir, `strip-${index}.html`);
        writeFileSync(file, page.replace('</body>', `<pre id="out" hidden></pre><script>__elnPanel.set(${JSON.stringify(state)});
          document.getElementById('out').textContent=JSON.stringify([innerWidth,...[...document.querySelectorAll('.label,.tool')].filter(b=>b.offsetWidth).map(b=>{const r=b.getBoundingClientRect();return [b.textContent,Math.round(r.height),Math.round(r.right)]})])</script></body>`));
        const ran = spawnSync(browser, ['--headless', '--no-sandbox', '--disable-gpu', `--user-data-dir=${join(dir, 'profile')}`, `--window-size=${width},34`, '--dump-dom', `file://${file}`], { encoding: 'utf8', timeout: 60_000 });
        const found = ran.stdout?.match(/<pre id="out"[^>]*>(.*?)<\/pre>/)?.[1];
        const [inner, ...buttons] = found ? JSON.parse(found) as [number, ...Array<[string, number, number]>] : [0];
        ctx.recorder.event('desktop.check', { name: `strip ${index}`, inner, buttons });
        if (inner !== width || buttons.length < 4) failures.push(`strip ${index}: the browser showed ${buttons.length} buttons at ${inner} px, want 4 or more at ${width}`);
        for (const [word, height, right] of buttons) if (height > 24 || right > width) failures.push(`strip ${index}: «${word}» is ${height} px high and ends at ${right} of ${width}`);
      });
    }
    if (failures.length) return simWorldFailure(failures.join('\n'));
    // Where the box lands is the point of this scene: without a browser nobody looked, so there is no answer (the kernel says «unmeasured»).
    return browser ? { ok: true } : undefined as never;
  },
}];
