// Render the real editor after entering a new graph; only outside services are faked.
import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { act, create, type ReactTestRendererJSON } from 'react-test-renderer';
import { QueryClient } from '@tanstack/react-query';
import { createNexusClient } from '@/nexus/client';
import { NexusProvider } from '@/nexus/hooks/use-nexus-context';
import { GraphEditor } from './GraphEditor';
import { AppShell } from '@/components/shell/AppShell';
import { DaemonContext } from '@/components/providers/DaemonProvider';
import { ThemeProvider } from '@/components/providers/ThemeProvider';
import { TooltipProvider } from '@/components/ui/tooltip';
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime';
import { PathnameContext } from 'next/dist/shared/lib/hooks-client-context.shared-runtime';
import { JSDOM } from 'jsdom';
import postcss from 'postcss';
import tailwind from '@tailwindcss/postcss';
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';

function htmlNode(node: ReactTestRendererJSON | string): ReactNode {
  if (typeof node === 'string') return node;
  const props = { ...node.props };
  for (const key of Object.keys(props)) if (key.startsWith('on') || key === 'ref') delete props[key];
  return createElement(node.type, props, ...(node.children ?? []).map(htmlNode));
}

async function measure(rootDir: string) {
  const width = Number(process.argv[3]);
  const height = Number(process.argv[4]);
  if (!Number.isFinite(width) || width <= 0 || !Number.isFinite(height) || height <= 0) throw new Error('The app panel dimensions are missing or invalid');
  const client = createNexusClient({ baseUrl: 'http://localhost', fetchImpl: (async () => Response.json({ kinds: [], cards: [], graphs: [], workflows: [], packs: [], runs: [], pending: [] })) as unknown as typeof fetch });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const dom = new JSDOM('', { url: 'http://localhost/app/editor/' });
  Object.assign(globalThis, { window: dom.window, document: dom.window.document, localStorage: dom.window.localStorage, sessionStorage: dom.window.sessionStorage, IS_REACT_ACT_ENVIRONMENT: true });
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: dom.window.navigator });
  globalThis.fetch = (async () => Response.json({ cards: [], graphs: [], workflows: [], packs: [], runs: [], pending: [] })) as unknown as typeof fetch;
  dom.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, dispatchEvent() { return false; } } as unknown as MediaQueryList);
  let tree: ReturnType<typeof create> | undefined;
  let html: string;
  try {
    await act(async () => { tree = create(<AppRouterContext.Provider value={{ push() {}, replace() {}, prefetch() {}, back() {}, forward() {}, refresh() {} }}><PathnameContext.Provider value="/editor"><DaemonContext.Provider value={{ client, config: { baseUrl: '', token: '' }, daemonAvailable: false, featureViewer: {}, sessionId: '', setSessionId() {}, setConfig() {} } as never}><NexusProvider client={client} queryClient={queryClient}><ThemeProvider><TooltipProvider><AppShell><GraphEditor /></AppShell></TooltipProvider></ThemeProvider></NexusProvider></DaemonContext.Provider></PathnameContext.Provider></AppRouterContext.Provider>); });
    for (const label of ['Run graphs', '새 그래프']) {
      const button = tree!.root.findAllByType('button').find(item => item.children.includes(label));
      if (!button) throw new Error(`Editor button not found: ${label}`);
      await act(async () => { button.props.onClick(); });
    }
    const json = tree!.toJSON();
    if (!json || Array.isArray(json)) throw new Error('Editor did not render one root');
    html = renderToStaticMarkup(htmlNode(json));
  } finally {
    if (tree) await act(async () => tree!.unmount());
    queryClient.clear();
    dom.window.close();
  }
  const file = new URL('../../app/globals.css', import.meta.url).pathname;
  const css = (await postcss([tailwind()]).process(readFileSync(file, 'utf8'), { from: file })).css;
  const chrome = Bun.which('chromium') ?? Bun.which('chromium-browser') ?? Bun.which('google-chrome');
  if (!chrome && (process.platform !== 'linux' || process.arch !== 'x64')) {
    throw new Error('Chromium is required for a real layout measurement');
  }
  const dir = mkdtempSync(join(rootDir, 'weave-width-'));
  let alias: string | undefined;
  try {
    let chromeTmp = dir;
    if (process.platform !== 'win32') {
      alias = mkdtempSync('/tmp/ew-');
      chromeTmp = join(alias, 't');
      symlinkSync(dir, chromeTmp, 'dir');
    }
    const editor = `<html><head><style>${css}</style><style>html,body{height:100%;margin:0}</style></head><body>${html}</body></html>`;
    const escaped = editor.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
    const page = `<iframe style="width:${width}px;height:${height}px;border:0" srcdoc="${escaped}"></iframe><pre id="result"></pre><script>
      document.querySelector('iframe').onload = e => {
        try {
          const w=e.target.contentWindow,d=w.document,button=d.querySelector('[data-testid="graph-wizard-chat"] button[type="submit"]');
          if (!button) throw Error('Weave create button missing');
          const r=button.getBoundingClientRect();
          let inside=r.width>0 && r.height>0 && r.left>=0 && r.top>=0 && r.right<=w.innerWidth && r.bottom<=w.innerHeight;
          for (let p=button.parentElement;p;p=p.parentElement) {
            const s=w.getComputedStyle(p), b=p.getBoundingClientRect();
            if (/(hidden|clip|scroll|auto)/.test(s.overflowX)) inside &&= r.left>=b.left && r.right<=b.right;
            if (/(hidden|clip|scroll|auto)/.test(s.overflowY)) inside &&= r.top>=b.top && r.bottom<=b.bottom;
          }
          const hit=button.contains(d.elementFromPoint((r.left+r.right)/2,(r.top+r.bottom)/2));
          document.querySelector('#result').textContent=JSON.stringify({inside,hit,top:r.top,bottom:r.bottom,appWidth:w.innerWidth,appHeight:w.innerHeight,disabled:button.disabled});
        } catch (error) { document.querySelector('#result').textContent=JSON.stringify({error:String(error)}); }
      };
    </script>`;
    const pageFile = join(dir, 'measure.html');
    writeFileSync(pageFile, page);
    let rawResult: string;
    if (chrome) {
      const run = spawnSync(chrome, ['--headless', '--no-sandbox', '--disable-gpu', `--user-data-dir=${join(chromeTmp, 'profile')}`, '--dump-dom', pathToFileURL(pageFile).href], { encoding: 'utf8', env: { ...process.env, TMPDIR: chromeTmp, HOME: chromeTmp } });
      if (run.status !== 0) throw new Error(`Chromium failed: ${run.stderr}`);
      const match = /<pre id="result">([^<]+)<\/pre>/.exec(run.stdout);
      if (!match) throw new Error('Chromium did not return a Weave measurement');
      rawResult = match[1]!;
    } else {
      const repoRoot = new URL('../../../../', import.meta.url).pathname;
      const unpack = spawnSync(process.execPath, ['-e', "import c from '@sparticuz/chromium'; console.log(await c.executablePath())"], { cwd: repoRoot, encoding: 'utf8', env: { ...process.env, TMPDIR: chromeTmp, HOME: chromeTmp } });
      if (unpack.status !== 0 || !unpack.stdout.trim()) throw new Error('Chromium is required for a real layout measurement');
      const { chromium } = await import('playwright-core');
      const { default: serverlessChromium } = await import('@sparticuz/chromium');
      const browser = await chromium.launch({
        executablePath: unpack.stdout.trim(),
        args: serverlessChromium.args,
        env: { ...process.env, TMPDIR: chromeTmp, HOME: chromeTmp, LD_LIBRARY_PATH: `${join(chromeTmp, 'al2023', 'lib')}:${process.env.LD_LIBRARY_PATH ?? ''}` },
      });
      try {
        const browserPage = await browser.newPage();
        await browserPage.goto(pathToFileURL(pageFile).href);
        await browserPage.waitForFunction(() => (document.querySelector('#result')?.textContent?.length ?? 0) > 0);
        rawResult = await browserPage.evaluate(() => document.querySelector('#result')?.textContent ?? '');
      } finally {
        await browser.close();
      }
      if (!rawResult) throw new Error('Chromium did not return a Weave measurement');
    }
    const result = JSON.parse(rawResult) as { error?: string; inside: boolean; hit: boolean; disabled: boolean; top: number; bottom: number; appWidth: number; appHeight: number };
    if (result.error) throw new Error(result.error);
    return result;
  } finally {
    if (alias) rmSync(alias, { recursive: true, force: true });
    rmSync(dir, { recursive: true, force: true });
  }
}

measure(process.argv[2]!).then(result => {
  console.log(`WEAVE_MEASUREMENT ${JSON.stringify(result)}`);
  // Isolate React and Next subscription timers in this one-shot fake-device process.
  process.exit(0);
}, error => { console.error(error); process.exit(1); });
