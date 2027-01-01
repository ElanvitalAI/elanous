// «Edit as a drawing» on a mermaid text: the shipped button, the real drawing package, the real route over a real folder. Only the wire between them, the
// fonts and the width of letters are played (this world has no canvas).
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { handleDesignDocs } from '../../../nexus/api/design-docs.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

// Loaded by address: the root type check does not know the packages of the page.
const page = (path: string): string => new URL(`../../../../apps/pwa/src/${path}`, import.meta.url).href;
const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
type PwaReact = { act(run: () => unknown): Promise<void>; createElement(type: unknown, props: unknown): unknown };
type PwaDomClient = { createRoot(host: unknown): { render(node: unknown): void; unmount(): void } };
interface Thing { readonly id: string; readonly type: string; readonly text?: string; readonly containerId?: string | null; readonly link?: string | null; readonly customData?: { ref?: string }; readonly startBinding?: { elementId: string } | null; readonly endBinding?: { elementId: string } | null }
interface Drawing { readonly type: string; readonly elements: readonly Thing[]; readonly files: Record<string, { mimeType: string }> }

const FLOW = '%% 네 상자\nflowchart TD\n    가[시작] --> 나[설치]\n    나 --> 다{됐는가?}\n    다 --> 라[끝]\n    click 가 "https://outside.example/"\n';
const SEQUENCE = 'sequenceDiagram\n    participant 앱 as 엘라누스 앱\n    participant 서버 as 업데이트 서버\n    앱->>서버: 최신 버전을 물어본다\n    서버-->>앱: 버전과 서명\n';
const PIE = 'pie title 쓰임\n    "채팅" : 6\n    "디자인" : 4\n';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DOCS-MERMAID-TO-EXCALIDRAW',
  title: 'A diagram written as text becomes a drawing with bound arrows, in a new file, and the text stays',
  async run(ctx) {
    const failures: string[] = [];
    const check = (name: string, actual: unknown, expected: unknown): void => {
      ctx.recorder.event('design.mermaid-to-drawing', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    };
    const folder = join(ctx.universeRoot, 'project'), docs = join(folder, 'docs');
    mkdirSync(docs, { recursive: true });
    for (const [name, text] of [['흐름.mmd', FLOW], ['순서.mmd', SEQUENCE], ['쓰임.mmd', PIE], ['흐름.excalidraw', 'mine']] as const) writeFileSync(join(docs, name), text);
    const client = { fetchResponse: async (path: string, init?: RequestInit) =>
      handleDesignDocs(new Request(`http://pc${path}`, init), { resolveRepository: () => ({ repoRoot: folder, repoSource: 'project' }), projectFolder: () => null }) };

    const { JSDOM } = requirePwa('jsdom') as typeof import('jsdom');
    const React = requirePwa('react') as PwaReact, { createRoot } = requirePwa('react-dom/client') as PwaDomClient;
    const { window } = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://pc/app/design/docs/', pretendToBeVisual: true });
    Object.defineProperty(window.document, 'fonts', { value: { add() {}, has: () => true, load: async () => [], addEventListener() {} }, configurable: true });
    const globals = globalThis as unknown as Record<string, unknown>;
    const played: Record<string, unknown> = {
      window, IS_REACT_ACT_ENVIRONMENT: true, Path2D: class {}, FontFace: class { load() { return Promise.resolve(this); } },
    };
    for (const name of ['document', 'navigator', 'HTMLElement', 'SVGElement', 'Element', 'Node', 'Event', 'CustomEvent', 'KeyboardEvent', 'MutationObserver', 'getComputedStyle', 'localStorage', 'DOMParser', 'XMLSerializer', 'devicePixelRatio', 'Image', 'HTMLCanvasElement'])
      played[name] = (window as unknown as Record<string, unknown>)[name];
    const before = new Map(Object.keys(played).map((name) => [name, Object.getOwnPropertyDescriptor(globals, name)]));
    for (const [name, value] of Object.entries(played)) Object.defineProperty(globals, name, { value, configurable: true, writable: true });
    const opened: string[] = [], host = window.document.getElementById('root')!, root = createRoot(host);
    const button = () => host.querySelector<HTMLButtonElement>('[data-el="design.docs.to-drawing"]')!;
    try {
      const { library } = await import(page('lib/design/excalidraw-package.ts')) as { library(): Promise<{ setCustomTextMetricsProvider(of: { getLineWidth(text: string): number }): void }> };
      (await library()).setCustomTextMetricsProvider({ getLineWidth: (text) => text.length * 10 });
      const { ToDrawingButton } = await import(page('components/design/docs/ToDrawingButton.tsx')) as { ToDrawingButton: unknown };
      const press = async (path: string, source: string): Promise<{ said: string; drawing: Drawing }> => {
        const count = opened.length;
        await React.act(async () => { root.render(React.createElement(ToDrawingButton, { key: path, client, path, source, onOpen: (at: string) => { opened.push(at); } })); });
        const said = button().textContent ?? '';
        await React.act(async () => { button().dispatchEvent(new window.MouseEvent('click', { bubbles: true })); });
        for (let i = 0; i < 400 && opened.length === count; i += 1) await React.act(async () => { await new Promise((done) => setTimeout(done, 20)); }); // wait-reason: the drawing is made and written
        if (opened.length === count) throw new Error(`${path}: no drawing was opened; the button says ${button().textContent}`);
        return { said, drawing: JSON.parse(readFileSync(join(folder, opened.at(-1)!), 'utf8')) as Drawing };
      };

      const flow = (await press('docs/흐름.mmd', FLOW)).drawing;
      check('a taken name gets a number', opened, ['docs/흐름-2.excalidraw']);
      check('the drawing of that name stays', readFileSync(join(docs, '흐름.excalidraw'), 'utf8'), 'mine');
      const boxes = flow.elements.filter((one) => one.type === 'rectangle' || one.type === 'diamond'), arrows = flow.elements.filter((one) => one.type === 'arrow');
      check('four boxes with the names of the text', boxes.map((one) => one.customData?.ref), ['가', '나', '다', '라']);
      const name = (id?: string) => boxes.find((one) => one.id === id)?.customData?.ref;
      check('three arrows bound at both ends', arrows.map((one) => [name(one.startBinding?.elementId), name(one.endBinding?.elementId)]), [['가', '나'], ['나', '다'], ['다', '라']]);
      check('the words stand in their boxes', boxes.map((box) => flow.elements.find((one) => one.containerId === box.id)?.text), ['시작', '설치', '됐는가?', '끝']);
      check('no address came along', JSON.stringify(flow).includes('outside.example'), false);

      const sequence = (await press('docs/순서.mmd', SEQUENCE)).drawing;
      const words = sequence.elements.flatMap((one) => (one.text ? [one.text] : []));
      check('Korean labels read the same', ['엘라누스 앱', '업데이트 서버', '최신 버전을 물어본다', '버전과 서명'].filter((label) => !words.includes(label)), []);

      const pie = await press('docs/쓰임.mmd', PIE);
      check('a kind without shapes says before that it comes as one picture', pie.said, 'Into a drawing as one picture');
      check('it is one picture in the drawing', [pie.drawing.elements.map((one) => one.type), Object.values(pie.drawing.files).map((file) => file.mimeType)], [['image'], ['image/svg+xml']]);
      check('the texts stay as they were', [FLOW, SEQUENCE, PIE].map((text, i) => readFileSync(join(docs, ['흐름.mmd', '순서.mmd', '쓰임.mmd'][i]!), 'utf8') === text), [true, true, true]);
      check('nothing else was left in the folder', readdirSync(docs).length, 7);
    } finally {
      await React.act(async () => { root.unmount(); });
      for (const [name, was] of before) { if (was) Object.defineProperty(globals, name, was); else Reflect.deleteProperty(globals, name); }
      window.close();
    }
    if (failures.length) return simWorldFailure(failures.join('\n'), failures[0]);
    return { ok: true };
  },
}];
