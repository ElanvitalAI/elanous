// Done when: the goal box starts a run in a plain folder through the REAL daemon door (src/nexus/api/copilot-route.ts), and the
//            REAL conductor (graphs/work/copilot-goal.yaml · src/copilot/*) drives it — only the brain and bodies are the sim world's.
// Done when: the page shows the conductor's own events (schema v1, every line passes copilotEventProblems): done-when checks met on
//            the files, the plan with the body per part and the retry, the handoff and the steer in Interactions, the artifacts
//            with their preview copies (read through the preview door), and the done line.
// Done when: a goal the folder cannot answer raises ONE Needs-you card with every question; answering it on the page goes through
//            the decision door (POST /v1/decisions/<card>/decide {choice: a, note: one line per question}) and the run ends done.
// Done when: a daemon without the copilot door says so — no stand-in data.
// Requires the PWA's dependencies: cd apps/pwa && bun install --frozen-lockfile.
import { createRequire } from 'node:module';
import { mkdtempSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { JSDOM } from 'jsdom';
import { copilotEventProblems } from '../../../copilot/events.js';
import { loadCopilotPolicy } from '../../../copilot/goal.js';
import { runCopilotGoal, type CopilotPorts } from '../../../copilot/graph.js';
import { __resetCopilotRunsForTest, handleCopilot, type CopilotRouteDeps } from '../../../nexus/api/copilot-route.js';
import { SIM_GOALS, createSimWorld, type SimGoal, type SimWorld } from '../copilot/copilot-world.js';
import type { SimWorldScenario } from '../types.js';

const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
type ReactLike = { createElement: (type: unknown, props?: Record<string, unknown> | null, ...children: unknown[]) => unknown; act: (fn: () => Promise<void>) => Promise<void> };
type ReactDomClientLike = { createRoot: (el: Element) => { render: (node: unknown) => void; unmount: () => void } };

export function hasPassingCopilotProgress(progress: string, displayedChecks?: number): boolean {
  return /^([1-9]\d*) of \1 checks pass$/.test(progress)
    && (displayedChecks === undefined || progress === `${displayedChecks} of ${displayedChecks} checks pass`);
}

const QUESTIONS = ['Which product is launching?', 'Which date goes on the page?'];
const ASKING: SimGoal = {
  id: 'G4', goal: 'Make the landing page for the launch.', files: { 'notes.txt': 'launch soon\n' },
  clarify: {
    deliverable: 'index.html launch page', constraints: ['no build step'], questions: QUESTIONS,
    doneWhen: [{ id: 'c1', kind: 'file', path: 'index.html', contains: '<ul' }, { id: 'c2', kind: 'command', argv: ['grep', '-q', 'Lin', 'index.html'], expectExit: 0 }],
  },
  plan: { parts: [{ id: 'p1', title: 'Launch page', kind: 'design', brief: 'Write index.html with a visitor-readable launch headline, date, and team list.', dependsOn: [], checks: ['c1', 'c2'] }] },
  judge: {},
  correct: { p1: { 'index.html': '<!doctype html><html><head><title>Solar launch</title></head><body><h1>Solar 1.0 launches January 4</h1><p>Meet Solar, a simpler way for teams to organize their work and share progress together.</p><p>Join us on January 4 to see the product and learn how to get started.</p><h2>Meet the team</h2><ul><li>Ada — lead</li><li>Lin — design</li></ul></body></html>\n' } },
  flawed: { p1: { 'index.html': '<!doctype html><title>Solar 1.0 launch</title><h1>Solar 1.0 launches Jan 4</h1><p>See what is arriving.</p><ul><li>Ada — lead</li></ul>\n' } },
};

/** A daemon: the copilot door is the real route; the decision door releases the card the conductor is waiting on. */
function fakeDaemon(stateRoot: string, worlds: Map<string, SimWorld>, cardWaiters: Map<string, (note: string) => void>, decided: Array<{ card: string; body: unknown }>) {
  let n = 0;
  const deps: CopilotRouteDeps = {
    authorize: () => true,
    stateRoot,
    modes: () => Object.keys(loadCopilotPolicy().modes),
    newRunId: () => `copilot-scene-${++n}`,
    start: (input, signal) => {
      const world = worlds.get(input.workdir);
      if (!world) return Promise.reject(new Error(`no sim world for ${input.workdir}`));
      return runCopilotGoal({ goal: input.goal, workdir: input.workdir, mode: 'elanous' }, world.ports, { stateRoot, runId: input.runId, signal });
    },
  };
  const respond = async (path: string, init?: RequestInit): Promise<Response> => {
    const req = new Request(`http://daemon${path}`, { method: init?.method ?? 'GET', ...(init?.body ? { body: init.body as string, headers: { 'content-type': 'application/json' } } : {}) });
    if (path.startsWith('/v1/copilot/')) return handleCopilot(req, deps);
    const card = /^\/v1\/decisions\/([^/]+)\/decide$/.exec(path)?.[1];
    if (card && req.method === 'POST') {
      const body = await req.json() as { choice?: string; note?: string };
      // the ledger refuses a key the card does not have (live.ts raises it with a = answer · b = not now)
      if (body.choice !== 'a' && body.choice !== 'b') return new Response(JSON.stringify({ error: `no option ${body.choice}` }), { status: 400, headers: { 'content-type': 'application/json' } });
      decided.push({ card: decodeURIComponent(card), body });
      cardWaiters.get(decodeURIComponent(card))?.(body.choice === 'a' ? body.note ?? '' : '');
      return new Response(JSON.stringify({ id: card }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return new Response('Not Found', { status: 404 });
  };
  const fetchJson = async (path: string, init?: RequestInit) => {
    const res = await respond(path, init);
    const body = (res.headers.get('content-type') ?? '').includes('json') ? await res.json() as Record<string, unknown> : await res.text();
    if (!res.ok) throw new Error(typeof body === 'string' ? body : String(body.error ?? res.status));
    return body;
  };
  return { fetchJson, fetchResponse: respond };
}

/** The sim world's ports with a card that waits for the person (the live port polls the decision the same way). */
function waitingCard(world: SimWorld, cardWaiters: Map<string, (note: string) => void>): SimWorld {
  const ports: CopilotPorts = {
    ...world.ports,
    askHuman: (card, onRaised) => new Promise((resolve) => {
      world.cards.push(card);
      const id = `card-${cardWaiters.size ? 'later' : 'launch'}`;
      cardWaiters.set(id, (note) => {
        const lines = note.split('\n').map((l) => l.replace(/^\s*\d+\)\s*/, '').trim()).filter(Boolean);
        resolve(note ? { answered: true, card: id, answers: Object.fromEntries(card.questions.map((q, i) => [q, lines[i] ?? ''])) } : { answered: false, card: id, answers: {} });
      });
      onRaised(id);
    }),
  };
  return { ...world, ports };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-COPILOT-VIEW',
  title: 'Copilot view runs one goal through the daemon door and the real conductor: done-when, plan, interactions, results, one card, done',
  async run(ctx) {
    __resetCopilotRunsForTest();
    const policy = loadCopilotPolicy();
    const root = mkdtempSync(join(ctx.universeRoot, 'copilot-view-'));
    const stateRoot = join(root, 'state');
    const worlds = new Map<string, SimWorld>();
    const cardWaiters = new Map<string, (note: string) => void>();
    const decided: Array<{ card: string; body: unknown }> = [];
    const convert = createSimWorld(root, SIM_GOALS[2]!, policy, { flaws: { 'G3:p1:elanous': [1] } });
    worlds.set(realpathSync(convert.dir), convert);
    const launch = waitingCard(createSimWorld(root, ASKING, policy, {}), cardWaiters);
    worlds.set(realpathSync(launch.dir), launch);
    const later = waitingCard(createSimWorld(root, { ...ASKING, id: 'G5' }, policy, {}), cardWaiters);
    worlds.set(realpathSync(later.dir), later);
    const client = fakeDaemon(stateRoot, worlds, cardWaiters, decided);

    // PWA modules by a variable path: the root type check does not follow them (no React types at the root)
    const viewModule = '../../../../apps/pwa/src/components/copilot/CopilotView.tsx';
    const sourceModule = '../../../../apps/pwa/src/lib/copilot-source.ts';
    const providerModule = '../../../../apps/pwa/src/components/providers/DaemonProvider.tsx';
    const { CopilotView } = await import(viewModule);
    const { liveCopilotSource } = await import(sourceModule);
    const { DaemonContext } = await import(providerModule);
    const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://device/app/copilot/' });
    dom.window.localStorage.setItem('elanous.pwa.debug.forward', 'off');
    const oldWindow = globalThis.window;
    const oldDocument = globalThis.document;
    Object.assign(globalThis, { window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true });
    // react-dom decides at load whether the page has DOM events (onChange rides `input` only then): load it after the window exists.
    const { createElement, act } = requirePwa('react') as ReactLike;
    const { createRoot } = requirePwa('react-dom/client') as ReactDomClientLike;
    const doc = dom.window.document;
    const text = (selector: string) => doc.querySelector(selector)?.textContent?.replace(/\s+/g, ' ').trim() ?? '';
    const tick = (ms: number) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
    const until = async (what: string, ok: () => boolean) => {
      for (let i = 0; i < 200; i += 1) { if (ok()) return; await tick(50); }
      throw new Error(`timed out waiting for ${what}: ${text('main').slice(0, 600)}`);
    };
    const type = async (el: Element | null | undefined, value: string) => {
      if (!el) throw new Error(`no field for «${value}»`);
      const proto = el instanceof dom.window.HTMLTextAreaElement ? dom.window.HTMLTextAreaElement.prototype : dom.window.HTMLInputElement.prototype;
      await act(async () => {
        Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, value);
        el.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
      });
    };
    const submit = () => act(async () => { doc.querySelector('[data-elanous-copilot-goal-box]')!.dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true })); });
    const provide = (c: unknown, child: unknown) => createElement(DaemonContext.Provider, { value: { client: c, config: { baseUrl: '', token: '', provider: '' }, setConfig: () => {}, sessionId: '', setSessionId: () => {} } as never }, child);
    const checks: Array<{ name: string; ok: boolean; observed: unknown }> = [];
    let page = createRoot(doc.getElementById('root')!);
    try {
      await act(async () => { page.render(provide(client, createElement(CopilotView, {}))); });
      await tick(20);
      // 1 · a goal from the goal box, in a plain folder
      await type(doc.querySelector('textarea[aria-label="Goal"]'), SIM_GOALS[2]!.goal);
      await type(doc.querySelector('input[aria-label="Folder"]'), convert.dir);
      await submit();
      await until('the first run to end', () => doc.querySelector('[data-elanous-copilot-done]') !== null);
      await until('the previews', () => !text('[data-elanous-copilot-shelf]').includes('Loading preview'));
      const events = (await client.fetchJson('/v1/copilot/runs/copilot-scene-1/events?after=0') as { events: unknown[] }).events;
      checks.push({ name: 'every event the page folds is the conductor schema v1', ok: events.length > 10 && events.every((e) => copilotEventProblems(e).length === 0), observed: events.length });
      const shown = [...doc.querySelectorAll('[data-elanous-copilot-check]')].map((el) => el.getAttribute('data-elanous-copilot-check'));
      checks.push({ name: 'done-when: every check met on the files, in a plain folder', ok: shown.length > 0 && shown.every((c) => c === 'pass') && hasPassingCopilotProgress(text('[data-elanous-copilot-progress]'), shown.length) && text('[data-elanous-copilot-head]').includes('plain folder'), observed: { shown, progress: text('[data-elanous-copilot-progress]') } });
      const parts = [...doc.querySelectorAll('[data-elanous-copilot-part]')].map((el) => `${el.getAttribute('data-elanous-copilot-part')}:${el.textContent?.includes('try 2') ? 'try2' : 'try1'}:${el.textContent?.includes('Elanous') ? 'elanous' : '?'}`);
      checks.push({ name: 'plan: two parts on Elanous, the first retried', ok: JSON.stringify(parts) === JSON.stringify(['done:try2:elanous', 'done:try1:elanous']), observed: parts });
      const kinds = [...doc.querySelectorAll('[data-elanous-copilot-interaction]')].map((el) => el.getAttribute('data-elanous-copilot-interaction'));
      checks.push({ name: 'interactions: briefs, the handoff, the steer and the replies', ok: ['brief', 'handoff', 'steer', 'reply'].every((k) => kinds.includes(k)) && text('[data-elanous-copilot-timeline]').includes('Copilot → Elanous'), observed: kinds });
      const shelf = text('[data-elanous-copilot-artifact="convert.py"]');
      checks.push({ name: 'results: the artifacts with their preview copies (the latest convert.py)', ok: shelf.includes('def ') && doc.querySelector('[data-elanous-copilot-artifact="README.md"]') !== null, observed: shelf.slice(0, 200) });
      checks.push({ name: 'the done line', ok: doc.querySelector('[data-elanous-copilot-done="done"]') !== null && text('[data-elanous-copilot-done]').startsWith('Done — every check passes.'), observed: text('[data-elanous-copilot-done]') });

      // 2 · a goal the folder cannot answer: one card, answered on the page
      await type(doc.querySelector('textarea[aria-label="Goal"]'), ASKING.goal);
      await type(doc.querySelector('input[aria-label="Folder"]'), launch.dir);
      await submit();
      await until('the card', () => doc.querySelector('[data-elanous-copilot-ask="card-launch"]') !== null);
      const asks = doc.querySelectorAll('[data-elanous-copilot-ask]').length;
      const questions = [...doc.querySelectorAll('[data-elanous-copilot-ask] label > span')].map((s) => s.textContent);
      const inputs = [...doc.querySelectorAll('[data-elanous-copilot-ask] input')];
      await type(inputs[0], 'Solar 1.0');
      await type(inputs[1], 'Jan 4');
      const send = [...doc.querySelectorAll('[data-elanous-copilot-ask] button')].find((b) => b.textContent === 'Send answers') as HTMLButtonElement | undefined;
      await act(async () => { send?.click(); });
      await until('the asking run to end', () => doc.querySelector('[data-elanous-copilot-done]') !== null);
      checks.push({ name: 'one card with every question, answered through the decision door, then done',
        ok: asks === 1 && JSON.stringify(questions) === JSON.stringify(QUESTIONS)
          && JSON.stringify(decided) === JSON.stringify([{ card: 'card-launch', body: { choice: 'a', note: '1) Solar 1.0\n2) Jan 4' } }])
          && doc.querySelector('[data-elanous-copilot-done="done"]') !== null && doc.querySelector('[data-elanous-copilot-needs]') === null
          && launch.runParts[0]?.brief.includes('Which product is launching? → Solar 1.0') === true,
        observed: { asks, questions, decided, done: text('[data-elanous-copilot-done]') } });

      // 2b · the same card set aside: «Not now» closes it and the run stops and waits
      await type(doc.querySelector('textarea[aria-label="Goal"]'), ASKING.goal);
      await type(doc.querySelector('input[aria-label="Folder"]'), later.dir);
      await submit();
      await until('the second card', () => doc.querySelector('[data-elanous-copilot-ask="card-later"]') !== null);
      const notNow = [...doc.querySelectorAll('[data-elanous-copilot-ask] button')].find((b) => b.textContent?.trim() === 'Not now') as HTMLButtonElement | undefined;
      await act(async () => { notNow?.click(); });
      await until('the set-aside run to end', () => doc.querySelector('[data-elanous-copilot-done="needs-you"]') !== null);
      checks.push({ name: 'Not now: the card has no buttons left and the run stops, waiting for the person',
        ok: JSON.stringify(decided[1]) === JSON.stringify({ card: 'card-later', body: { choice: 'b' } })
          && ![...doc.querySelectorAll('[data-elanous-copilot-ask="card-later"] button')].some((b) => b.textContent?.trim() === 'Not now'),
        observed: { decided, done: text('[data-elanous-copilot-done]') } });
      await act(async () => page.unmount());

      // 3 · an older daemon without the door
      const noDoor = { fetchJson: async () => { throw new Error('Not Found'); }, fetchResponse: async () => new Response('Not Found', { status: 404 }) };
      page = createRoot(doc.getElementById('root')!);
      await act(async () => { page.render(provide(noDoor, createElement(CopilotView, { source: liveCopilotSource(noDoor) }))); });
      await tick(20);
      checks.push({ name: 'without the copilot door the page says so and shows no stand-in data', ok: text('[data-elanous-copilot-unavailable]').startsWith('This Elanous does not offer Copilot yet') && doc.querySelector('[data-elanous-copilot-plan]') === null, observed: text('main').slice(0, 300) });

      for (const check of checks) ctx.recorder.event('desktop.copilot.check', check);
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
