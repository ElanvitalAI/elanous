import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { initialStudioState, studioReducer } from '../../../../apps/desktop/src/booth-studio/booth-model.js';
import { applyPhotoEditorPicture, createPhotoEditor, handlePhotoEditorStepsEvent, mountPhotoEditor, photoEditorFileName,
  renderPhotoEditor } from '../../../../apps/desktop/src/booth-studio/photo-editor-panel.js';
import { toolSteps } from '../../../../apps/desktop/src/booth-studio/photo-editor-tools.js';
import type { PhotoStep } from '../../../../apps/desktop/src/booth-studio/photo-render.js';
import fixture from '../../../../apps/desktop/src/booth-studio/fixtures/golden-v1/MANIFEST.json';
import type { SimWorldScenario } from '../types.js';

type Check = (name: string, actual: unknown, expected: unknown) => void;
const source = fixture.files[0]!;
const original = { width: source.width, height: source.height };
const facts = { original, panel: { width: 2.9, height: 2.5 }, assets: { a3: { width: 200, height: 100 } } };
const proposal: PhotoStep[] = [
  { id: 'layer.removeBackground' },
  { id: 'image.canvasSize', params: { width: 1080, height: 1080, extensionColor: 'white' } },
  { id: 'file.placeEmbedded', params: { path: 'asset:a3', scale: 20, center: [1060, 1070] } },
];
const originalAsset = { id: 'a1', name: source.file, widthPx: source.width, heightPx: source.height };

function booth() {
  const state = studioReducer(initialStudioState(), { type: 'add-asset', asset: originalAsset });
  return studioReducer(state, { type: 'assign', panelId: 'back', assetId: originalAsset.id });
}

function canvasBoundary(calls: unknown[], filters?: string[]) {
  return {
    filter: '', fillStyle: '', font: '', textAlign: '',
    save() {}, restore() {}, translate() {}, rotate() {}, scale() {},
    drawImage(...args: unknown[]) {
      calls.push(['drawImage', ...args]);
      if (this.filter && this.filter !== 'none') filters?.push(this.filter);
    },
    fillRect(...args: unknown[]) { calls.push(['fillRect', this.fillStyle, ...args]); },
    fillText() {}, measureText() { return { width: 0 }; },
    getImageData() { return { data: new Uint8ClampedArray([240, 240, 240, 255]) }; },
    putImageData(pixels: { data: Uint8ClampedArray }) { calls.push(['alpha', pixels.data[3]]); },
  };
}

