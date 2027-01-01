import { expect, test } from 'bun:test';
import { JSDOM } from 'jsdom';
import type { Cdp } from './browser-agent-actions.js';
import { fillSavedSignIn, SUBMIT_FORM_FUNCTION } from './site-credentials.js';

function createDomCdp(dom: JSDOM): Cdp {
  const objects = new Map<string, Element>();
  let nextId = 0;
  return async (method, params = {}) => {
    if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'main' } } };
    if (method === 'Page.createIsolatedWorld') return { executionContextId: 1 };
    if (method === 'Runtime.evaluate') {
      const result = dom.window.eval(String(params.expression)) as Element | null;
      if (!result) return { result: { subtype: 'null' } };
      const id = `obj-${++nextId}`;
      objects.set(id, result);
      return { result: { objectId: id } };
    }
    if (method === 'Runtime.callFunctionOn') {
      const target = objects.get(String(params.objectId));
      const fn = dom.window.eval(`(${String(params.functionDeclaration)})`) as (...args: unknown[]) => unknown;
      const value = fn.apply(target, ((params.arguments ?? []) as Array<{ value: unknown }>).map(a => a.value));
      if (params.returnByValue === false) {
        if (!value) return { result: { subtype: 'null' } };
        const id = `obj-${++nextId}`;
        objects.set(id, value as Element);
        return { result: { objectId: id } };
      }
      return { result: { value } };
    }
    if (method === 'Runtime.releaseObject') return {};
    throw new Error(`Unexpected CDP method ${method}`);
  };
}

test('credential submission refuses explicit GET forms and un-prevented omitted-method forms', () => {
  const dom = new JSDOM('<form action="/login" method="get"><input type="password" name="password"></form>', { url: 'https://shop.invalid/', runScripts: 'outside-only' });
  try {
    const field = dom.window.document.querySelector('input')!;
    let submits = 0;
    field.form!.addEventListener('submit', e => { e.preventDefault(); submits++; });
    const submit = dom.window.eval(`(${SUBMIT_FORM_FUNCTION})`) as () => boolean;
    expect(submit.call(field)).toBe(false);
    expect(submits).toBe(0);
    field.form!.removeAttribute('method');
    expect(submit.call(field)).toBe(true);
    expect(submits).toBe(1);
    field.form!.method = 'post';
    expect(submit.call(field)).toBe(true);
    expect(submits).toBe(2);
  } finally { dom.window.close(); }
});

function stubVisibleInputs(dom: JSDOM): void {
  for (const el of dom.window.document.querySelectorAll('input')) {
    el.getBoundingClientRect = () => ({ width: 120, height: 24, top: 0, left: 0, right: 120, bottom: 24, x: 0, y: 0, toJSON() {} });
  }
}

test('omitted-method form without preventDefault is blocked from native GET submission', async () => {
  const dom = new JSDOM('<form action="/login"><input type="password" name="password"></form>', { url: 'https://shop.invalid/', runScripts: 'outside-only' });
  stubVisibleInputs(dom);
  try {
    let defaultPreventedInBubble = false;
    dom.window.document.addEventListener('submit', (e) => {
      dom.window.addEventListener('submit', () => { defaultPreventedInBubble = e.defaultPrevented; }, { once: true });
    });
    let reads = 0;
    const result = await fillSavedSignIn(createDomCdp(dom), {
      host: 'shop.invalid',
      present: { username: false, password: true },
      submit: true,
      ask: async () => true,
      vault: { has: async () => ({ username: false, password: true }), read: async () => { reads++; return { password: 'synthetic-password' }; } },
    });
    expect(reads).toBe(1);
    expect(result).toEqual({ fields: ['password'], submitted: false });
    expect(defaultPreventedInBubble).toBe(true);
  } finally { dom.window.close(); }
});

test('SPA login form omitting method fills and submits via JS preventDefault handler', async () => {
  const dom = new JSDOM('<form action="/login"><input type="email" name="email"><input type="password" name="password"></form>', { url: 'https://shop.invalid/login', runScripts: 'outside-only' });
  stubVisibleInputs(dom);
  try {
    const form = dom.window.document.querySelector('form')!;
    const jsRequests: Array<{ email: string; password: string }> = [];
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      jsRequests.push({
        email: (form.querySelector('input[type=email]') as HTMLInputElement).value,
        password: (form.querySelector('input[type=password]') as HTMLInputElement).value,
      });
    });
    let reads = 0;
    const result = await fillSavedSignIn(createDomCdp(dom), {
      host: 'shop.invalid',
      present: { username: true, password: true },
      submit: true,
      ask: async () => true,
      vault: { has: async () => ({ username: true, password: true }), read: async () => { reads++; return { username: 'user@shop.invalid', password: 'synthetic-password' }; } },
    });
    expect(reads).toBe(1);
    expect(result).toEqual({ fields: ['username', 'password'], submitted: true });
    expect(jsRequests).toEqual([{ email: 'user@shop.invalid', password: 'synthetic-password' }]);
  } finally { dom.window.close(); }
});
