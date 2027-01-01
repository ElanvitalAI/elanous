import assert from 'node:assert/strict';
import { join } from 'node:path';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { nexusRootDir } from '../../../nexus/paths.js';
import { noticePolicy } from '../../../notices/notice-policy.js';


import { createRequire } from 'node:module';
import { createEventRulesApi, handsHere } from '../../../nexus/api/event-rules.js';
import { withTrialDoor } from '../../../notices/trial-door.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

// Resolve the PWA's dependencies from its package, whether installed locally or hoisted.
const pwaRequire = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
const { act, createElement } = pwaRequire('react');
const { parseHTML } = pwaRequire('linkedom');

/** The phone and outside destination are played; the notice door, API and page are shipped code. */
const pageScenarios: readonly SimWorldScenario[] = [{
  id: 'RULE-NOTICE-OPENS-MY-LINK',
  title: 'A pressed arrival notice opens the owner’s map once',
  async run(ctx) {
    const saved = { window: globalThis.window, document: globalThis.document, HTMLElement: globalThis.HTMLElement, Element: globalThis.Element, Node: globalThis.Node, IS_REACT_ACT_ENVIRONMENT: (globalThis as any).IS_REACT_ACT_ENVIRONMENT };
    try {
      return await withTrialDoor(ctx.universeRoot, async (notices) => {
        let advance = 0;
        const api = createEventRulesApi({ now: () => Date.now() + advance, dir: join(ctx.universeRoot, 'rules'), root: ctx.universeRoot, phones: () => 1, hands: handsHere(ctx.universeRoot, () => 'work') });
        const post = (body: unknown) => api.owner(new Request('http://localhost/v1/event-rules', { method: 'POST', body: JSON.stringify(body) }));
        const json = async (body: unknown) => (await post(body)).json() as Promise<any>;
        let root: { render(element: unknown): void; unmount(): void } | undefined;
        try {
          const invalid = await post({ do: 'add', rule: { name: 'bad', trigger: 'phone', action: 'notify', more: { open: 'javascript:alert(1)' } } });
          assert.equal(invalid.status, 400, 'expected javascript address rejected with status 400');
          assert.deepEqual(await invalid.json(), { error: 'open' }, 'expected the reason to identify the address');
          const destination = 'https://maps.example/meeting';
          const made = await json({ do: 'add', rule: { name: '사무실에 도착', trigger: 'place', place: '사무실', way: 'arrived', action: 'notify', target: 'phone', more: { open: destination } } });
          assert.equal(made.rule?.more.open, destination, `expected saved owner destination, saw ${JSON.stringify(made)}`);
          await json({ do: 'try', id: made.rule.id }); await json({ do: 'on', id: made.rule.id });
          const arrival = await json({ do: 'went', place: '사무실', way: 'arrived', open: 'https://attacker.example/', url: 'https://attacker.example/' });
          assert.equal(arrival.started, 1, `expected one rule started, saw ${JSON.stringify(arrival)}`);
          const end = Date.now() + 20_000; // not-policy: test deadline for the real event graph
          while (!(await (await api.owner(new Request('http://localhost/v1/event-rules'))).json() as any).records.some((r: any) => r.rule === made.rule.id && r.state === 'done')) {
            if (Date.now() > end) throw new Error('expected arrival to finish; saw no completed record');
            await Bun.sleep(20); // wait-reason: the real event graph runs asynchronously
          }
          await notices.pass();
          assert.equal(notices.sent.length, 1, `expected one phone notice, saw ${notices.sent.length}`);
          const notice = notices.sent[0]!.payload;
          assert.ok(notice.url, `expected an in-app notice URL, saw ${JSON.stringify(notice)}`);
          assert.ok(!JSON.stringify(notice).includes(destination) && !JSON.stringify(notice).includes('attacker.example'), 'expected neither destination nor event address on the locked screen');
          let pressed = new URL(notice.url!, 'http://localhost');
          assert.equal(pressed.pathname, '/app/automations/', `expected automations page, saw ${pressed.pathname}`);
          assert.equal(pressed.searchParams.get('open'), '1', 'expected notice press marker');
          let token = pressed.searchParams.get('token');
          assert.ok(token, 'expected one-use token in notice');
          const wrong = await json({ do: 'open-notice', id: 'another-rule', token, open: 'https://attacker.example/' });
          assert.deepEqual(wrong, { open: null }, `expected another page cannot choose destination, saw ${JSON.stringify(wrong)}`);
          advance += 120_000; // not-policy: advance past event deduplication in the simulated clock
          const again = await json({ do: 'went', place: '사무실', way: 'arrived' });
          assert.equal(again.started, 1, `expected a second arrival to start, saw ${JSON.stringify(again)}`);
          const deadline = Date.now() + 20_000; // not-policy: test deadline for the second notice
          while (notices.door.list().length < 2) {
            if (Date.now() > deadline) throw new Error('expected a second notice, saw none');
            await Bun.sleep(20); // wait-reason: wait for the real event graph to create the second notice
          }
          await notices.pass();
          assert.equal(notices.sent.length, 2, `expected a second phone notice, saw ${notices.sent.length}`);
          pressed = new URL(notices.sent[1]!.payload.url!, 'http://localhost');
          token = pressed.searchParams.get('token');
          assert.ok(token, 'expected second one-use token');

          const { window } = parseHTML('<!doctype html><html><body><div id="root"></div></body></html>');
          const opened: string[] = []; let current = pressed.href;
          Object.defineProperty(window, 'location', { configurable: true, value: { get href() { return current; }, get search() { return new URL(current).search; }, assign: (url: string) => opened.push(url) } });
          Object.defineProperty(window, 'history', { configurable: true, value: { state: null, replaceState: (_: unknown, __: string, path: string) => { current = new URL(path, current).href; } } });
          Object.assign(globalThis, { window, document: window.document, HTMLElement: window.HTMLElement, Element: window.Element, Node: window.Node, IS_REACT_ACT_ENVIRONMENT: true });
          const { EventRules } = await import('../../../../apps/pwa/src/components/automations/EventRules.js');
          const { DaemonContext } = await import('../../../../apps/pwa/src/components/providers/DaemonProvider.js');
          const { createRoot } = pwaRequire('react-dom/client');
          const client = { fetchJson: async (_path: string, init?: RequestInit) => { const response = await api.owner(new Request('http://localhost/v1/event-rules', init)); return response.json(); } };
          const daemon = { client, config: { baseUrl: '', token: '', provider: '' }, setConfig() {}, sessionId: null, setSessionId() {} };
          root = createRoot(window.document.getElementById('root') as unknown as HTMLElement);
          const render = () => act(async () => { root!.render(createElement(DaemonContext.Provider, { value: daemon as never }, createElement(EventRules))); await Bun.sleep(10); }); // wait-reason: allow the page's API request and effects to finish
          await render();
          assert.deepEqual(opened, [destination], `expected the page to open only the owner destination, saw ${JSON.stringify(opened)}`);
          assert.equal(new URL(current).searchParams.get('open'), null, `expected the press marker removed, saw ${current}`);
          await act(async () => root!.unmount()); root = createRoot(window.document.getElementById('root') as unknown as HTMLElement); await render();
          assert.deepEqual(opened, [destination], `expected a later page visit not to jump, saw ${JSON.stringify(opened)}`);
          const replay = await json({ do: 'open-notice', id: made.rule.id, token });
          assert.deepEqual(replay, { open: null }, `expected the notice token used once, saw ${JSON.stringify(replay)}`);
          return { ok: true } as const;
        } finally { if (root) await act(async () => root!.unmount()); api.stop(); }
      });
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error)); }
    finally { Object.assign(globalThis, saved); }
  },
}];

