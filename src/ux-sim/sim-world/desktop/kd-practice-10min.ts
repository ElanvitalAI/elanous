// KD-PRACTICE-10MIN — the Copilot «Practice» preset (KD-PRACTICE-SIMPLE-TRACKS) on the desktop page.
// Done when: the goal box shows the Practice goals grouped by track — MICE (RFP → scored outline) · Design (booth photo → 3
//            variants) · Management & site support (three choices: move-in notice from the guideline with «확인 필요» for what it
//            lacks · quote/order sheet with XLOOKUP and SUMIFS checked on sample values · F&B menu and quantities from headcount
//            and budget) — 10 minutes each, read from the REAL daemon door (GET /v1/copilot/practice).
// Done when: every practice check is `file` or `judge` — no shell, python or grep — so a plain folder on Windows can run it.
// Done when: a Practice button with no folder says to choose one and starts nothing.
// Done when: each track, started from its button into an EMPTY plain folder, gets its seed files from the door, runs through the
//            REAL conductor with the track's OWN done-when (the `clarified` event is the preset — the brain's decoy is ignored),
//            and the page ends with every check passing and the done line; the quote sheet's first try is flawed and retried.
// Done when: starting a track again in the same folder keeps the person's edited seed file (never overwritten).
// Requires the PWA's dependencies: cd apps/pwa && bun install --frozen-lockfile.
import { createRequire } from 'node:module';
import { mkdtempSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { JSDOM } from 'jsdom';
import { loadCopilotPolicy } from '../../../copilot/goal.js';
import { runCopilotGoal } from '../../../copilot/graph.js';
import { loadCopilotPractice } from '../../../copilot/practice.js';
import { __resetCopilotRunsForTest, handleCopilot, type CopilotRouteDeps } from '../../../nexus/api/copilot-route.js';
import { createSimWorld, type SimWorld } from '../copilot/copilot-world.js';
import { practiceSimGoal } from '../copilot/practice-world.js';
import type { SimWorldScenario } from '../types.js';

const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
type ReactLike = { createElement: (type: unknown, props?: Record<string, unknown> | null, ...children: unknown[]) => unknown; act: (fn: () => Promise<void>) => Promise<void> };
type ReactDomClientLike = { createRoot: (el: Element) => { render: (node: unknown) => void; unmount: () => void } };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'KD-PRACTICE-10MIN',
  title: 'Copilot Practice: three 10-minute tracks seeded into a plain folder, run with their own checks to done',
  async run(ctx) {
    __resetCopilotRunsForTest();
    const policy = loadCopilotPolicy();
    const tracks = loadCopilotPractice();
    const root = mkdtempSync(join(ctx.universeRoot, 'kd-practice-'));
    const stateRoot = join(root, 'state');
    const worlds = new Map<string, SimWorld>();
    for (const t of tracks) {
      const w = createSimWorld(root, practiceSimGoal(t), policy, { flaws: { 'P-mgmt-quote:p1:elanous': [1] } });
      worlds.set(realpathSync(w.dir), w);
    }
    let n = 0;
    const deps: CopilotRouteDeps = {
      authorize: () => true,
      stateRoot,
      modes: () => Object.keys(policy.modes),
      newRunId: () => `copilot-practice-${++n}`,
      start: (input, signal) => {
        const world = worlds.get(input.workdir);
        if (!world) return Promise.reject(new Error(`no sim world for ${input.workdir}`));
        return runCopilotGoal({ goal: input.goal, workdir: input.workdir, mode: 'elanous', ...(input.preset ? { preset: input.preset } : {}) }, world.ports, { stateRoot, runId: input.runId, signal });
      },
    };
    const respond = async (path: string, init?: RequestInit): Promise<Response> => {
      const req = new Request(`http://daemon${path}`, { method: init?.method ?? 'GET', ...(init?.body ? { body: init.body as string, headers: { 'content-type': 'application/json' } } : {}) });
      return path.startsWith('/v1/copilot/') ? handleCopilot(req, deps) : new Response('Not Found', { status: 404 });
    };
    const client = {
      fetchResponse: respond,
      fetchJson: async (path: string, init?: RequestInit) => {
        const res = await respond(path, init);
        const body = await res.json() as Record<string, unknown>;
        if (!res.ok) throw new Error(String(body.message ?? body.error ?? res.status));
        return body;
      },
    };

    const viewModule = '../../../../apps/pwa/src/components/copilot/CopilotView.tsx';
    const providerModule = '../../../../apps/pwa/src/components/providers/DaemonProvider.tsx';
    const { CopilotView } = await import(viewModule);
    const { DaemonContext } = await import(providerModule);
    const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://device/app/copilot/' });
    dom.window.localStorage.setItem('elanous.pwa.debug.forward', 'off');
    const oldWindow = globalThis.window;
    const oldDocument = globalThis.document;
    Object.assign(globalThis, { window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true });
    const { createElement, act } = requirePwa('react') as ReactLike;
    const { createRoot } = requirePwa('react-dom/client') as ReactDomClientLike;
    const doc = dom.window.document;
    const text = (selector: string) => doc.querySelector(selector)?.textContent?.replace(/\s+/g, ' ').trim() ?? '';
    const tick = (ms: number) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
    const until = async (what: string, ok: () => boolean) => {
      for (let i = 0; i < 300; i += 1) { if (ok()) return; await tick(50); }
      throw new Error(`timed out waiting for ${what}: ${text('main').slice(0, 600)}`);
    };
    const typeFolder = async (value: string) => {
      const el = doc.querySelector('input[aria-label="Folder"]')!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!.call(el, value);
        el.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
      });
    };
    const press = async (id: string) => {
      const b = doc.querySelector(`[data-elanous-copilot-practice-track="${id}"]`) as HTMLButtonElement | null;
      if (!b) throw new Error(`no practice button ${id}`);
      await act(async () => { b.click(); });
    };
    const events = async (run: string) => (await client.fetchJson(`/v1/copilot/runs/${run}/events?after=0`) as { events: Array<Record<string, unknown>> }).events;
    const checks: Array<{ name: string; ok: boolean; observed: unknown }> = [];
    const page = createRoot(doc.getElementById('root')!);
    try {
      await act(async () => { page.render(createElement(DaemonContext.Provider, { value: { client, config: { baseUrl: '', token: '', provider: '' }, setConfig: () => {}, sessionId: '', setSessionId: () => {} } as never }, createElement(CopilotView, {}))); });
      await until('the practice tracks', () => doc.querySelectorAll('[data-elanous-copilot-practice-track]').length > 0);
      const groups = [...doc.querySelectorAll('[data-elanous-copilot-practice-group]')].map((g) => [g.getAttribute('data-elanous-copilot-practice-group'),
        [...g.querySelectorAll('[data-elanous-copilot-practice-track]')].map((b) => b.textContent?.replace(/\s+/g, ' ').trim())]);
      checks.push({ name: 'Practice goals grouped by track: MICE, Design, and three Management & site support choices, 10 minutes each', ok: JSON.stringify(groups) === JSON.stringify([
        ['MICE', ['RFP → scored outline10 min · 3 checks']],
        ['Design', ['Booth photo → 3 variants10 min · 5 checks']],
        ['Management & site support', ['Move-in notice from the operating guideline10 min · 3 checks', 'Quote and order sheet with SUMIFS and XLOOKUP10 min · 3 checks', 'F&B menu and quantity sheet10 min · 3 checks']],
      ]), observed: groups });
      const kinds = tracks.flatMap((t) => t.doneWhen.map((c) => c.kind));
      checks.push({ name: 'every practice check is file or judge (no shell · Windows)', ok: kinds.length === 17 && kinds.every((k) => k === 'file' || k === 'judge'), observed: kinds });

      await press('mice-rfp');
      await tick(20);
      checks.push({ name: 'no folder: it says so and starts nothing', ok: text('main').includes('Choose a folder for the practice files first') && n === 0, observed: { n } });

      const ran: Array<{ id: string; run: string }> = [];
      for (const t of tracks) {
        const world = [...worlds.entries()].find(([, w]) => w.dir.endsWith(`P-${t.id}`))!;
        const empty = readdirSync(world[0]).length === 0;
        await typeFolder(world[1].dir);
        await press(t.id);
        const run = `copilot-practice-${n}`;
        await until(`${t.id} to end`, () => text('[data-elanous-copilot-head]').includes(t.goal.slice(0, 40)) && doc.querySelector('[data-elanous-copilot-done]') !== null);
        ran.push({ id: t.id, run });
        const ev = await events(run);
        const clarified = ev.find((e) => e.type === 'clarified') as { doneWhen?: unknown } | undefined;
        const seeded = Object.keys(t.seed).every((p) => readdirSync(world[0]).includes(p));
        const states = [...doc.querySelectorAll('[data-elanous-copilot-check]')].map((el) => el.getAttribute('data-elanous-copilot-check'));
        const parts = [...doc.querySelectorAll('[data-elanous-copilot-part]')].map((el) => `${el.getAttribute('data-elanous-copilot-part')}:${el.textContent?.includes('try 2') ? 'try2' : 'try1'}`);
        const wantParts = t.id === 'mgmt-quote' ? ['done:try2'] : ['done:try1'];
        checks.push({ name: `${t.track}: seeded into an empty plain folder, run with its own checks, every check passes, done`,
          ok: empty && seeded && JSON.stringify(clarified?.doneWhen) === JSON.stringify(t.doneWhen)
            && states.length === t.doneWhen.length && states.every((s) => s === 'pass')
            && JSON.stringify(parts) === JSON.stringify(wantParts)
            && doc.querySelector('[data-elanous-copilot-done="done"]') !== null && text('[data-elanous-copilot-head]').includes('plain folder'),
          observed: { empty, seeded, clarified: clarified?.doneWhen, states, parts, done: text('[data-elanous-copilot-done]') } });
      }

      // again in the same folder: the person's edited seed stays
      const mice = [...worlds.values()].find((w) => w.dir.endsWith('P-mice-rfp'))!;
      writeFileSync(join(mice.dir, 'rfp.md'), 'my own RFP notes\n');
      await typeFolder(mice.dir);
      await press('mice-rfp');
      await until('the second MICE run', () => n === tracks.length + 1);
      checks.push({ name: 'again in the same folder: the edited seed file is kept', ok: readFileSync(join(mice.dir, 'rfp.md'), 'utf8') === 'my own RFP notes\n', observed: readFileSync(join(mice.dir, 'rfp.md'), 'utf8').slice(0, 60) });
      await until('the second MICE run to end', () => doc.querySelector('[data-elanous-copilot-done]') !== null && text('[data-elanous-copilot-runs]').length > 0);
      await tick(100);

      for (const check of checks) ctx.recorder.event('kd.practice.check', check);
      const failed = checks.find((check) => !check.ok);
      if (failed) return { ok: false, reason: failed.name, diff: `${failed.name}: ${JSON.stringify(failed.observed)}` };
      return { ok: true };
    } catch (error) {
      const reason = (error as Error).message;
      return { ok: false, reason, diff: reason };
    } finally {
      await act(async () => page.unmount());
      Object.assign(globalThis, { window: oldWindow, document: oldDocument, IS_REACT_ACT_ENVIRONMENT: false });
      dom.window.close();
      __resetCopilotRunsForTest();
    }
  },
}];
