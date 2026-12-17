import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { parseHTML } from 'linkedom';
import { createStudioWindowHandler, runStudioAppCommand } from '../../../../apps/desktop/src/atelier-app/studio-commands.js';
import { boothScene, boothStudioPolicy, initialStudioState, studioReducer } from '../../../../apps/desktop/src/booth-studio/booth-model.js';
import { defaultBrandKit } from '../../../../apps/desktop/src/booth-studio/brand-kit.js';
import { initialPropState } from '../../../../apps/desktop/src/booth-studio/gen3d-props.js';
import { printFormat } from '../../../../apps/desktop/src/booth-studio/panel-graphic.js';
import { registerStudioCommandApply } from '../../../../apps/desktop/src/booth-studio/studio-command-apply.js';
import { createCanvas, panelInput } from '../../../../apps/desktop/src/atelier-canvas/canvas-model.js';
import { runCanvas } from '../../../../apps/desktop/src/atelier-canvas/canvas-run.js';
import { seatRunner } from '../../../../apps/desktop/src/atelier-canvas/canvas-seat.js';
import { mountCanvas } from '../../../../apps/desktop/src/atelier-canvas/canvas-view.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ATELIER-PANEL-KINDS-ONE-POLICY',
  title: 'Studio and Canvas attach both inward-facing side panels at physical size',
  async run(ctx) {
    const saveDir = await mkdtemp(join(ctx.universeRoot, 'side-panels-'));
    try {
      const ipc = new EventEmitter();
      const contents = { send(channel: string, ...args: unknown[]) { ipc.emit(channel, ...args); } };
      const policy = boothStudioPolicy();
      // A rectangular booth distinguishes side depth from back width. The back wall takes 50 mm.
      let state = studioReducer(initialStudioState(policy), {
        type: 'set-dims', input: { widthM: 4, depthM: 1.25, heightM: 2.4 },
      }, policy);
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
          assert.deepEqual([canvas.width, canvas.height], [480, 960]);
          return new Blob([Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')], { type: 'image/png' });
        },
        async addPictures([file]) {
          const id = crypto.randomUUID();
          const [widthPx, heightPx] = [480, 960];
          state = studioReducer(state, { type: 'add-asset', asset: { id, name: file.name, widthPx, heightPx } }, policy);
          return [id];
        },
        say() {},
      });
      const handler = createStudioWindowHandler({ ipc, contents: async () => contents, saveDir });
      const command = (request: { id: string; args: Record<string, unknown> }, locale: 'ko' | 'en', signal?: AbortSignal) =>
        runStudioAppCommand(handler, request, locale, undefined, signal);
      const text = 'Studio';
      const sides = [
        ['left', Math.PI / 2, '왼쪽 벽 · 1.2×2.4m', 'right'],
        ['right', -Math.PI / 2, '오른쪽 벽 · 1.2×2.4m', 'left'],
      ] as const;
      for (const [panel, rotation, note] of sides) {
        const result = await command({ id: 'panel.generate', args: { panel, text } }, 'ko');
        assert.equal(result.panel_id, panel, `${panel} → ${JSON.stringify(result)}`);
        assert.deepEqual(result.notes, ['gradient', note]);
        assert.ok(state.panels[panel].assetId);
        const wall = boothScene(state.dims, policy).panels.find(p => p.id === panel)!;
        assert.deepEqual(wall.size, [1.2, 2.4]);
        assert.deepEqual(printFormat(wall.size).trimMm, [1200, 2400]);
        assert.equal(wall.rotationY, rotation);
      }
      assert.deepEqual(await command({ id: 'panel.generate', args: { panel: 'ceiling', text } }, 'ko'),
        { code: 'bad-arguments', message: '스튜디오 명령의 인자를 확인하세요.' });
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
      for (const [locale, labels] of [
        ['en', 'Back|Left|Right|Fascia|Counter'],
        ['ko', '뒷벽|왼쪽|오른쪽|상호판|카운터'],
      ] as const) {
        draw({ ...snapshot, locale });
        const options = document.querySelectorAll('article[data-id="panel"] select option');
        assert.equal(Array.from(options, option => option.textContent).join('|'), labels);
      }
      for (const [panel, , memo, other] of sides) {
        const previous = state.panels[panel].assetId;
        const untouched = state.panels[other].assetId;
        painted.length = 0;
        const select = document.querySelector<HTMLSelectElement>('article[data-id="panel"] select')!;
        select.querySelector<HTMLOptionElement>(`option[value="${panel}"]`)!.selected = true;
        select.dispatchEvent(new Event('change'));
        assert.equal(model.panelKind, panel);
        const field = document.querySelector<HTMLInputElement>('article[data-id="panel"] input')!;
        field.value = text;
        field.dispatchEvent(new Event('input'));
        await runCanvas(model, seatRunner('', saveDir, 'ko', path => path, command), new AbortController().signal, () => draw(snapshot), true);
        const card = model.cards.find(c => c.kind === 'panel')!;
        assert.equal(card.state, 'done', card.reason);
        assert.ok(state.panels[panel].assetId);
        assert.notEqual(state.panels[panel].assetId, previous);
        assert.equal(state.panels[other].assetId, untouched);
        assert.ok(painted.includes(text));
        assert.ok(card.output?.left?.endsWith(`gradient · ${memo}`));
        assert.ok(document.querySelector('article[data-id="panel"].done')?.textContent?.includes(memo));
        ctx.recorder.event('desktop.check', { memo, state: card.state, panel: model.panelKind });
      }
      return { ok: true };
    } finally {
      await rm(saveDir, { recursive: true, force: true });
    }
  },
}];