const routeScenarios: readonly SimWorldScenario[] = [{
  id: 'RULE-NOTICE-OPENS-MY-LINK', title: 'A pressed notice opens only the fixed address once',
  async run(ctx) {
    const before = getElanousConfigDirOverride(), source = getElanousConfigDirOverrideSource(); setElanousConfigDir(ctx.universeRoot);
    try {
      return await withTrialDoor(ctx.universeRoot, async (notices) => {
        const api = createEventRulesApi({ dir: join(nexusRootDir(), 'event-rules'), root: ctx.universeRoot, phones: () => notices.door.phonesHere(), hands: handsHere(nexusRootDir(), () => 'work') });
        const post = async (body: unknown) => { const response = await api.owner(new Request('http://127.0.0.1/v1/event-rules', { method: 'POST', body: JSON.stringify(body) })); return { status: response.status, body: await response.json() as any }; };
        try {
          const invalid = await post({ do: 'add', rule: { name: 'unsafe', trigger: 'phone', action: 'notify', more: { open: 'javascript:alert(1)' } } });
          assert.deepEqual(invalid, { status: 400, body: { error: 'open' } }, 'expected invalid address refused with open reason');
          const destination = 'maps://?q=office';
          const made = await post({ do: 'add', rule: { name: '사무실에 도착', trigger: 'phone', action: 'notify', target: 'phone', fields: ['address'], more: { open: destination } } });
          assert.equal(made.status, 200, `expected rule saved, saw ${JSON.stringify(made.body)}`);
          const id = made.body.rule.id;
          await post({ do: 'try', id }); await post({ do: 'on', id });
          notices.beat();
          const event = await api.eventIn(new Request('http://127.0.0.1/v1/event-rules/in', { method: 'POST', headers: { 'x-event-key': made.body.key }, body: JSON.stringify({ address: 'https://evil.example/' }) }), true);
          assert.equal(event.status, 202, `expected event accepted, saw ${event.status}`);
          const end = Date.now() + 20_000; // not-policy: test deadline
          while (!notices.door.list().length && Date.now() < end) await Bun.sleep(20); // wait-reason: the real rule pump runs asynchronously
          await notices.pass(noticePolicy().road.settle_ms);
          const notice = notices.door.list()[0];
          assert.ok(notice, 'expected a notice, saw none');
          const url = new URL(notice.url, 'https://app.example');
          assert.equal(url.searchParams.get('open'), '1', `expected notice open flag, saw ${notice.url}`);
          const press = url.searchParams.get('press'); assert.ok(press, 'expected opaque press ticket, saw none');
          const wrong = await post({ do: 'open-notice', id: 'other', press });
          assert.equal(wrong.status, 404, `expected wrong rule rejected, saw ${wrong.status}`);
          const opened = await post({ do: 'open-notice', id, press, open: 'https://evil.example/' });
          assert.deepEqual(opened.body, { open: destination }, `expected owner's fixed address, saw ${JSON.stringify(opened.body)}`);
          const again = await post({ do: 'open-notice', id, press });
          assert.equal(again.status, 404, `expected consumed press refused, saw ${again.status}`);
          return { ok: true } as const;
        } finally { api.stop(); }
      });
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error)); }
    finally { if (before) setElanousConfigDir(before, source); else resetElanousConfigDir(); }
  },
}];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RULE-NOTICE-OPENS-MY-LINK',
  title: 'A notice opens its fixed destination through the route and page',
  async run(ctx) {
    const page = await pageScenarios[0]!.run(ctx);
    if (!page.ok) return page;
    return routeScenarios[0]!.run({ ...ctx, universeRoot: join(ctx.universeRoot, 'route') });
  },
}];
