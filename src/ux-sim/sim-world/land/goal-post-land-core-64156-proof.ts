// GOAL-POST-LAND-CORE-64156-PROOF — real bot detail and chat in a browser.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import serverlessChromium from '@sparticuz/chromium';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const pwa = fileURLToPath(new URL('../../../../apps/pwa', import.meta.url));
const requirePwa = createRequire(join(pwa, 'package.json'));

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-POST-LAND-CORE-64156-PROOF',
  title: 'Ordinary event titles remain readable',
  async run(ctx) {
    await mkdir(ctx.universeRoot, { recursive: true });
    const root = await mkdtemp(join(ctx.universeRoot, 'secretary-browser-'));
    let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
    try {
      const card = {
        botId: 'secretary', today: [
          { id: 'next', title: 'Next meeting', start: '09:00', end: '10:00', day: 'today', joinUrl: 'https://example.org/join' },
          { id: 'ordinary', title: 'A deliberately long ordinary event title that must remain fully readable on a narrow screen', start: '14:00', end: '15:00', day: 'today' },
        ],
        tomorrow: [{ id: 'tomorrow', title: 'Tomorrow planning', start: '11:00', end: '12:00', day: 'tomorrow' }],
        clashes: [{ time: '09:00', titles: ['Next meeting', 'Another meeting'] }],
        free: [{ start: '16:00', end: '17:00' }],
        guessed: { name: 'Secretary', language: 'en', timeZone: 'UTC', workingHours: '09:00-18:00' }, aiOffer: { offered: true },
      };
      const entry = join(root, 'entry.tsx');
      const navigation = join(root, 'navigation.ts');
      const link = join(root, 'link.tsx');
      await writeFile(navigation, 'export function useRouter(){return {push(){}}}; export function useSearchParams(){return new URLSearchParams()}; export function usePathname(){return "/bots/secretary"};');
      await writeFile(link, `import React from ${JSON.stringify(join(pwa, 'node_modules/react/index.js'))}; export default function Link({href,children,...props}){return <a href={href} {...props}>{children}</a>}`);
      await writeFile(entry, `import React from ${JSON.stringify(join(pwa, 'node_modules/react/index.js'))};
import {createRoot} from ${JSON.stringify(join(pwa, 'node_modules/react-dom/client.js'))};
import {BotDetail} from ${JSON.stringify(join(pwa, 'src/app/bots/detail/BotDetail.tsx'))};
import {NexusProvider} from ${JSON.stringify(join(pwa, 'src/nexus/hooks/use-nexus-context.tsx'))};
import {DaemonContext} from ${JSON.stringify(join(pwa, 'src/components/providers/DaemonProvider.tsx'))};
const fixture=${JSON.stringify(card)};
const client={getBotMemory:async()=>({notes:[]}),getPersonas:async()=>({personas:[{personaId:'secretary',displayName:'Secretary',bot:{automations:[]}}]}),getSecretaryCard:async()=>({card:fixture}),fetchJson:async(path)=>path.includes('/card')?{card:fixture}:{sessions:[]}};
createRoot(document.getElementById('root')).render(<NexusProvider client={client}><DaemonContext.Provider value={{client,setSessionId(){},sessionId:'',config:{},setConfig(){}}}><BotDetail id="secretary" /></DaemonContext.Provider></NexusProvider>);`);
      const built = await Bun.build({ entrypoints: [entry], target: 'browser', define: { 'process.env.NODE_ENV': '"production"' }, loader: { '.yaml': 'text' }, throw: false, plugins: [{ name: 'pwa-imports', setup(build) {
        build.onResolve({ filter: /^@\// }, args => { const base = join(pwa, 'src', args.path.slice(2)); const path = [base, `${base}.tsx`, `${base}.ts`, `${base}.js`, join(base, 'index.ts')].find(existsSync); return path ? { path } : undefined; });
        build.onResolve({ filter: /^react(?:\/jsx-runtime)?$/ }, args => ({ path: join(pwa, args.path === 'react' ? 'node_modules/react/index.js' : 'node_modules/react/jsx-runtime.js') }));
        build.onResolve({ filter: /^next\/(navigation|link)$/ }, args => ({ path: args.path.endsWith('navigation') ? navigation : link }));
      } }] });
      assert.ok(built.success, `browser bundle: ${built.logs.map(String).join('; ')}`);
      const cssFile = join(pwa, 'src/app/globals.css');
      const css = (await requirePwa('postcss')([requirePwa('@tailwindcss/postcss')()]).process(await readFile(cssFile, 'utf8'), { from: cssFile })).css;
      const extract = Bun.spawn([process.execPath, '-e', "import c from '@sparticuz/chromium'; console.log(await c.executablePath())"], { env: { ...process.env, TMPDIR: root }, stdout: 'pipe', stderr: 'pipe' });
      const [output, errors, exit] = await Promise.all([new Response(extract.stdout).text(), new Response(extract.stderr).text(), extract.exited]);
      assert.equal(exit, 0, `browser extraction failed: ${errors}`);
      browser = await chromium.launch({ executablePath: output.trim(), args: serverlessChromium.args, env: { ...process.env, LD_LIBRARY_PATH: `${join(root, 'al2023', 'lib')}:${process.env.LD_LIBRARY_PATH ?? ''}` } });
      // source: src/ux-sim/sim-world/nexus/next-meeting-at-one-press-rest-open.ts
      const page = await browser.newPage({ viewport: { width: 402, height: 874 }, locale: 'en-US' });
      await page.setContent(`<style>${css}</style><div id="root"></div>`);
      await page.addScriptTag({ content: await built.outputs[0]!.text() });
      await page.getByRole('navigation', { name: 'Bot tabs' }).getByRole('button', { name: 'Chat' }).click();
      const cardView = page.locator('[data-el="secretary.card"]');
      await cardView.waitFor();
      const ordinary = cardView.locator('[data-el="secretary.eventDetails"]');
      assert.equal(await ordinary.count(), 1, 'C1: ordinary event is openable from bot chat');
      const title = ordinary.locator('summary');
      // Reapply the old truncate utility to the synthetic title in the actual layout,
      // then restore it: textContent alone cannot detect the reported visual clipping.
      const clipped = await title.evaluate(el => { el.classList.add('truncate'); const s = getComputedStyle(el); const result = { clipped: el.scrollWidth > el.clientWidth, overflow: s.overflow, whiteSpace: s.whiteSpace }; el.classList.remove('truncate'); return result; });
      assert.deepEqual(clipped, { clipped: true, overflow: 'hidden', whiteSpace: 'nowrap' }, 'U1: original truncate utility clips the synthetic ordinary title in the browser');
      await title.click();
      const geometry = await title.evaluate(el => { const r = el.getBoundingClientRect(), s = getComputedStyle(el); return { width: r.width, height: r.height, scrollWidth: el.scrollWidth, lineHeight: parseFloat(s.lineHeight), whiteSpace: s.whiteSpace, overflow: s.overflow }; });
      assert.ok(await ordinary.getAttribute('open') === '' && await title.innerText() === 'A deliberately long ordinary event title that must remain fully readable on a narrow screen' && geometry.height > geometry.lineHeight && geometry.scrollWidth <= geometry.width && geometry.whiteSpace !== 'nowrap' && geometry.overflow !== 'hidden', 'C1: bot detail chat opens the ordinary event and displays its complete title without clipping');
      assert.equal(await ordinary.locator('p').innerText(), '14:00 – 15:00', 'C1: opened ordinary event retains its time');
      assert.ok(geometry.height > geometry.lineHeight && geometry.scrollWidth <= geometry.width && geometry.whiteSpace !== 'nowrap' && geometry.overflow !== 'hidden', 'U1: synthetic long title wraps instead of being clipped by the original truncate regression');
      const next = cardView.locator('[data-el="secretary.nextMeeting"]');
      await cardView.locator('[data-el="secretary.toggleTomorrow"]').click();
      assert.deepEqual([await next.locator('.truncate').innerText(), await next.locator('[data-el="secretary.nextMeeting.join"]').getAttribute('href'), (await next.innerText()).includes('09:00'), await cardView.getByText('Tomorrow planning').innerText(), (await cardView.innerText()).includes('Clashes at 09:00'), (await cardView.innerText()).includes('Free 16:00~17:00'), await cardView.locator('[data-el="secretary.aiOffer"]').innerText()], ['Next meeting', 'https://example.org/join', true, 'Tomorrow planning', true, true, 'Connect an AI to talk with your secretary'], 'E1: next meeting title time join, tomorrow, clashes, free and AI offer remain unchanged');
      await cardView.locator('[data-el="secretary.toggleTomorrow"]').click();
      assert.equal(await cardView.getByText('Tomorrow planning').count(), 0, 'E1: tomorrow closes');
      await title.click();
      assert.equal(await ordinary.getAttribute('open'), null, 'E1: ordinary event closes again');
      ctx.recorder.step('ordinary-title-opens');
      return { ok: true };
    } catch (error) {
      return simWorldFailure(String(error), 'ordinary event title check failed');
    } finally {
      await browser?.close();
      await rm(root, { recursive: true, force: true });
    }
  },
}];
