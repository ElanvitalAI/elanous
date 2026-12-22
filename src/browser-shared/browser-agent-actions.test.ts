// DESKTOP-BROWSER-AGENT-TOOLS — agent actions over a fake CDP. Expected values are literals (rule 11).
import { describe, expect, test } from 'bun:test';
import {
  appendToChatInputScript,
  BrowserActionError,
  clickAction,
  evaluateAction,
  pickAttachmentText,
  screenshotAction,
  snapshotAction,
  typeAction,
  type Cdp,
} from './browser-agent-actions';

type Call = { method: string; params?: Record<string, unknown> };

function fakeCdp(answer: (call: Call) => Record<string, unknown>): { cdp: Cdp; calls: Call[] } {
  const calls: Call[] = [];
  const cdp: Cdp = async (method, params) => { calls.push({ method, params }); return answer({ method, params }); };
  return { cdp, calls };
}

const element = (over: Record<string, unknown> = {}) => ({ result: { value: { x: 100, y: 50, w: 80, h: 20, tag: 'button', type: '', editable: false, ...over } } });
// 출처: #42272 — fixture value for this test only (the shipped numbers live in graphs/policies/desktop-browser.yaml)
const LIMITS = { actionTimeoutMs: 1000, snapshotMaxLines: 400, snapshotLineChars: 160, evaluateMaxChars: 20 };

describe('click', () => {
  test('presses and releases the left button at the element center', async () => {
    const { cdp, calls } = fakeCdp((c) => (c.method === 'Runtime.evaluate' ? element({ kind: 'navigation' }) : {}));
    expect(await clickAction(cdp, { selector: 'button.go' }, LIMITS)).toEqual({ clicked: 'button.go', x: 100, y: 50 });
    const mouse = calls.filter((c) => c.method === 'Input.dispatchMouseEvent').map((c) => c.params?.type);
    expect(mouse).toEqual(['mouseMoved', 'mousePressed', 'mouseReleased']);
    expect(calls[0]?.params?.expression).toContain('document.querySelector("button.go")');
  });

  test('waits for a late element, then gives up with not-found', async () => {
    let clock = 0;
    const { cdp } = fakeCdp(() => ({ result: { value: null } }));
    const err = await clickAction(cdp, { selector: '#missing' }, { actionTimeoutMs: 300 }, async (ms) => { clock += ms; }, () => clock).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(BrowserActionError);
    expect((err as BrowserActionError).code).toBe('not-found');
    expect(clock).toBe(300);
  });

  test('an empty selector is a bad request', async () => {
    const { cdp } = fakeCdp(() => ({}));
    const err = await clickAction(cdp, { selector: '' }, LIMITS).catch((e: unknown) => e);
    expect((err as BrowserActionError).code).toBe('bad-request');
  });
});

describe('type', () => {
  test('focuses the field and inserts text without submitting', async () => {
    const { cdp, calls } = fakeCdp((c) => (c.method === 'Runtime.evaluate' && String(c.params?.expression).includes('scrollIntoView') ? element({ tag: 'input', type: 'text', editable: true }) : { result: { value: true } }));
    expect(await typeAction(cdp, { selector: 'input[name=q]', text: 'hello' }, LIMITS)).toEqual({ typed: 5, into: 'input[name=q]', submitted: false });
    expect(calls.find((c) => c.method === 'Input.insertText')?.params).toEqual({ text: 'hello' });
    expect(calls.filter((c) => c.method === 'Input.dispatchKeyEvent').map((c) => c.params?.type)).toEqual([]);
  });

  test('a password field is refused before anything is typed', async () => {
    const { cdp, calls } = fakeCdp(() => element({ tag: 'input', type: 'password', editable: true }));
    const err = await typeAction(cdp, { selector: '#pw', text: 'secret' }, LIMITS).catch((e: unknown) => e);
    expect((err as BrowserActionError).code).toBe('refused');
    expect(calls.some((c) => c.method === 'Input.insertText')).toBe(false);
  });

  test('a non-text element is a bad request', async () => {
    const { cdp } = fakeCdp(() => element());
    const err = await typeAction(cdp, { selector: 'button', text: 'x' }, LIMITS).catch((e: unknown) => e);
    expect((err as BrowserActionError).code).toBe('bad-request');
  });
});

describe('evaluate', () => {
  test('asks V8 for a side-effect-free run and returns JSON', async () => {
    const { cdp, calls } = fakeCdp(() => ({ result: { type: 'string', value: 'Example Domain' } }));
    expect(await evaluateAction(cdp, { expression: 'document.title' }, LIMITS)).toEqual({ value: '"Example Domain"', truncated: false });
    expect(calls[0]?.params?.throwOnSideEffect).toBe(true);
  });
  test('a side effect comes back as refused', async () => {
    const { cdp } = fakeCdp(() => ({ exceptionDetails: { text: 'Uncaught', exception: { description: 'EvalError: Possible side-effect in debug-evaluate' } } }));
    const err = await evaluateAction(cdp, { expression: 'document.body.remove()' }, LIMITS).catch((e: unknown) => e);
    expect((err as BrowserActionError).code).toBe('refused');
  });
  test('password fields are not readable', async () => {
    const { cdp, calls } = fakeCdp(() => ({}));
    const err = await evaluateAction(cdp, { expression: 'document.querySelector("input[type=password]").value' }, LIMITS).catch((e: unknown) => e);
    expect((err as BrowserActionError).code).toBe('refused');
    expect(calls.length).toBe(0);
  });
  test('long values are cut at the policy limit', async () => {
    const { cdp } = fakeCdp(() => ({ result: { type: 'string', value: 'abcdefghijklmnopqrstuvwxyz' } }));
    expect(await evaluateAction(cdp, { expression: 'x' }, LIMITS)).toEqual({ value: '"abcdefghijklmnopqrs', truncated: true });
  });
});

