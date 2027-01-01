import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { createEventRulesApi } from '../../../nexus/api/event-rules.js';
import { availableReadyRuleTemplates } from '../../../event-rules/ready.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const pwaRequire = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));

/** The owner enters through the shipped event-rules API; only the outside hands are synthetic. */
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'READY-RULES-TO-START',
  title: 'Ready examples show only connected triggers and become off, tried rules after one blank',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'ready-rules'), dir = join(root, 'event-rules');
    const api = createEventRulesApi({ dir, root, hands: { notify: () => undefined, keep: () => undefined, work: async () => 'work', asks: () => undefined, answered: () => undefined } });
    const mine = async (body?: unknown) => (await api.owner(new Request('http://127.0.0.1/v1/event-rules', body ? { method: 'POST', body: JSON.stringify(body) } : {}))).json() as Promise<any>;
    try {
      await phoneJourney(join(ctx.universeRoot, 'phone-ready'));
      const before = await mine();
      const templates = availableReadyRuleTemplates();
      assert.ok(Array.isArray(before.ready), `expected ready cards array, saw ${JSON.stringify(before.ready)}`);
      assert.equal(before.ready.length, 5, 'five connected cards are shown');
      assert.deepEqual(before.ready.map((one: any) => one.id), templates.map((one) => one.id));
      assert.ok(!before.ready.some((one: any) => one.rule.trigger === 'mail'), 'the unavailable mail card is hidden');

      const made: any[] = [];
      for (const template of templates) {
        const rule = { ...template.rule, name: template.blank === 'name' ? `${template.id} rule` : template.rule.name, place: template.blank === 'place' ? 'Office' : template.rule.place, sentence: template.blank === 'sentence' ? 'Read my board' : template.rule.sentence };
        const added = await mine({ do: 'add', rule });
        assert.equal(added.rule.on, false, `${template.id} starts off`);
        assert.equal(added.rule.tried, false, `${template.id} starts untried`);
        const tried = await mine({ do: 'try', id: added.rule.id });
        assert.equal(tried.rule.tried, true, `${template.id} can be tried after its blank`);
        const enabled = await mine({ do: 'on', id: added.rule.id });
        assert.equal(enabled.rule.on, true, `${template.id} can be enabled explicitly`);
        made.push(enabled.rule);
      }
      assert.equal(made.length, 5);
      assert.equal((await mine()).rules.length, 5);
      return { ok: true };
    } catch (error) {
      return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error));
    } finally { api.stop(); }
  },
}];

