// GOAL-ONE-51746-PROOF — undoConcept reverts concept picture while preserving subsequent fit edit
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');

const RESTORE_FIT_SCRIPT = `
import assert from 'node:assert/strict';
import { mock } from 'bun:test';

class FakeGroup {
  children = [];
  userData = {};
  add(child) { this.children.push(child); }
  remove(child) { this.children = this.children.filter(c => c !== child); }
}
class FakeMesh {
  position = { y: 0 };
  castShadow = false;
  receiveShadow = false;
}
mock.module('three', () => ({
  Group: FakeGroup,
  Mesh: FakeMesh,
  BoxGeometry: class {},
  MeshStandardMaterial: class {},
  Object3D: class {},
  Texture: class { dispose() {} },
}));

const { boothStudioPolicy, initialStudioState, studioReducer } = await import('./apps/desktop/src/booth-studio/booth-model.js');
const { conceptEditor } = await import('./apps/desktop/src/booth-studio/concept-3up-panel.js');
const { conceptPolicy, createConcepts } = await import('./apps/desktop/src/booth-studio/concept-3up.js');
const { initialPropState, propReducer } = await import('./apps/desktop/src/booth-studio/gen3d-props.js');

const policy = boothStudioPolicy();
const byKind = (kind) => policy.panels.find(panel => panel.kind === kind).id;
const backId = byKind('back');
const fasciaId = byKind('fascia');

let studio = studioReducer(initialStudioState(), {
  type: 'add-asset',
  asset: { id: 'original', name: 'original.png', widthPx: 1, heightPx: 1 },
}, policy);
studio = studioReducer(studio, { type: 'assign', panelId: backId, assetId: 'original' }, policy);
const props = propReducer(
  initialPropState(),
  { type: 'add', id: 'original-prop', name: 'original.glb', bounds: conceptPolicy.prop.bounds, faces: 12 },
  studio.dims,
).state;

let current = { studio, props };
const bitmaps = new Map();
const propGroup = new FakeGroup();
const propObjects = new Map();
const originalNodes = { pivot: new FakeGroup(), centering: new FakeGroup() };
propGroup.add(originalNodes.pivot);
propObjects.set('original-prop', originalNodes);

const editor = conceptEditor({
  read: () => current,
  write: (next) => { current = next; },
  decode: async () => ({ url: 'blob:test', texture: { dispose() {} }, widthPx: 1, heightPx: 1 }),
  bitmaps,
  propGroup,
  propObjects,
  disposeProp: () => undefined,
  translate: (key) => key,
});

const png = new Blob(
  [Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aUioAAAAASUVORK5CYII='), c => c.charCodeAt(0))],
  { type: 'image/png' },
);
const generated = await createConcepts(
  { event: 'Expo', area: '3 x 3 m', tone: 'bright', requirements: 'display' },
  { async planConcepts() { return conceptPolicy.axes; }, async generateImage() { return png; } },
);

await editor.apply(generated.cards[1]);
const conceptBackAssetId = current.studio.panels[backId]?.assetId;
assert.ok(conceptBackAssetId && conceptBackAssetId !== 'original', 'concept back asset applied');

// Subsequent edit: change only fit on the back panel, leaving assetId untouched.
current = {
  ...current,
  studio: studioReducer(current.studio, { type: 'set-fit', panelId: backId, fit: 'contain' }, policy),
};

editor.restore();

assert.equal(current.studio.panels[backId]?.assetId, 'original', 'back panel assetId should revert to original');
assert.equal(current.studio.panels[backId]?.fit, 'contain', 'back panel fit edit should be preserved');
assert.equal(current.studio.panels[fasciaId]?.assetId, null, 'fascia panel assetId should revert to null');
assert.equal(current.studio.assets.some(item => item.id === conceptBackAssetId), false, 'concept back asset should be removed');
assert.equal(bitmaps.has(conceptBackAssetId), false, 'concept back bitmap should be released');
assert.equal(current.studio.assets.some(item => item.id === 'original'), true, 'original asset should remain');
console.log('RESTORE_FIT_OK');
`;

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-ONE-51746-PROOF',
    title: 'undoConcept reverts concept picture while preserving subsequent fit edit',
    async run(ctx) {
      ctx.recorder.event('concept.restore.fit', { scene: ctx.scenarioId });
      try {
        const out = execFileSync(process.execPath, ['-e', RESTORE_FIT_SCRIPT], {
          cwd: REPO,
          env: { ...process.env, SEED: String(ctx.seed) },
          encoding: 'utf8',
          timeout: 15_000,
        });
        if (!out.includes('RESTORE_FIT_OK')) {
          return simWorldFailure('missing RESTORE_FIT_OK marker', out.trim());
        }
        return { ok: true };
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        return simWorldFailure('conceptEditor.restore failed to revert concept picture on fit edit', detail);
      }
    },
  },
];
