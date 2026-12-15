import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseHTML } from 'linkedom';
import { createStudioWindowHandler, runStudioAppCommand } from '../../../../apps/desktop/src/atelier-app/studio-commands.js';
import { boothScene, boothStudioPolicy, initialStudioState, studioReducer } from '../../../../apps/desktop/src/booth-studio/booth-model.js';
import { defaultBrandKit } from '../../../../apps/desktop/src/booth-studio/brand-kit.js';
import { initialPropState } from '../../../../apps/desktop/src/booth-studio/gen3d-props.js';
import { previewSize, printFormat } from '../../../../apps/desktop/src/booth-studio/panel-graphic.js';
import { registerStudioCommandApply } from '../../../../apps/desktop/src/booth-studio/studio-command-apply.js';
import { createCanvas, panelInput } from '../../../../apps/desktop/src/atelier-canvas/canvas-model.js';
import { runCanvas } from '../../../../apps/desktop/src/atelier-canvas/canvas-run.js';
import { seatRunner } from '../../../../apps/desktop/src/atelier-canvas/canvas-seat.js';
import { mountCanvas } from '../../../../apps/desktop/src/atelier-canvas/canvas-view.js';
import { appRefusal } from '../../../kit/studio-mcp/app-bridge.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ATELIER-PANEL-KINDS-ONE-POLICY',
  title: 'App commands attach both side walls and the canvas runs the left panel card',
  async run(ctx) {
    const saveDir = await mkdtemp(join(tmpdir(), 'side-panels-'));
    try {
      const ipc = new EventEmitter();
      const contents = { send(channel: string, ...args: unknown[]) { ipc.emit(channel, ...args); } };
      const policy = boothStudioPolicy();
      let state = initialStudioState(policy);
      const width = state.dims.depthM - policy.booth.wallThicknessM;
      const height = state.dims.heightM;
      const { trimMm } = printFormat([width, height]);
      const painted: string[] = [];
      const paint = {
        scale() {}, translate() {}, fillRect() {}, createLinearGradient: () => ({ addColorStop() {} }),
        fillText(text: string) { painted.push(text); },
      };
      const unused = (): never => { throw Error('Unexpected prop operation'); };
      registerStudioCommandApply({
        onStudioCommand(callback) { ipc.on('elanous:studio-command:run', callback); },
        replyStudioCommand(id, result) { ipc.emit('elanous:studio-command:reply', { sender: contents }, id, result); },
      }, {
        policy, state: () => state, props: initialPropState,
        dispatch(action) { state = studioReducer(state, action, policy); },
        propAction: unused, parseProp: unused, measureProp: unused, attachProp: unused, disposeProp: unused,
        brand: () => ({ kit: defaultBrandKit(), logo: null, fontProbe: { available: () => true, supportsHangul: () => true } }),
        measure: (text, font) => text.length * Number(font.match(/(\d+)px/u)?.[1]),
        canvas: () => ({ getContext: () => paint }) as unknown as HTMLCanvasElement,
        async canvasBlob(canvas) {
          assert.deepEqual([canvas.width, canvas.height], previewSize(trimMm));
          return new Blob([Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')], { type: 'image/png' });
        },
        async addPictures([file]) {
          const id = crypto.randomUUID();
          const [widthPx, heightPx] = previewSize(trimMm);
          state = studioReducer(state, { type: 'add-asset', asset: { id, name: file.name, widthPx, heightPx } }, policy);
          return [id];
        },
        say() {},
      });
      const handler = createStudioWindowHandler({ ipc, contents: async () => contents, saveDir });
      const command = (request: { id: string; args: Record<string, unknown> }, locale: 'ko' | 'en', signal?: AbortSignal) =>
        runStudioAppCommand(handler, request, locale, undefined, signal);
      const text = '누리온';
      const memo = `왼쪽 벽 · ${width}×${height}m`;
      for (const [panel, rotation, note] of [['left', Math.PI / 2, memo], ['right', -Math.PI / 2, `오른쪽 벽 · ${width}×${height}m`]] as const) {
        const result = await command({ id: 'panel.generate', args: { panel, text } }, 'ko');
        assert.equal(result.panel_id, panel, `${panel} → ${JSON.stringify(result)}`);
        assert.deepEqual(result.notes, ['gradient', note]);
        assert.ok(state.panels[panel].assetId);
        const wall = boothScene(state.dims, policy).panels.find(p => p.id === panel)!;
        assert.deepEqual(wall.size, [width, height]);
        assert.deepEqual(trimMm, printFormat(wall.size).trimMm);
        assert.equal(wall.rotationY, rotation);
      }
      assert.deepEqual(await command({ id: 'panel.generate', args: { panel: 'ceiling', text } }, 'ko'),
        appRefusal('bad-arguments', 'ko'));
      const previous = state.panels.left.assetId;
      const model = createCanvas();
      model.prompt = text;
      model.selected = 'panel';
      model.cards.find(card => card.kind === 'placement')!.state = 'done';
      const { document, Event } = parseHTML('<html><body></body></html>');
      const draw = mountCanvas(document.body, (action, value) => {
        if (action === 'panel-kind') panelInput(model, { kind: String(value) });
        if (action === 'panel-text') panelInput(model, { text: String(value) });
      });
      const snapshot = { model, locale: 'ko' as const, credit: '' };
      draw(snapshot);
      const select = document.querySelector<HTMLSelectElement>('article[data-id="panel"] select')!;
      select.querySelector<HTMLOptionElement>('option[value="left"]')!.selected = true;
      select.dispatchEvent(new Event('change'));
      assert.equal(model.panelKind, 'left');
      const field = document.querySelector<HTMLInputElement>('article[data-id="panel"] input')!;
      field.value = text;
      field.dispatchEvent(new Event('input'));
      await runCanvas(model, seatRunner('', saveDir, 'ko', path => path, command), new AbortController().signal, () => draw(snapshot), true);
      const card = model.cards.find(c => c.kind === 'panel')!;
      assert.equal(card.state, 'done', card.reason);
      assert.notEqual(state.panels.left.assetId, previous);
      assert.ok(painted.includes(text));
      assert.ok(card.output?.left?.endsWith(`gradient · ${memo}`));
      assert.ok(document.querySelector('article[data-id="panel"].done')?.textContent?.includes(memo));
      ctx.recorder.event('desktop.check', { memo, state: card.state, panel: model.panelKind });
      return { ok: true };
    } finally {
      await rm(saveDir, { recursive: true, force: true });
    }
  },
}];
