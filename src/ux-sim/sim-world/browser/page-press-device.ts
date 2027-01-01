// The mouse of a page that runs in jsdom. A browser marks the events of a real press as trusted; a page script cannot. jsdom has no input
// device, so its own way to send trusted events is used here, in the order of Chromium: down, up, then a click on what both share.
import { createRequire } from 'node:module';
import type { DOMWindow } from 'jsdom';

const jsdom = createRequire(import.meta.resolve('jsdom'));
const { fireAnEvent } = jsdom('./jsdom/living/helpers/events.js') as { fireAnEvent(name: string, target: unknown, kind: unknown, init: object): boolean };
const MouseEvents = jsdom('./jsdom/living/generated/MouseEvent.js') as unknown;
const { implForWrapper } = jsdom('./jsdom/living/generated/utils.js') as { implForWrapper(node: unknown): unknown };

/** Give it each `Input.dispatchMouseEvent` of the page. `hit`: what lies at a point. */
export function pageMouse(hit: (x: number, y: number) => Element | null): (params: Record<string, unknown>) => void {
  let down: Element | null = null;
  return ({ type, x, y }) => {
    if (type !== 'mousePressed' && type !== 'mouseReleased') return;
    const at = hit(Number(x), Number(y));
    const fire = (name: string, target: Element | null) => {
      if (target?.isConnected) fireAnEvent(name, implForWrapper(target), MouseEvents, { bubbles: true, cancelable: true, composed: true, clientX: Number(x), clientY: Number(y) });
    };
    if (type === 'mousePressed') { down = at; fire('mousedown', at); return; }
    fire('mouseup', at);
    let shared = down;
    while (shared && !shared.contains(at)) shared = shared.parentElement;
    fire('click', shared);
  };
}

/** A small page with one thing to press, as the approval road sees it. */
export function pageDevice(window: DOMWindow, target: string, refers = false): (method: string, params?: Record<string, unknown>) => Promise<Record<string, unknown>> {
  const find = () => window.document.querySelector(target);
  window.document.elementFromPoint = find;
  window.HTMLElement.prototype.scrollIntoView = () => {};
  const mouse = pageMouse(find);
  return async (method, params = {}) => {
    if (method === 'Input.dispatchMouseEvent') { mouse(params); return {}; }
    const expression = String(params.expression);
    return { result: { value: refers ? window.eval(`((__elanousRefElement) => (${expression}))(document.querySelector(${JSON.stringify(target)}))`) : window.eval(expression) } };
  };
}
