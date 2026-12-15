import type { SimWorldScenario } from '../types.js';
import type { ImageReply, PanelImageBridge } from '../../../kit/atelier-image/contract.js';
import { boothScene, boothStudioPolicy, initialStudioState, studioReducer } from '../../../../apps/desktop/src/booth-studio/booth-model.js';
import { defaultBrandKit } from '../../../../apps/desktop/src/booth-studio/brand-kit.js';
import { initialPropState, handlePropEvent } from '../../../../apps/desktop/src/booth-studio/gen3d-props.js';
import { createPanelBgGenerate } from '../../../../apps/desktop/src/booth-studio/panel-bg-generate.js';
import { backgroundStatusKey, generatePanelBackground, previewSize, printFormat } from '../../../../apps/desktop/src/booth-studio/panel-graphic.js';
import { createStudioCommandApply } from '../../../../apps/desktop/src/booth-studio/studio-command-apply.js';

export const pngBytes = new Uint8Array(Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGPQLNj/HwAEdgJYBOGPbwAAAABJRU5ErkJggg==',
  'base64',
));

export function makeApplyHarness(bridge: PanelImageBridge | undefined) {
  const policy = boothStudioPolicy();
  let state = initialStudioState(policy);
  const panel = boothScene(state.dims, policy).panels.find(item => item.id === 'back')!;
  const panelSize = previewSize(printFormat(panel.size).sheetMm);
  let props = initialPropState();
  const notices: Array<{ level: 'info' | 'error'; key: string }> = [];
  const drawnImages: unknown[] = [];
  const fontProbe = { available: () => true, supportsHangul: () => true };
  const measure = (text: string, font: string) => Array.from(text).length * Number(font.match(/(\d+)px/u)?.[1]);
  const context = {
    font: '',
    fillStyle: '',
    globalAlpha: 1,
    textAlign: 'center',
    textBaseline: 'middle',
    scale() {},
    translate() {},
    fillRect() {},
    createLinearGradient: () => ({ addColorStop() {} }),
    drawImage(image: unknown) { drawnImages.push(image); },
    fillText() {},
  };
  const apply = createStudioCommandApply({
    policy,
    state: () => state,
    props: () => props,
    dispatch: action => { state = studioReducer(state, action, policy); },
    propAction: action => {
      const result = handlePropEvent({ type: 'booth.prop.requested', action }, props, state.dims);
      props = result.state;
      return result;
    },
    parseProp: async () => ({}),
    measureProp: () => ({ bounds: { min: [0, 0, 0], max: [1, 1, 1] }, faces: 1 }),
    attachProp() {},
    disposeProp() {},
    async addPictures(files) {
      const file = files[0]!;
      const id = `panel-${state.assets.length + 1}`;
      state = studioReducer(state, { type: 'add-asset', asset: { id, name: file.name, widthPx: panelSize[0], heightPx: panelSize[1] } }, policy);
      return [id];
    },
    brand: () => ({ kit: defaultBrandKit(), logo: null, fontProbe }),
    measure,
    canvas: () => ({ width: 0, height: 0, getContext: () => context }) as unknown as HTMLCanvasElement,
    canvasBlob: async () => new Blob([pngBytes], { type: 'image/png' }),
    decodeImage: async blob => ({ naturalWidth: 1, naturalHeight: 1, size: blob.size }) as unknown as HTMLImageElement,
    generateImage: createPanelBgGenerate(bridge),
    say: (level, key) => { notices.push({ level, key }); },
  });
  return { panelSize, apply, notices, drawnImages, state: () => state };
}

const cases: Array<{ name: string; reply?: ImageReply; expected: 'image' | 'gradient' }> = [
  { name: 'ready', reply: { status: 'ready', engine: 'codex', image: { bytes: pngBytes, mime: 'image/png' } }, expected: 'image' },
  { name: 'missing', expected: 'gradient' },
  { name: 'disconnected', reply: { status: 'connect' }, expected: 'gradient' },
  { name: 'refused', reply: { status: 'failed' }, expected: 'gradient' },
];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ATELIER-PANEL-BG-SUBSCRIPTION',
  title: 'Subscription backgrounds for brand previews and panel.generate',
  async run(ctx) {
    const failures: string[] = [];
    for (const { name, reply, expected } of cases) {
      const prompts: string[] = [];
      const bridge = reply && { async generate(prompt: string) { prompts.push(prompt); return reply; } };
      const harness = makeApplyHarness(bridge);
      const kit = defaultBrandKit();
      const preview = await generatePanelBackground(kit, harness.panelSize, createPanelBgGenerate(bridge));
      const result = await harness.apply({ kind: 'panel', panel: 'back', text: `누리온 ${ctx.seed}` }, 'ko');
      const actual = {
        preview: preview.kind, status: backgroundStatusKey(preview), notes: result.notes,
        notices: harness.notices, drawn: harness.drawnImages.length, panel: result.panel_id,
        asset: harness.state().panels.back?.assetId, calls: prompts.length,
        branded: prompts.every(prompt => prompt.includes(kit.primary) && prompt.includes(kit.secondary)),
      };
      const key = `brand.source.${expected}`;
      const wanted = {
        preview: expected, status: key, notes: [expected], notices: [{ level: 'info', key }],
        drawn: expected === 'image' ? 1 : 0, panel: 'back', asset: 'panel-1', calls: reply ? 2 : 0, branded: true,
      };
      ctx.recorder.event('desktop.check', { name, actual, expected: wanted });
      if (JSON.stringify(actual) !== JSON.stringify(wanted)) failures.push(`${name}: ${JSON.stringify(actual)}`);
    }
    return failures.length ? { ok: false, diff: failures.join('\n') } : { ok: true };
  },
}];
