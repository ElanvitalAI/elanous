// KD-PRACTICE-10MIN — the «Practice» goals (KD-PRACTICE-SIMPLE-TRACKS) as one row on the desktop's first screen
// (COPILOT-ABSORB ④ · 대표 12-06 18:1x «코파일럿을 흡수하는 형태로» — was: the Copilot page).
// Done when: the Practice row shows the goals by track — MICE (RFP → scored outline) · Design (booth photo → 3 variants) ·
//            Management & site support (three choices: move-in notice from the guideline with «확인 필요» for what it lacks ·
//            quote/order sheet with XLOOKUP and SUMIFS checked on sample values · F&B menu and quantities from headcount and
//            budget) — 10 minutes each, read from the REAL daemon door (GET /v1/copilot/practice).
// Done when: every practice check is `file` or `judge` — no shell, python or grep — so a plain folder on Windows can run it.
// Done when: pressing a goal asks one thing — the project (the most recent one preselected) — and starts nothing until ⏎.
// Done when: each track, started from its card into its project's EMPTY plain folder, gets its seed files from the door, runs
//            through the REAL conductor with the track's OWN done-when (the `clarified` event is the preset — the brain's decoy is
//            ignored), every check passes and the run ends done; the quote sheet's first try is flawed and retried; the project's
//            chat opens (where the Elan stage blooms).
// Done when: starting a track again in the same project keeps the person's edited seed file (never overwritten).
// Requires the PWA's dependencies: cd apps/pwa && bun install --frozen-lockfile.
import { createRequire } from 'node:module';
import { mkdtempSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { JSDOM } from 'jsdom';
import { loadCopilotPolicy } from '../../../copilot/goal.js';
import { runCopilotGoal } from '../../../copilot/graph.js';
import { applyCopilotProfile, copilotProfile } from '../../../copilot/profile.js';
import { loadCaptainPolicy, pickProfile } from '../../../kit/elan-organ/captain-decompose.js';
import { catalogRoute } from '../../../kit/resource-facts/llm-catalog.js';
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
  title: 'First-screen Practice row: 10-minute tracks seeded into a project\'s plain folder, run with their own checks to done',
  async run(ctx) {
    __resetCopilotRunsForTest();
    const policy = loadCopilotPolicy();
    const tracks = loadCopilotPractice();
    const root = mkdtempSync(join(ctx.universeRoot, 'kd-practice-'));
    const stateRoot = join(root, 'state');
    const worlds = new Map<string, SimWorld>();
    for (const t of tracks) {
      const w = createSimWorld(root, practiceSimGoal(t), policy, { flaws: { 'P-mgmt-quote:p1:codex': [1] } });
      worlds.set(realpathSync(w.dir), w);
    }
    let n = 0;
    const captainPolicy = loadCaptainPolicy();
    const profile = copilotProfile({ configuredProviders: ['openai-codex'], installedBodies: ['codex'] }, captainPolicy, pickProfile);
    const providerCalls: { provider: string; model: string }[] = [];
    // one project per track world (its folder = the world's empty plain folder) · the newest is the MICE one
    const projects = tracks.map((t, i) => {
      const dir = [...worlds.values()].find((w) => w.dir.endsWith(`P-${t.id}`))!.dir;
      return { id: `p-${t.id}`, name: t.label, primaryFolder: dir, createdAt: `2026-12-0${t.id === 'mice-rfp' ? 6 : 1}T0${i}:00:00.000Z` };
    });
    const deps: CopilotRouteDeps = {
      projectFolder: (id) => projects.find((p) => p.id === id)?.primaryFolder ?? null,
      authorize: () => true,
      stateRoot,
      modes: () => Object.keys(policy.modes),
      newRunId: () => `copilot-practice-${++n}`,
      // the class machine (대표 20:4x «경동기획은 Codex 계정만»): only the Codex subscription is configured and only the codex CLI is
      // installed — the REAL profile (elan-captain.yaml) decides the conductor's brains and bodies; every provider call is counted
      start: (input, signal) => {
        const world = worlds.get(input.workdir);
        if (!world) return Promise.reject(new Error(`no sim world for ${input.workdir}`));
        const { input: run, ports } = applyCopilotProfile({ goal: input.goal, workdir: input.workdir, mode: input.mode, ...(input.preset ? { preset: input.preset } : {}) }, world.ports, profile, {
          route: (name) => catalogRoute(name),
          provider: (name) => ({ name }),
          complete: async (prov, model, system, user) => { providerCalls.push({ provider: (prov as { name: string }).name, model }); return world.ports.llm(system, user); },
        });
        return runCopilotGoal(run, ports, { stateRoot, runId: input.runId, signal });
      },
    };
    const activated: string[] = [];
    const respond = async (path: string, init?: RequestInit): Promise<Response> => {
      const req = new Request(`http://daemon${path}`, { method: init?.method ?? 'GET', ...(init?.body ? { body: init.body as string, headers: { 'content-type': 'application/json' } } : {}) });
      if (path.startsWith('/v1/copilot/')) return handleCopilot(req, deps);
      // the rest of the first screen's reads (no panes · no chats) and the «open the project's chat» door
      const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
      if (path === '/v1/projects') return json({ projects });
      if (path.startsWith('/v1/desktop/overview')) return json({ panes: [], elans: { ok: true, items: [] } });
      if (path.startsWith('/v1/sessions/store')) return json({ sessions: [] });
      if (path === '/v1/desktop/active-project') { activated.push(((await req.json()) as { projectId: string }).projectId); return json({ ok: true }); }
      return new Response(JSON.stringify({ error: 'not-found' }), { status: 404 });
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

    const screenModule = '../../../../apps/pwa/src/components/overview/DesktopOverview.tsx';
    const providerModule = '../../../../apps/pwa/src/components/providers/DaemonProvider.tsx';
    const { DesktopOverview } = await import(screenModule);
    const sessionModule = '../../../../apps/pwa/src/lib/daemon-session.ts';
    const { sessionSlotKey } = await import(sessionModule);
    const { DaemonContext } = await import(providerModule);
    const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://device/app/' });
    dom.window.localStorage.setItem('elanous.pwa.debug.forward', 'off');
    const oldWindow = globalThis.window;
    const oldDocument = globalThis.document;
    Object.assign(globalThis, { window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true });
    const { createElement, act } = requirePwa('react') as ReactLike;
    const { createRoot } = requirePwa('react-dom/client') as ReactDomClientLike;
    const doc = dom.window.document;
    const text = (selector: string) => doc.querySelector(selector)?.textContent?.replace(/\s+/g, ' ').trim() ?? '';
    const tick = (ms: number) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
    const until = async (what: string, ok: () => boolean | Promise<boolean>) => {
      for (let i = 0; i < 300; i += 1) { if (await ok()) return; await tick(50); }
      throw new Error(`timed out waiting for ${what}: ${text('[data-elanous-practice-row]').slice(0, 600)}`);
    };
    const press = async (id: string) => {
      const b = doc.querySelector(`[data-elanous-practice-track="${id}"]`) as HTMLButtonElement | null;
      if (!b) throw new Error(`no practice card ${id}`);
      await act(async () => { b.click(); });
    };
    const pick = async (projectId: string) => {
      const el = doc.querySelector('select#elanous-goal-project') as HTMLSelectElement | null;
      if (!el) throw new Error('no project pick');
      await act(async () => {
        Object.getOwnPropertyDescriptor(dom.window.HTMLSelectElement.prototype, 'value')!.set!.call(el, projectId);
        el.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
      });
    };
    // ⏎ the way a person presses it: on whatever has the focus — the start form takes it when a card is chosen (after the
    // project pick the select had it, so the focus is put back on the form, as Tab would)
    const go = async () => {
      const form = doc.querySelector('[data-elanous-practice-start]') as HTMLFormElement | null;
      if (!form) throw new Error('no practice start');
      if (doc.activeElement !== form) await act(async () => { form.focus(); });
      const target = doc.activeElement as HTMLElement;
      await act(async () => { target.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); });
    };
    const events = async (run: string) => (await client.fetchJson(`/v1/copilot/runs/${run}/events?after=0`) as { events: Array<Record<string, unknown>> }).events;
    const ended = async (run: string) => (await events(run)).some((e) => e.type === 'done');
    // «its chat opens» = the REAL first-screen path: the project becomes the active one and a fresh chat is remembered in its
    // slot before the page loads /app/chat/?project=… (startInProject — JSDOM does not navigate, so the two effects are the proof)
    const opened = (): string | null => {
      const id = activated.at(-1) ?? null;
      return id && dom.window.localStorage.getItem(sessionSlotKey(id)) ? id : null;
    };
    const checks: Array<{ name: string; ok: boolean; observed: unknown }> = [];
    const page = createRoot(doc.getElementById('root')!);
    try {
      await act(async () => { page.render(createElement(DaemonContext.Provider, { value: { client, config: { baseUrl: '', token: '', provider: '' }, setConfig: () => {}, sessionId: '', setSessionId: () => {} } as never },
        createElement(DesktopOverview, {}))); });
      await until('the practice tracks', () => doc.querySelectorAll('[data-elanous-practice-track]').length > 0);
      const groups: Array<[string, string[]]> = [];
      for (const b of doc.querySelectorAll('[data-elanous-practice-track]')) {
        const g = b.getAttribute('data-practice-group')!;
        const line = [...b.querySelectorAll('span')].slice(1).map((x) => x.textContent).join('');
        const last = groups.at(-1);
        if (last && last[0] === g) last[1].push(line); else groups.push([g, [line]]);
      }
      checks.push({ name: 'Practice row by track: MICE, Design, and three Management & site support choices, 10 minutes each', ok: JSON.stringify(groups) === JSON.stringify([
        ['MICE', ['RFP → scored outline10 min · 3 checks']],
        ['Design', ['Booth photo → 3 variants10 min · 5 checks']],
        ['Management & site support', ['Move-in notice from the operating guideline10 min · 3 checks', 'Quote and order sheet with SUMIFS and XLOOKUP10 min · 3 checks', 'F&B menu and quantity sheet10 min · 3 checks']],
      ]), observed: groups });
      const kinds = tracks.flatMap((t) => t.doneWhen.map((c) => c.kind));
      checks.push({ name: 'every practice check is file or judge (no shell · Windows)', ok: kinds.length === 17 && kinds.every((k) => k === 'file' || k === 'judge'), observed: kinds });

      await press('mice-rfp');
      await tick(20);
      checks.push({ name: 'choosing a card moves the focus to its start form (the next ⏎ starts it, not the card again)', ok: doc.activeElement === doc.querySelector('[data-elanous-practice-start]'), observed: doc.activeElement?.tagName });
      const preselected = (doc.querySelector('select#elanous-goal-project') as HTMLSelectElement | null)?.value;
      checks.push({ name: 'a press asks one thing — the project, the most recent preselected — and starts nothing until ⏎', ok: preselected === 'p-mice-rfp' && n === 0, observed: { preselected, n } });

      for (const t of tracks) {
        const world = [...worlds.entries()].find(([, w]) => w.dir.endsWith(`P-${t.id}`))!;
        const empty = readdirSync(world[0]).length === 0;
        await press(t.id);
        await pick(`p-${t.id}`);
        const before = n;
        await go();
        checks.push({ name: `${t.track}: ⏎ starts exactly one run and closes the start form`, ok: n === before + 1 && doc.querySelector('[data-elanous-practice-start]') === null, observed: { started: n - before } });
        const run = `copilot-practice-${n}`;
        await until(`${t.id} to end`, () => ended(run));
        const ev = await events(run);
        const clarified = ev.find((e) => e.type === 'clarified') as { doneWhen?: unknown } | undefined;
        const lastVerify = [...ev].reverse().find((e) => e.type === 'verify') as { results?: Array<{ ok: boolean }> } | undefined;
        const done = ev.find((e) => e.type === 'done') as { verdict?: string } | undefined;
        const tries = ev.filter((e) => e.type === 'part-assigned').map((e) => e.attempt);
        const seeded = Object.keys(t.seed).every((p) => readdirSync(world[0]).includes(p));
        const wantTries = t.id === 'mgmt-quote' ? [1, 2] : [1];
        checks.push({ name: `${t.track}: seeded into the project's empty plain folder, run with its own checks, every check passes, done, its chat opens`,
          ok: empty && seeded && JSON.stringify(clarified?.doneWhen) === JSON.stringify(t.doneWhen)
            && (lastVerify?.results ?? []).length === t.doneWhen.length && (lastVerify?.results ?? []).every((r) => r.ok)
            && JSON.stringify(tries) === JSON.stringify(wantTries) && done?.verdict === 'done' && opened() === `p-${t.id}`,
          observed: { empty, seeded, clarified: clarified?.doneWhen, lastVerify: lastVerify?.results, tries, done: done?.verdict, opened: opened() } });
      }

      // again in the same project: the person's edited seed stays
      const mice = [...worlds.values()].find((w) => w.dir.endsWith('P-mice-rfp'))!;
      writeFileSync(join(mice.dir, 'rfp.md'), 'my own RFP notes\n');
      await press('mice-rfp');
      await pick('p-mice-rfp');
      await go();
      await until('the second MICE run', () => n === tracks.length + 1);
      checks.push({ name: 'again in the same project: the edited seed file is kept', ok: readFileSync(join(mice.dir, 'rfp.md'), 'utf8') === 'my own RFP notes\n', observed: readFileSync(join(mice.dir, 'rfp.md'), 'utf8').slice(0, 60) });
      await until('the second MICE run to end', () => ended(`copilot-practice-${n}`));
      checks.push({ name: 'after that run ended, the edited seed file is still the person\'s', ok: readFileSync(join(mice.dir, 'rfp.md'), 'utf8') === 'my own RFP notes\n', observed: readFileSync(join(mice.dir, 'rfp.md'), 'utf8').slice(0, 60) });
      await tick(100);

      // the Codex-only class machine: the profile is codex-only, the conductor thought only with the captain's codex routes, only
      // the Codex body took parts — non-codex provider calls = 0
      const bodies = [...new Set([...worlds.values()].flatMap((w) => w.runParts.map((r) => r.body)))];
      const nonCodex = providerCalls.filter((c) => c.provider !== 'openai-codex').length + [...worlds.values()].flatMap((w) => w.runParts).filter((r) => r.body !== 'codex').length;
      const want = captainPolicy.profiles['codex-only']!;
      checks.push({ name: 'Codex-only machine: profile codex-only · captain = the policy\'s codex routes (terra → sol) · members terra/luna · non-codex provider calls = 0',
        ok: profile.profile === 'codex-only' && JSON.stringify(profile.captainRoutes) === JSON.stringify(want.captain.map((x) => x.route))
          && profile.memberRoutes['brain-high'] === 'terra-default' && profile.memberRoutes['brain-base'] === 'luna-default'
          && providerCalls.length > 0 && providerCalls.every((c) => c.model === catalogRoute(want.captain[0]!.route).modelId)
          && JSON.stringify(bodies) === JSON.stringify(['codex']) && nonCodex === 0,
        observed: { profile: profile.profile, captain: profile.captainRoutes, members: profile.memberRoutes, calls: providerCalls.length, providers: [...new Set(providerCalls.map((c) => c.provider))], bodies, nonCodex } });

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