const scenes: Array<{ id: string; title: string; check: (check: Check) => Promise<void> }> = [
  {
    id: 'BOOTH-PHOTO-EDITOR-PANEL', title: 'Preview, edit history and panel assignment',
    async check(check) {
      const editor = createPhotoEditor(source.file, facts);
      editor.use({ kind: 'background', mode: 'remove' });
      editor.use({ kind: 'size', preset: 'square', background: 'white' });
      const logoTool = { kind: 'logo', asset: 'a3', position: 'bottomRight', scale: 20 } as const;
      check('logo tool command at output size', toolSteps(logoTool, { ...facts, image: { width: 1080, height: 1080 } }), [
        { id: 'file.placeEmbedded', params: { path: 'asset:a3', scale: 20, center: [1036, 1046] } },
      ]);
      editor.use(logoTool);
      const plan = editor.plan();
      check('plan dimensions', [plan.outW, plan.outH], [1080, 1080]);
      editor.undo();
      check('undo removes logo placement', editor.plan().ops.map(op => op.kind), ['background', 'copy', 'copy']);
      editor.redo();
      check('redo restores logo placement', editor.plan().ops.at(-1)?.kind, 'place');
      const calls: unknown[] = [];
      const sources = {
        original: source.file, assets: { a3: 'logo' },
        createSurface: (width: number, height: number) => ({ image: `canvas:${width}x${height}`, ctx: canvasBoundary(calls) }),
      };
      const preview = await renderPhotoEditor(sources, editor.plan(), true);
      check('preview size', [preview.report.outW, preview.report.outH], [640, 640]);
      const full = await renderPhotoEditor(sources, editor.plan());
      check('successful canvas output', full.report.ok, true);
      check('canvas removes background, fills white and draws the placed logo', [
        calls.some(call => JSON.stringify(call) === JSON.stringify(['alpha', 0])),
        calls.some(call => JSON.stringify(call) === JSON.stringify(['fillRect', '#ffffff', 0, 0, 1080, 1080])),
        calls.some(call => JSON.stringify(call) === JSON.stringify(['drawImage', 'logo', 0, 0, 200, 100, 1016, 1036, 40, 20])),
      ], [true, true, true]);
      let state = booth();
      const applied = await applyPhotoEditorPicture(full, photoEditorFileName(source.file), {
        async add({ report }, name) {
          state = studioReducer(state, { type: 'add-asset', asset: { id: 'a2', name, widthPx: report.outW, heightPx: report.outH } });
          return 'a2';
        },
        assign(assetId) { state = studioReducer(state, { type: 'assign', panelId: 'back', assetId }); },
      });
      check('panel and asset list', [applied, state.panels.back?.assetId, state.assets], [true, 'a2', [
        { id: 'a1', name: '01-reception-counter.jpg', widthPx: 1024, heightPx: 1024 },
        { id: 'a2', name: '01-reception-counter-edited.png', widthPx: 1080, heightPx: 1080 },
      ]]);
    },
  },
  {
    id: 'BOOTH-PHOTO-EDITOR-PANEL-EDGES', title: 'Missing and refused bridge, skipped engine, Esc and slider coalescing',
    async check(check) {
      const dom = new JSDOM('<dialog open></dialog>');
      try {
        const { document } = dom.window;
        const dialog = document.querySelector('dialog')!;
        const image = document.createElement('canvas');
        image.width = 1024;
        image.height = 1024;
        const drawnFilters: string[] = [];
        dom.window.HTMLCanvasElement.prototype.getContext = (() => canvasBoundary([], drawnFilters)) as never;
        let state = booth();
        const options = {
          name: source.file, original: image, panel: { width: 12, height: 3 }, assets: [], locale: 'en' as const,
          async apply() {
            state = studioReducer(state, { type: 'clear-panel', panelId: 'back' });
            return true;
          },
          save() {},
        };
        const editor = mountPhotoEditor(dialog, options);
        check('instruction hidden and hint shown', [
          dialog.querySelector('textarea')?.closest('fieldset')?.hidden, dialog.textContent?.includes('Editing with words is unavailable in this window.'),
        ], [true, true]);
        check('oversized panel option discloses stored dimensions',
          dialog.querySelector('option[value="panelPixels"]')?.textContent, '12 × 3 m panel · reduced to 8192 × 2048 px');
        const slider = dialog.querySelectorAll<HTMLInputElement>('input[type="range"]')[1]!;
        for (const value of [2, 4, 6, 8, 10]) {
          slider.value = String(value);
          slider.dispatchEvent(new dom.window.Event('input'));
        }
        check('one history step', editor.steps, [{ id: 'image.adjustments.brightnessContrast', params: { brightness: 10 } }]);
        const click = (label: string) => [...dialog.querySelectorAll('button')].find(button => button.textContent === label)!.click();
        const settlePreview = () => new Promise(resolve => setTimeout(resolve, 0));
        const sliderState = () => [slider.value, slider.parentElement?.querySelector('output')?.value, [...drawnFilters]];
        await settlePreview();
        check('brightness change draws preview', sliderState(), ['10', '10', ['brightness(110%) contrast(100%)']]);
        drawnFilters.length = 0;
        click('Undo');
        await settlePreview();
        check('undo restores brightness control and preview', sliderState(), ['0', '0', []]);
        click('Redo');
        await settlePreview();
        check('redo restores brightness control and preview', sliderState(), ['10', '10', ['brightness(110%) contrast(100%)']]);

        editor.receive(handlePhotoEditorStepsEvent({ type: 'booth.photo-editor.steps', steps: [{ id: 'select.subject' }] }));
        // Another tool event refreshes the real history rows after the synthetic acceptance.
        editor.accept();
        slider.dispatchEvent(new dom.window.Event('input'));
        await new Promise(resolve => setTimeout(resolve, 0));
        check('engine skip shown', dialog.querySelector('li.hint span')?.textContent, 'Needs PhotoCraft engine — skipped');
        check('native Esc cancellation allowed', dialog.dispatchEvent(new dom.window.Event('cancel', { cancelable: true })), true);
        check('panel still holds original', state.panels.back?.assetId, 'a1');

        for (const locale of ['en', 'ko'] as const) {
          mountPhotoEditor(dialog, { ...options, locale, bridge: async () => { throw new Error('offline'); } });
          dialog.querySelector('textarea')!.value = 'Make it brighter';
          const ask = [...dialog.querySelectorAll('button')].find(button => button.textContent === (locale === 'en' ? 'Preview steps' : '단계 미리보기'))!;
          ask.click();
          await new Promise(resolve => setTimeout(resolve, 0));
          check(`${locale} failure line`, dialog.querySelector('[role="status"]')?.textContent,
            locale === 'en' ? 'Photo editor request failed · offline' : '포토 에디터 요청 실패 · offline');
        }
      } finally {
        dom.window.close();
      }
    },
  },
  {
    id: 'BOOTH-PHOTO-EDITOR-PANEL-EVENT', title: 'Synthetic role steps and explicit confirmation',
    async check(check) {
      const dom = new JSDOM('<dialog open></dialog>');
      try {
        const result = handlePhotoEditorStepsEvent({ type: 'booth.photo-editor.steps', steps: proposal });
        check('event accepted', result.ok, true);
        const { document } = dom.window;
        const dialog = document.querySelector('dialog')!;
        const image = document.createElement('canvas');
        image.width = 1024; image.height = 1024;
        const logo = document.createElement('canvas');
        logo.width = 200; logo.height = 100;
        dom.window.HTMLCanvasElement.prototype.getContext = (() => canvasBoundary([])) as never;
        const editor = mountPhotoEditor(dialog, {
          name: source.file, original: image, panel: facts.panel, assets: [{ id: 'a3', name: 'NURION', image: logo }],
          locale: 'en', bridge: async () => result, async apply() { return false; }, save() {},
        });
        dialog.querySelector('textarea')!.value = 'Use a white square and place the logo';
        const click = (label: string) => [...dialog.querySelectorAll('button')].find(button => button.textContent === label)!.click();
        click('Preview steps');
        await new Promise(resolve => setTimeout(resolve, 0));
        check('visible proposal', [...dialog.querySelectorAll('li')].map(row => row.textContent), [
          'layer.removeBackground {}',
          'image.canvasSize {"width":1080,"height":1080,"extensionColor":"white"}',
          'file.placeEmbedded {"path":"asset:a3","scale":20,"center":[1060,1070]}',
        ]);
        check('history unchanged before Apply', editor.steps.length, 0);
        click('Apply');
        const plan = editor.plan();
        check('accepted steps and planned output', [editor.pending.length, editor.steps.length, plan.outW, plan.outH], [0, 3, 1080, 1080]);
      } finally {
        dom.window.close();
      }
    },
  },
];

export const simWorldScenarios: readonly SimWorldScenario[] = scenes.map(scene => ({
  id: scene.id, title: scene.title,
  async run(ctx) {
    const failures: string[] = [];
    await scene.check((name, actual, expected) => {
      ctx.recorder.event('desktop.check', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    });
    if (scene === scenes[0]) {
      const fixtureBytes = readFileSync(new URL(`../../../../apps/desktop/src/booth-studio/fixtures/golden-v1/${source.file}`, import.meta.url));
      const bytes = fixtureBytes.length;
      ctx.recorder.event('desktop.check', { name: 'fixture size', actual: bytes, expected: 88682 });
      if (bytes !== 88682) failures.push(`Fixture byte count: ${bytes}`);
    }
    return failures.length ? { ok: false, diff: failures.join('\n') } : { ok: true };
  },
}));
