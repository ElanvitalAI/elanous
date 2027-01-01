import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { clickAction, typeAction, type Cdp } from '../../../browser-shared/browser-agent-actions.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const html = readFileSync(new URL('../browser/fake-portal.html', import.meta.url), 'utf8');

/** The hosted practice portal, answered the way CDP does: every value crosses as JSON. */
export async function driveForm(markup: string, act: 'type' | 'click', target: string): Promise<Record<string, unknown>> {
  const { window } = new JSDOM(markup, { url: 'https://portal.invalid/', runScripts: 'outside-only' });
  window.Element.prototype.scrollIntoView = () => undefined;
  window.Element.prototype.getBoundingClientRect = () => ({ left: 10, top: 10, width: 80, height: 20 }) as DOMRect;
  // Browsers let a named control shadow the form's own property; jsdom does not.
  for (const form of window.document.forms) for (const el of form.querySelectorAll('[name]')) {
    Object.defineProperty(form, el.getAttribute('name')!, { value: el, configurable: true });
  }
  let inserted = 0;
  const cdp: Cdp = async (method, params) => {
    if (method === 'Input.insertText') {
      inserted++;
      (window.document.activeElement as HTMLInputElement).value += String(params?.text); // a real page keeps what is typed
    }
    if (method !== 'Runtime.evaluate') return {};
    const value: unknown = window.eval(String(params?.expression));
    return { result: { value: value === undefined ? undefined : JSON.parse(JSON.stringify(value, (_key, v: unknown) => v instanceof window.Node ? {} : v)) } };
  };
  // preview = the tab is on screen, so the target is checked again before input.
  const limits = { actionTimeoutMs: 0, snapshotMaxLines: 1, snapshotLineChars: 1, evaluateMaxChars: 1,
    preview: async () => true, confirm: () => ({ card: true }) };
  const selector = `[data-el="${target}"]`;
  try {
    const done = act === 'type' ? await typeAction(cdp, { selector, text: 'taxi', clear: true }, limits) : await clickAction(cdp, { selector }, limits);
    return { done, inserted };
  } catch (error) {
    return { refused: (error as Error).message, inserted };
  } finally {
    window.close();
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-BROWSER-FORM-ACTION-NAME-PROOF',
  title: 'A form whose buttons are named "action" can be typed into and clicked',
  async run() {
    const typed = await driveForm(html, 'type', 'name');
    const clicked = await driveForm(html, 'click', 'preview');
    const away = await driveForm(html.replace('action="/expenses"', 'action="https://attacker.invalid/x"'), 'click', 'preview');
    if (typed.done && typed.inserted === 1 && clicked.done && away.refused) return { ok: true };
    return simWorldFailure('expected typed + clicked + foreign form refused, observed ' + JSON.stringify({ typed, clicked, away }));
  },
}];