describe('snapshot', () => {
  test('a scoped read preserves handoff cancellation while resolving its selector', async () => {
    const { cdp, calls } = fakeCdp(({ method }) => {
      if (method === 'DOM.getDocument') return { root: { nodeId: 1 } };
      throw new BrowserActionError('handed-off', 'The person took over');
    });
    await expect(snapshotAction(cdp, LIMITS, { selector: 'main' })).rejects.toMatchObject({ code: 'handed-off' });
    expect(calls.map(call => call.method)).toEqual(['DOM.getDocument', 'DOM.querySelector']);
  });
  test('indented role "name" lines, ignored and generic nodes skipped, no values', async () => {
    const nodes = [
      { nodeId: '1', role: { value: 'RootWebArea' }, name: { value: 'Example' }, childIds: ['2', '3'] },
      { nodeId: '2', parentId: '1', role: { value: 'generic' }, childIds: ['4'] },
      { nodeId: '3', parentId: '1', role: { value: 'link' }, name: { value: 'More  info' }, childIds: [] },
      { nodeId: '4', parentId: '2', role: { value: 'textbox' }, name: { value: 'Search' }, properties: [{ name: 'focused', value: { value: true } }], value: { value: 'typed secret' }, childIds: ['6'] },
      { nodeId: '6', parentId: '4', role: { value: 'StaticText' }, name: { value: 'typed secret' } },
      { nodeId: '5', parentId: '1', ignored: true, role: { value: 'button' }, name: { value: 'hidden' } },
    ];
    const { cdp } = fakeCdp(() => ({ nodes }));
    const out = await snapshotAction(cdp, LIMITS);
    expect(out.snapshot).toBe('RootWebArea "Example"\n  textbox "Search" [focused]\n  link "More info"');
    expect(out.snapshot).not.toContain('typed secret');
    expect(out.truncated).toBe(false);
  });
  test('stops at the line limit', async () => {
    const nodes = [{ nodeId: '1', role: { value: 'list' }, childIds: ['2', '3', '4'] },
      ...['2', '3', '4'].map((id) => ({ nodeId: id, parentId: '1', role: { value: 'listitem' }, name: { value: `item ${id}` } }))];
    const { cdp } = fakeCdp(() => ({ nodes }));
    const out = await snapshotAction(cdp, { snapshotMaxLines: 2, snapshotLineChars: 160 });
    expect(out.lines).toBe(2);
    expect(out.truncated).toBe(true);
  });
});

describe('screenshot', () => {
  test('returns the PNG as an image result', async () => {
    const { cdp } = fakeCdp(() => ({ data: 'iVBORw0KGgo=' }));
    expect(await screenshotAction(cdp)).toEqual({ mediaType: 'image/png', dataB64: 'iVBORw0KGgo=' });
  });
});

describe('element pick attachment', () => {
  test('text for the chat input carries selector, box, screenshot path and the HTML', () => {
    const text = pickAttachmentText({
      selector: 'button.primary', outerHTML: '<button class="primary">Buy</button>', rect: { x: 10.4, y: 20.6, width: 80, height: 32 },
      text: 'Buy', url: 'https://shop.test/', title: 'Shop', screenshotPath: '/tmp/pick.png',
    });
    expect(text).toBe('[Picked element] https://shop.test/\nselector: button.primary\nbox: 10,21 80×32\ntext: Buy\nscreenshot: /tmp/pick.png\n```html\n<button class="primary">Buy</button>\n```\n');
  });
  test('chat-input script uses the native value setter and an input event (React-controlled textarea)', () => {
    const script = appendToChatInputScript('hi "there"');
    expect(script).toContain("HTMLTextAreaElement.prototype, 'value'");
    expect(script).toContain("new Event('input', { bubbles: true })");
    expect(script).toContain('"hi \\"there\\""');
  });
});

test('preview refuses a field that becomes a password before typing', async () => {
  let evaluations = 0;
  const { cdp, calls } = fakeCdp((c) => {
    if (c.method === 'Runtime.evaluate' && String(c.params?.expression).includes('scrollIntoView')) {
      evaluations++;
      return element({ type: evaluations === 1 ? 'text' : 'password', editable: true, same: true });
    }
    return { result: { value: true } };
  });
  const error = await typeAction(cdp, { selector: '#field', text: 'private' }, {
    ...LIMITS, preview: async () => true,
  }).catch((e: unknown) => e);
  expect((error as BrowserActionError).code).toBe('refused');
  expect(calls.some((c) => c.method === 'Input.insertText')).toBe(false);
});
