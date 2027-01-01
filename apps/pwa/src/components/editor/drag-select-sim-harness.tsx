// The real React Flow pane handles pointer events; jsdom supplies the outside layout device.
import { JSDOM } from 'jsdom';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { GraphCanvasEditor, type GraphCanvasContext } from './GraphCanvasEditor';
import { GraphWizardChat } from './GraphWizardChat';
import { useWizardCanvas } from './use-wizard-canvas';
import { addNode, emptyGraph } from './graph-canvas-model';

export async function runSelectionHarness() {
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/', pretendToBeVisual: true });
  const win = dom.window;
  const originals = Object.getOwnPropertyDescriptors(globalThis);
  const globals: Record<string, unknown> = { window: win, document: win.document, navigator: win.navigator, Element: win.Element, HTMLElement: win.HTMLElement, SVGElement: win.SVGElement, Node: win.Node, IS_REACT_ACT_ENVIRONMENT: true, requestAnimationFrame: win.requestAnimationFrame.bind(win), cancelAnimationFrame: win.cancelAnimationFrame.bind(win) };
  for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  Object.defineProperties(win.HTMLElement.prototype, {
    offsetWidth: { configurable: true, get() { return this.classList.contains('react-flow__node') ? 180 : 1000; } },
    offsetHeight: { configurable: true, get() { return this.classList.contains('react-flow__node') ? 72 : 600; } },
    clientWidth: { configurable: true, get() { return this.offsetWidth; } },
    clientHeight: { configurable: true, get() { return this.offsetHeight; } },
  });
  win.HTMLElement.prototype.getBoundingClientRect = function () { return { x: 0, y: 0, top: 0, left: 0, right: 1000, bottom: 600, width: 1000, height: 600, toJSON() {} }; };
  class ResizeObserverStub {
    constructor(private callback: ResizeObserverCallback) {}
    observe(target: Element) { setTimeout(() => this.callback([{ target, contentRect: { width: 1000, height: 600 } } as ResizeObserverEntry], this), 0); }
    unobserve() {} disconnect() {}
  }
  Object.defineProperty(globalThis, 'ResizeObserver', { configurable: true, writable: true, value: ResizeObserverStub });
  Object.defineProperty(win, 'DOMMatrixReadOnly', { configurable: true, value: class { m22 = 1; } });
  win.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} } as unknown as MediaQueryList);
  let graph = emptyGraph('scene');
  for (const [id, x] of [['inside-a', 100], ['inside-b', 350], ['outside', 700]] as const) graph = addNode(graph, { kind: 'agent', id, x, y: 100 }).graph;
  let context: GraphCanvasContext | null = null;
  function App() {
    const wizard = useWizardCanvas(50);
    return <><GraphCanvasEditor initialGraph={graph} palette={[]} client={null} onChange={(value) => { context = value; wizard.onChange(value); }} />
      <GraphWizardChat client={{ graphWizard: async () => ({ ok: false, issues: [] }) } as never} current={wizard.current} laid={wizard.laid} onApply={wizard.apply} onRestore={wizard.restore} /></>;
  }
  const root = createRoot(win.document.getElementById('root')!);
  try {
    await act(async () => { root.render(<App />); });
    // Allow the initial React Flow layout and viewport animation to settle before reading its transform.
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 650)); });
    const before = JSON.stringify(context!.graph.nodes);
    const pane = win.document.querySelector('.react-flow__pane');
    if (!pane) throw Error('React Flow pane missing');
    const pointer = (type: string, x: number, y: number) => {
      const event = new win.MouseEvent(type, { bubbles: true, button: 0, clientX: x, clientY: y });
      Object.defineProperties(event, { isPrimary: { value: true }, pointerId: { value: 1 } });
      pane.dispatchEvent(event);
    };
    const transform = (win.document.querySelector('.react-flow__viewport') as HTMLElement).style.transform;
    const match = /translate\(([-\d.]+)px,\s*([-\d.]+)px\) scale\(([-\d.]+)\)/.exec(transform);
    if (!match) throw Error(`Invalid viewport transform: ${transform}`);
    const [, tx, ty, zoom] = match.map(Number);
    const x = (value: number) => tx! + value * zoom!;
    const y = (value: number) => ty! + value * zoom!;
    await act(async () => { pointer('pointerdown', x(30), y(30)); pointer('pointermove', x(230), y(265)); });
    await act(async () => { pointer('pointerup', x(230), y(265)); });
    const selected = context!.selectedNodeIds;
    const chip = win.document.querySelector('[data-testid="active-scope-chip"]')?.textContent ?? '';
    const after = JSON.stringify(context!.graph.nodes);
    const snapshot = () => structuredClone(context!.graph);
    const initial = snapshot();
    const click = async (label: string) => {
      const button = [...win.document.querySelectorAll('button')].find(element => element.textContent === label);
      if (!button || button.disabled) throw Error(`Missing or disabled button: ${label}`);
      await act(async () => { button.click(); });
    };
    const selectedBox = win.document.querySelector('.react-flow__nodesselection-rect');
    if (!selectedBox) throw Error('Selection drag box missing');
    const mouse = (target: EventTarget, type: string, px: number, py: number, buttons: number) => target.dispatchEvent(new win.MouseEvent(type, { bubbles: true, button: 0, buttons, clientX: px, clientY: py, view: win as unknown as Window }));
    // Allow the selection rectangle's animation frame to settle before dragging it.
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
    await act(async () => { mouse(selectedBox, 'mousedown', x(80), y(100), 1); mouse(win, 'mousemove', x(90), y(105), 1); mouse(win, 'mousemove', x(120), y(130), 1); });
    await act(async () => { mouse(win, 'mouseup', x(120), y(130), 0); });
    const moved = snapshot(); await click('Undo canvas action'); const moveUndone = snapshot();
    await click('Copy selection'); const copied = snapshot(); await click('Undo canvas action'); const copyUndone = snapshot();
    const input = win.document.querySelector('input[aria-label="Unit name"]') as HTMLInputElement;
    if (!input) throw Error('Unit name input missing');
    await act(async () => { Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, 'value')!.set!.call(input, 'Unit'); input.dispatchEvent(new win.Event('input', { bubbles: true })); });
    await click('Group selection'); const grouped = snapshot(); await click('Undo canvas action'); const groupUndone = snapshot();
    await click('Delete selection'); const deleted = snapshot(); await click('Undo canvas action'); const deleteUndone = snapshot();
    return { selected, chip, before, after, initial, moved, moveUndone, copied, copyUndone, grouped, groupUndone, deleted, deleteUndone };
  } finally {
    await act(async () => root.unmount());
    // Allow pending canvas animations and timers to drain before restoring the jsdom globals.
    await new Promise(resolve => setTimeout(resolve, 850));
    dom.window.close();
    for (const key of [...Object.keys(globals), 'ResizeObserver']) { const previous = originals[key]; if (previous) Object.defineProperty(globalThis, key, previous); else Reflect.deleteProperty(globalThis, key); }
  }
}