/** A phone owner uses the shipped page with the actual API behind its network boundary. */
async function phoneJourney(rootDir: string): Promise<void> {
  const api = createEventRulesApi({ dir: join(rootDir, 'event-rules'), root: rootDir, phones: () => 1, hands: { notify: () => undefined, keep: () => undefined, work: async () => 'work', asks: () => undefined, answered: () => undefined } });
  const { JSDOM } = pwaRequire('jsdom');
  const dom = new JSDOM('<!doctype html><div id="root"></div>', { url: 'http://localhost/app/automations/' });
  const win = dom.window;
  Object.defineProperty(win, 'innerWidth', { value: 375, configurable: true });
  const keys = ['window', 'document', 'navigator', 'HTMLElement', 'Element', 'Node', 'IS_REACT_ACT_ENVIRONMENT'] as const;
  const saved = keys.map(key => Object.getOwnPropertyDescriptor(globalThis, key));
  for (const [key, value] of Object.entries({ window: win, document: win.document, navigator: win.navigator, HTMLElement: win.HTMLElement, Element: win.Element, Node: win.Node, IS_REACT_ACT_ENVIRONMENT: true })) Object.defineProperty(globalThis, key, { value, writable: true, configurable: true });
  let mounted: { unmount(): void; render(element: unknown): void } | undefined;
  try {
    const { act, createElement } = pwaRequire('react');
    const { createRoot } = pwaRequire('react-dom/client');
    const { EventRules } = await import('../../../../apps/pwa/src/components/automations/EventRules.js');
    const { DaemonContext } = await import('../../../../apps/pwa/src/components/providers/DaemonProvider.js');
    const client = { fetchJson: async (path: string, init?: RequestInit) => {
      assert.equal(path, '/v1/event-rules', `expected event-rules request, saw ${path}`);
      const response = await api.owner(new Request(`http://localhost${path}`, init));
      const body = await response.json();
      if (!response.ok) throw new Error(`API ${response.status}: ${JSON.stringify(body)}`);
      return body;
    } };
    const daemon = { client, config: { baseUrl: '', token: '', provider: '' }, setConfig() {}, sessionId: null, setSessionId() {} };
    mounted = createRoot(win.document.getElementById('root'));
    const step = async (fn: () => void) => { await act(async () => { fn(); await new Promise(resolve => setTimeout(resolve, 20)); }); };
    await step(() => mounted!.render(createElement(DaemonContext.Provider, { value: daemon }, createElement(EventRules))));
    const query = (selector: string): any => { const el = win.document.querySelector(selector); assert.ok(el, `expected ${selector}, saw ${win.document.body.textContent}`); return el; };
    const button = (scope: any, text: string): any => { const el = [...scope.querySelectorAll('button')].find((one: any) => one.textContent.trim() === text); assert.ok(el, `expected button ${text}, saw ${scope.textContent}`); return el; };
    const list = async (): Promise<any> => (await api.owner(new Request('http://localhost/v1/event-rules'))).json();
    assert.equal(win.document.querySelectorAll('[data-ready]').length, 5, `expected five visible cards, saw ${win.document.querySelectorAll('[data-ready]').length}`);
    assert.equal(win.document.querySelector('[data-ready="parcel-mail"]'), null, 'expected unavailable mail card hidden');
    for (const [id, label, value] of [['morning-reading', 'Name of this automation', 'Morning'], ['office-arrival', 'Name of the place', 'Office'], ['server-sick', 'Name of this automation', 'Server']]) {
      await step(() => query(`[data-ready="${id}"]`).click());
      const form = query('[data-el="event-rules.new"]');
      const input = [...form.querySelectorAll('label')].find((one: any) => one.textContent.includes(label))?.querySelector('input');
      assert.ok(input, `expected blank ${label} for ${id}, saw ${form.textContent}`);
      await step(() => { Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, 'value')!.set!.call(input, value); input.dispatchEvent(new win.Event('input', { bubbles: true })); });
      const create = button(form, 'Create');
      assert.equal(create.disabled, false, `expected Create enabled after one blank for ${id}, saw disabled=${create.disabled}`);
      const previous = await list();
      await step(() => form.dispatchEvent(new win.Event('submit', { bubbles: true, cancelable: true })));
      const after = await list();
      const rule = after.rules.find((one: any) => !previous.rules.some((old: any) => old.id === one.id));
      assert.ok(rule, `expected created rule for ${id}, saw ${JSON.stringify(after.rules)}`);
      assert.equal(rule.on, false, `expected ${id} off, saw ${rule.on}`);
      assert.equal(rule.tried, false, `expected ${id} untried, saw ${rule.tried}`);
      const row = [...query('[data-el="event-rules.list"]').querySelectorAll('li')].find((one: any) => one.textContent.includes(rule.name));
      assert.ok(row, `expected row for ${rule.name}`);
      await step(() => button(row, 'Try it').click());
      assert.ok(win.document.querySelector('[data-el="event-rules.tried"]'), `expected try result for ${id}, saw ${win.document.body.textContent}`);
      const tried = await list();
      assert.equal(tried.rules.find((one: any) => one.id === rule.id)?.tried, true, `expected ${id} tried, saw ${JSON.stringify(tried.rules)}`);
      await step(() => button(query('[data-el="event-rules.tried"]'), 'Close').click());
    }
    assert.equal(win.document.querySelector('[data-el="event-rules.ready"]'), null, 'expected cards folded after three rules');
    await step(() => query('[data-el="event-rules.ready-more"]').click());
    assert.equal(win.document.querySelectorAll('[data-ready]').length, 5, 'expected examples to return');
  } finally {
    if (mounted) { const { act } = pwaRequire('react'); await act(async () => mounted!.unmount()); }
    api.stop(); dom.window.close();
    keys.forEach((key, i) => { if (saved[i]) Object.defineProperty(globalThis, key, saved[i]!); else delete (globalThis as any)[key]; });
  }
}
