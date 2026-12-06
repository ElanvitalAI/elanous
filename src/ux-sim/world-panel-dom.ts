// Shared sim device — the world panel as a person sees it, in a DOM (JSDOM). It loads the real drawer page
// (apps/desktop/src/world-drawer.html) and the real shared panel component (world-panel.js), runs the page's own script, and
// fakes only the navigation boundary: the page's `location.href = 'elanous-world://call?q=…'` goes to `handle` (the desktop
// WorldDrawer.handle in Electron's will-navigate) and the reply script it returns runs in the page. Replies can be held per op,
// so a scene can make a reply arrive late (out of order with a newer call). Reusable by any browser-world scene.
//
// Reads back «Steps so far» as rows: receipt id · line · chips · thumbnail · whether it sits under «Older steps».

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { JSDOM } from 'jsdom';

const DESKTOP_SRC = join(import.meta.dir, '../../apps/desktop/src');

export interface WorldPanelRow {
  id: string;
  line: string;
  chips: string[];
  thumbnail: string | null;
  older: boolean;
}

export interface WorldPanelDom {
  readonly window: Window & typeof globalThis;
  readonly root: ShadowRoot;
  /** Open «Steps so far» (as the person clicking it) and wait for the list. */
  openTimeline(): Promise<void>;
  /** The panel's own refreshSteps(), awaited. */
  refreshSteps(): Promise<void>;
  /** What the desktop calls after every agent action (window.__worldRefresh), then waits for every released reply. */
  worldRefresh(): Promise<void>;
  /** Hold the next reply of one op (computed at call time) until released — later calls of that op answer normally, so the
   *  held reply arrives after newer ones (a late, stale reply). The release function delivers it. */
  hold(op: string): () => Promise<void>;
  /** Wait until no reply is in flight (held replies do not count). */
  settle(): Promise<void>;
  rows(): WorldPanelRow[];
  close(): void;
}

export function mountWorldPanel(opts: {
  /** One drawer call (an elanous-world://call?q=… url) → the reply script (WorldDrawer.handle). */
  handle: (target: string) => Promise<string | null>;
  htmlPath?: string;
  panelJsPath?: string;
}): WorldPanelDom {
  const html = readFileSync(opts.htmlPath ?? join(DESKTOP_SRC, 'world-drawer.html'), 'utf8');
  const panelJs = readFileSync(opts.panelJsPath ?? join(DESKTOP_SRC, 'world-panel.js'), 'utf8');
  const pageScript = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]).join('\n');
  const dom = new JSDOM(html, { runScripts: 'outside-only' });
  const win = dom.window as unknown as Window & typeof globalThis & { eval(code: string): unknown };
  const inFlight = new Set<Promise<void>>();
  const held = new Map<string, Array<() => Promise<void>>>();
  const holding = new Set<string>();

  const navigate = (target: string) => {
    const op = (() => { try { return String(JSON.parse(new URL(target).searchParams.get('q') ?? '{}').op); } catch { return ''; } })();
    // The answer is computed now (what the drawer saw at call time); only its delivery to the page may be held.
    const answer = opts.handle(target);
    const send = async () => { const script = await answer; if (script) win.eval(script); };
    if (holding.has(op)) { holding.delete(op); held.set(op, [...(held.get(op) ?? []), send]); return; }
    const p = send().finally(() => inFlight.delete(p));
    inFlight.add(p);
  };
  (win as unknown as Record<string, unknown>).__simWorldNavigate = navigate;
  win.eval(panelJs);
  // The page's own script, with `location` bound to the navigation boundary (Electron intercepts the same navigation).
  win.eval(`(function (location) {\n${pageScript}\n})({ set href(v) { window.__simWorldNavigate(v); } });`);

  const panel = win.document.querySelector('#panel') as HTMLElement & { refreshSteps(): Promise<void> };
  const root = panel.shadowRoot!;
  const settle = async () => {
    for (let i = 0; i < 50; i += 1) {
      await new Promise((r) => setTimeout(r, 0));
      if (!inFlight.size) { await new Promise((r) => setTimeout(r, 0)); if (!inFlight.size) return; }
      await Promise.all([...inFlight]);
    }
  };
  const timeline = () => root.querySelector('details') as HTMLDetailsElement;

  return {
    window: win,
    root,
    async openTimeline() { timeline().open = true; timeline().dispatchEvent(new win.Event('toggle')); await settle(); },
    async refreshSteps() { const p = panel.refreshSteps(); await settle(); await p; },
    async worldRefresh() { win.eval('window.__worldRefresh && window.__worldRefresh()'); await settle(); },
    hold(op) {
      holding.add(op);
      return async () => {
        holding.delete(op);
        const sends = held.get(op) ?? [];
        held.delete(op);
        for (const send of sends) await send();
        await settle();
      };
    },
    settle,
    rows() {
      const out: WorldPanelRow[] = [];
      for (const li of timeline().querySelectorAll('li[title]')) {
        const textNode = [...li.childNodes].find((n) => n.nodeType === 3);
        out.push({
          id: li.getAttribute('title') ?? '',
          line: textNode?.textContent ?? '',
          chips: [...li.querySelectorAll(':scope > .step-chips > .step-chip')].map((c) => c.textContent ?? ''),
          thumbnail: li.querySelector(':scope > img')?.getAttribute('src') ?? null,
          older: Boolean(li.parentElement?.closest('details') && li.parentElement.closest('details') !== timeline()),
        });
      }
      return out;
    },
    close() { dom.window.close(); },
  };
}
