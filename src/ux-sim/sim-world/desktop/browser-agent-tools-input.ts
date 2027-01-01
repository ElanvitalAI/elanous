// BROWSER-AGENT-TOOLS-INPUT — exercise input actions against an isolated synthetic page/CDP.
import { hoverAction, pressKeyAction, selectOptionAction, waitForPageAction, type Cdp } from '../../../browser-shared/browser-agent-actions.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BROWSER-AGENT-TOOLS-INPUT',
  title: 'Browser input actions and failure boundaries',
  async run(ctx) {
    const calls: Array<{ method: string; params?: Record<string, unknown> }> = [];
    const events: string[] = [];
    const select = { tagName: 'SELECT', disabled: false, value: 'a', options: [{ value: 'a', disabled: false }, { value: 'b', disabled: false }], dispatchEvent(e: Event) { events.push(e.type); } };
    const target = { tagName: 'BUTTON', scrollIntoView() {}, getBoundingClientRect() { return { left: 10, top: 20, width: 20, height: 10 }; }, ownerDocument: { defaultView: null }, getAttribute() { return null; }, hasAttribute() { return false; }, closest() { return null; }, innerText: 'Ready' };
    const document = { querySelector(s: string) { return s === '#select' ? select : s === '#target' ? target : null; }, querySelectorAll() { return []; }, body: { innerText: 'Ready' } };
    const window = { innerWidth: 800, innerHeight: 600, location: { href: 'https://example.test/' }, HTMLFormElement: class HTMLFormElement {} };
    target.ownerDocument.defaultView = window as never;
    const cdp: Cdp = async (method, params) => {
      calls.push({ method, params });
      if (method === 'Runtime.evaluate') {
        try { return { result: { value: Function('document', 'window', 'Event', 'location', 'innerWidth', 'innerHeight', `return ${params?.expression}`)(document, window, Event, window.location, window.innerWidth, window.innerHeight) } }; }
        catch (error) { return { exceptionDetails: { text: String(error) } }; }
      }
      return {};
    };
    const limits = { actionTimeoutMs: 10, snapshotMaxLines: 10, snapshotLineChars: 80, evaluateMaxChars: 100 };
    const fail = (diff: string) => ({ ok: false as const, diff });
    try {
      await hoverAction(cdp, { selector: '#target' }, limits);
      const mouse = calls.find(c => c.method === 'Input.dispatchMouseEvent');
      if (mouse?.params?.type !== 'mouseMoved' || mouse.params.x !== 20 || mouse.params.y !== 25) return fail('hover did not dispatch mouseMoved at target center');
      await pressKeyAction(cdp, { key: 'ArrowDown' });
      const keys = calls.filter(c => c.method === 'Input.dispatchKeyEvent').map(c => c.params?.type);
      if (keys.join(',') !== 'keyDown,keyUp') return fail('key down/up missing');
      await selectOptionAction(cdp, { selector: '#select', value: 'b' });
      if (select.value !== 'b' || events.join(',') !== 'input,change') return fail('selection or input/change events missing');
      const waited = await waitForPageAction(cdp, { text: 'Ready' }, limits);
      if (waited.matched !== 'text') return fail('wait did not match page text');
      for (const [name, action, code] of [
        ['missing-option', () => selectOptionAction(cdp, { selector: '#select', value: 'absent' }), 'not-found'],
        ['timeout', () => waitForPageAction(cdp, { selector: '#missing', timeoutMs: 0 }, limits), 'timeout'],
      ] as const) {
        let actual = 'none';
        try { await action(); } catch (e) { actual = String((e as { code?: string }).code); }
        if (actual !== code) return fail(`${name}: expected ${code}, got ${actual}`);
      }
      if (select.value !== 'b' || events.join(',') !== 'input,change') return fail('missing option mutated selection');
      ctx.recorder.event('browser.input-actions', { hover: 'mouseMoved', key: keys, selected: select.value, events, wait: waited.matched, missingOption: 'not-found', timeout: 'timeout' });
      return { ok: true };
    } catch (e) { return fail(`input action threw: ${String(e)}`); }
  },
}];
