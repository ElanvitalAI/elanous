import type { DesignBoard, DesignFrame, DesignLayer } from './design-model.js';
import { layerLayout, layerPaint } from './layer-style-edit.js';
import { pinsFor, type PlaytestPin, type SeenBox } from './playtest-pins.js';
import type { ScreenBridgeCall } from '../rtcu/mock-screen-verify.js';

const escape = (value: string) => value.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/** A DOM representation of the canvas, with the same layout and paint contracts as the export. */
export function playtestFrameHtml(board: DesignBoard, frame: DesignFrame, requestUrl: string): string {
  let index = 0;
  const render = (layer: DesignLayer): string => {
    const paint = layerPaint(board, layer);
    const layout = layerLayout(layer);
    const target = board.steps.find((s) => s.id === layer.flowTarget)?.frameId;
    const url = new URL(requestUrl);
    if (target) url.searchParams.set('playtest-frame', target);
    const attrs = ` data-playtest-index="${index++}"${layer.dataEl ? ` data-el="${escape(layer.dataEl)}"` : ''}`;
    const tag = layer.kind === 'button' ? (target ? 'a' : 'button') : layer.kind === 'input' ? 'input' : 'div';
    const style = [
      'box-sizing:border-box', `padding:${layout.padding[0]}px ${layout.padding[1]}px`,
      `font-family:${paint.fontFamily}`, `font-size:${paint.fontSize}px`, `font-weight:${paint.fontWeight}`,
      `line-height:${paint.lineHeight}px`, `color:${paint.color}`, paint.fill ? `background:${paint.fill}` : '',
      paint.radius !== null ? `border-radius:${paint.radius}px` : '', layout.height !== null ? `height:${layout.height}px` : '',
      layout.column ? `display:flex;flex-direction:column;align-items:stretch;gap:${layout.gap}px` : '',
      layout.clip ? 'white-space:nowrap;overflow:hidden' : '',
      layer.kind === 'button' ? 'display:flex;align-items:center;justify-content:center;text-decoration:none;border:0;width:100%' : '',
    ].filter(Boolean).join(';');
    const body = layer.children?.length ? layer.children.map(render).join('') : escape(paint.text ?? '');
    const href = tag === 'a' ? ` href="${escape(url.toString())}"` : '';
    return `<${tag}${attrs}${href} style="${escape(style)}">${tag === 'input' ? '' : `${body}</${tag}>`}`;
  };
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escape(frame.title)}</title></head><body data-playtest-frame="${escape(frame.id)}" style="margin:0;width:${frame.width}px;min-height:${frame.height}px">${frame.layers.map(render).join('')}</body></html>`;
}

interface BrowserBox extends SeenBox { index: number }
interface BrowserView { frameId: string; url: string; boxes: BrowserBox[] }

// Stringified into the browser; returns only measured facts and the loaded frame identity.
function capturePlaytestView() {
  const boxes = Array.from(document.querySelectorAll<HTMLElement>('[data-playtest-index]')).map((el) => {
    const rect = el.getBoundingClientRect();
    return { index: Number(el.dataset.playtestIndex), dataEl: el.getAttribute('data-el'), tag: el.tagName.toLowerCase(),
      w: rect.width, h: rect.height, textW: el.children.length ? rect.width : el.scrollWidth, textH: el.children.length ? rect.height : el.scrollHeight };
  });
  return JSON.stringify({ frameId: document.body.getAttribute('data-playtest-frame'), url: location.href, boxes });
}

function validView(value: unknown): value is BrowserView {
  if (!value || typeof value !== 'object') return false;
  const view = value as BrowserView;
  return typeof view.frameId === 'string' && typeof view.url === 'string' && Array.isArray(view.boxes) && view.boxes.every((b) =>
    b && Number.isSafeInteger(b.index) && (b.dataEl === null || typeof b.dataEl === 'string') && typeof b.tag === 'string'
    && [b.w, b.h, b.textW, b.textH].every((n) => typeof n === 'number' && Number.isFinite(n) && n >= 0));
}

/** Walk each declared screen through the desktop bridge; refuse incomplete observations. */
export async function walkPlaytest(board: DesignBoard, requestUrl: string, call: ScreenBridgeCall, at: string): Promise<Map<string, PlaytestPin[]>> {
  const base = new URL(requestUrl);
  if (base.protocol !== 'http:' && base.protocol !== 'https:') throw new Error('Browser preview address unavailable.');
  const result = new Map<string, PlaytestPin[]>();
  const must = async (tool: Parameters<ScreenBridgeCall>[0], args: Record<string, unknown>) => {
    const reply = await call(tool, args);
    if (reply.ok !== true) throw new Error(String(reply.error ?? reply.code ?? 'Browser unavailable.'));
    return reply;
  };
  const read = async (): Promise<BrowserView> => {
    const reply = await must('desktop_browser_evaluate', { expression: `(${capturePlaytestView.toString()})()` });
    if (reply.truncated === true || typeof reply.value !== 'string') throw new Error('Browser measurement unavailable.');
    let parsed: unknown;
    try { parsed = JSON.parse(reply.value); } catch { throw new Error('Browser measurement invalid.'); }
    if (!validView(parsed)) throw new Error('Browser measurement invalid.');
    return parsed;
  };
  for (const step of board.steps) {
    if (!step.frameId) throw new Error(`Step ${step.id} has no screen.`);
    const frame = board.frames.find((f) => f.id === step.frameId);
    if (!frame) throw new Error(`Step ${step.id} has no screen.`);
    const url = new URL(base); url.searchParams.set('playtest-frame', frame.id);
    await must('desktop_browser_open', { url: url.toString() });
    const view = await read();
    if (view.frameId !== frame.id || view.url !== url.toString()) throw new Error('Browser opened an unexpected screen.');
    const pins = pinsFor(board, frame.id, view.boxes, [], at).map((pin) => ({ ...pin, step: step.id }));
    const next = step.nextStepIds.map((id) => board.steps.find((s) => s.id === id)?.frameId);
    if (next.some((id) => !id)) throw new Error(`Step ${step.id} has an incomplete next screen.`);
    if (next.length) {
      const buttons = view.boxes.filter((box) => box.tag === 'button' || box.tag === 'a');
      if (buttons.length !== 1) throw new Error(`Step ${step.id} needs exactly one button to walk.`);
      const button = buttons[0]!;
      await must('desktop_browser_click', { selector: `[data-playtest-index="${button.index}"]` });
      const after = await read();
      const afterUrl = new URL(after.url);
      if (afterUrl.origin !== base.origin || afterUrl.pathname !== base.pathname || afterUrl.searchParams.get('playtest-frame') !== after.frameId)
        throw new Error('Browser left the prototype.');
      pins.push(...pinsFor(board, frame.id, [button], [{ stepId: step.id, to: after.frameId }], at).filter((p) => p.rule === 'dead-button'));
    }
    result.set(frame.id, [...(result.get(frame.id) ?? []), ...pins]);
  }
  return result;
}
