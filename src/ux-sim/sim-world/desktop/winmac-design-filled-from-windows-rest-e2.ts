// React renders the editor; Chromium measures the saved figure's actual layout.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { createDesignBoard } from '../../../design/design-model.js';
import { applyCanvasOps } from '../../../design/canvas-ops.js';
import { frameSvg } from '../../../design/free-canvas.js';
import { WordsInPlace } from '../../../../apps/pwa/src/components/design/WordsInPlace';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WINMAC-DESIGN-FILLED-FROM-WINDOWS-REST-E2',
  title: 'A long figure stays inside its editing space',
  async run(ctx) {
    const require = createRequire(resolve('apps/pwa/package.json'));
    const React = require('react');
    const { renderToStaticMarkup } = require('react-dom/server');
    const figure = '123456789012345678901234567890';
    const board = createDesignBoard({ id: 'sim', projectId: 'sim', title: 'Figures', updatedAt: '2026-12-28T00:00:00.000Z' });
    const layer = { id: 'figure', name: 'Figure', kind: 'text' as const, text: figure, tokenRefs: {} };
    const html: string = renderToStaticMarkup(React.createElement(WordsInPlace, { board, place: { id: 'figure', layer, box: { x: 0, y: 0, w: 50, h: 24 }, inside: [] }, zoom: 1, onDone: () => {} }));
    if (!html.includes('height:24px') || !html.includes('box-sizing:border-box') || !html.includes('max-height:100%') || !html.includes('overflow:auto')) return simWorldFailure(html, 'The editor must fit its 50 by 24 space and allow scrolling');
    if (!html.includes(figure)) return simWorldFailure(html, 'The whole figure must remain in the editor');
    const at = '2026-12-28T00:00:00.000Z';
    const made = applyCanvasOps(board, [{ op: 'add-frame', id: 'f', title: 'F', width: 320, height: 240, layers: [
      { id: 'number', kind: 'text', text: '12', at: { x: 0, y: 0, w: 50, h: 24 } },
      { id: 'next', kind: 'text', text: 'Next', at: { x: 0, y: 30, w: 100, h: 24 } },
    ] }], at).board;
    const saved = applyCanvasOps(made, [{ op: 'set-layer', frame: 'f', layer: 'number', text: figure }], at).board;
    const [number, next] = saved.frames[0]!.layers;
    if (number!.at!.h !== 24 || next!.at!.y !== 30) return simWorldFailure(JSON.stringify(saved.frames[0]!.layers), 'The saved figure must not grow into the next layer');
    const svg = frameSvg(saved, saved.frames[0]!);
    if (!svg.includes('<foreignObject x="0" y="0" width="50" height="24">') || !svg.includes('overflow:auto') || !svg.includes('scrollbar-width:none') || !svg.includes('white-space:nowrap') || !svg.includes(figure)) return simWorldFailure(svg, 'The complete figure must be scrollable within its saved place');
    if (!svg.includes('>Next</text>')) return simWorldFailure(svg, 'The adjacent content must remain present');
    const browser = ['/usr/local/bin/chromium', '/usr/bin/chromium', '/usr/bin/google-chrome', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(existsSync);
    if (!browser) return simWorldFailure('Chromium not found', 'A real layout engine is required to measure the figure');
    // Chromium's Unix singleton socket has a short path limit, including its TMPDIR.
    const scratch = mkdtempSync(join(existsSync('/tmp') ? '/tmp' : tmpdir(), 'fig-'));
    try {
      const page = join(scratch, 'figure.html');
      writeFileSync(page, `<!doctype html><body>${svg}<pre id="measurement"></pre><script>
        const box = document.querySelector('foreignObject');
        const words = box && box.firstElementChild;
        const next = [...document.querySelectorAll('text')].find(x => x.textContent === 'Next');
        if (box && words && next) {
          const rect = box.getBoundingClientRect(), other = next.getBoundingClientRect();
          words.scrollLeft = words.scrollWidth;
          document.querySelector('#measurement').textContent = JSON.stringify({width: rect.width, height: rect.height, gap: other.top - rect.bottom, viewport: words.clientWidth, content: words.scrollWidth, scrolled: words.scrollLeft, value: words.textContent});
        }
      </script></body>`);
      const run = spawnSync(browser, ['--headless', '--no-sandbox', '--disable-gpu', `--user-data-dir=${join(scratch, 'profile')}`, '--dump-dom', `file://${page}`], { encoding: 'utf8', timeout: 30_000, env: { ...process.env, TMPDIR: scratch } });
      if (run.error || run.status !== 0) return simWorldFailure(String(run.error ?? run.stderr), 'Chromium did not measure the saved figure');
      const match = run.stdout.match(/<pre id="measurement">(.*?)<\/pre>/);
      if (!match?.[1]) return simWorldFailure(run.stdout, 'Chromium returned no layout measurement');
      const m = JSON.parse(match[1]) as { width: number; height: number; gap: number; viewport: number; content: number; scrolled: number; value: string };
      if (m.width !== 50 || m.height !== 24 || m.gap < 0 || m.viewport > 50 || m.content <= m.viewport || m.scrolled <= 0 || m.value !== figure) return simWorldFailure(JSON.stringify(m), 'The saved figure must scroll inside 50 by 24 without covering the next content');
      ctx.recorder.event('figure.chromium-layout', m);
    } finally { rmSync(scratch, { recursive: true, force: true }); }
    const entry = spawnSync('bun', ['test', 'apps/pwa/src/components/design/DesignStudio.test.tsx'], { encoding: 'utf8', timeout: 90_000, env: { ...process.env, TMPDIR: ctx.universeRoot } });
    if (entry.error || entry.status !== 0) return simWorldFailure(`${entry.stdout}\n${entry.stderr}\n${entry.error ?? ''}`, 'The studio route and its existing editing behaviors must pass');
    const first = applyCanvasOps(board, [{ op: 'add-frame', id: 'fresh', title: 'Fresh', width: 320, height: 240, layers: [
      { id: 'figure', kind: 'text', text: figure, at: { x: 0, y: 0, w: 50 } },
    ] }], at).board;
    if (first.frames[0]!.layers[0]!.at!.h !== 24) return simWorldFailure(JSON.stringify(first.frames[0]!.layers[0]), 'A new long figure must use one line of height');
    const prose = applyCanvasOps(made, [{ op: 'set-layer', frame: 'f', layer: 'number', text: 'several ordinary words that need more room' }], at).board;
    if (prose.frames[0]!.layers[0]!.at!.h <= 24) return simWorldFailure(JSON.stringify(prose.frames[0]!.layers[0]), 'Ordinary words must still grow when edited');
    ctx.recorder.event('figure.editor', { rendered: true, saved: true });
    return { ok: true };
  },
}];
