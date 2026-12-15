import { cpuConvert } from '../../../kit/booth-studio-gpu/cpu.js';
import { handleGen3dEvent } from '../../../../apps/desktop/src/booth-studio/gen3d-main.js';
import { createGen3dProp, gen3dDownload, gen3dStatus, reduceGen3dProp } from '../../../../apps/desktop/src/booth-studio/gen3d-progress.js';
import { initialPropState, handlePropEvent, propRenderPlan } from '../../../../apps/desktop/src/booth-studio/gen3d-props.js';
import type { SimWorldScenario } from '../types.js';

const photo = { type: 'booth.gen3d.requested', bytes: new Uint8Array([255, 216, 255]) } as const; // Source: synthetic photo fixture uses the JPEG start marker
// Valid fixture GLBs served by the fake provider. A different payload length
// marks each tier independently of the state or download code under test.
function fixtureGlb(marker: number) {
  const glb = cpuConvert(Buffer.alloc(marker));
  const jsonEnd = 20 + glb.readUInt32LE(12); // Source: glTF 2.0 GLB container layout first chunk offsets
  // GLB JSON chunks use ASCII spaces for alignment.
  for (let i = jsonEnd - 1; glb[i] === 0; i--) glb[i] = 0x20; // Source: glTF 2.0 GLB container layout JSON space padding replaces trailing zero bytes from cpuConvert
  return glb;
}
const preview = fixtureGlb(1); // Source: preview fixture uses a one-byte marker
const quality = fixtureGlb(2); // Source: quality fixture uses a two-byte marker
const assetLabel = (bytes: Uint8Array) => {
  const payload = Buffer.from(bytes);
  const json = JSON.parse(payload.toString('utf8', 20, 20 + payload.readUInt32LE(12))); // Source: glTF 2.0 GLB container layout first chunk offsets
  return [payload.toString('ascii', 0, 4), json.nodes[0].extras.photoBytes]; // Source: glTF 2.0 GLB container layout magic and the cpuConvert fixture’s first node
};

async function generate(id: string, outcome: 'quality' | 'preview' | 'failed') {
  const floor = { widthM: 6, depthM: 6 }; // Source: photo scene fixture floor dimensions
  const created = handlePropEvent({
    type: 'booth.prop.requested',
    action: { type: 'add', id, name: 'NURION.png', heightM: 1.5, faces: 2, // Source: photo scene fixture card geometry
      bounds: { min: [-0.5, 0, 0], max: [0.5, 1, 0] } }, // Source: photo scene fixture card geometry
  }, initialPropState(), floor).state;
  const placed = handlePropEvent({
    type: 'booth.prop.requested', action: { type: 'move', id, position: { x: 1, z: -1 } }, // Source: photo scene fixture placement and scale across stages
  }, created, floor).state;
  let state = createGen3dProp(id, 0); // Source: synthetic progress clock starts at zero
  const snapshot = () => {
    const [plan] = propRenderPlan(placed, floor);
    return [state.stage, plan.id, plan.x, plan.z, plan.scale];
  };
  const stages = [snapshot()];
  const eta = [gen3dStatus(state, 10000).seconds]; // Source: graphs/policies/booth-studio-gen3d.yaml cold preview and warm quality timing and synthetic progress clock
  const models: string[] = [];
  await handleGen3dEvent(photo, {
    endpoint: 'synthetic-endpoint',
    async convert(model) {
      models.push(model);
      const bytes = model === 'triposr' ? outcome === 'failed' ? null : preview : outcome === 'quality' ? quality : null;
      return { bytes, costMicros: 29000 }; // Source: photo scene fake provider cost per conversion stage
    },
    emit(update) {
      const now = stages.length === 1 ? 3300 : 143300; // Source: graphs/policies/booth-studio-gen3d.yaml cold preview and warm quality timing and synthetic progress clock
      state = reduceGen3dProp(state, id, update, now);
      stages.push(snapshot());
      eta.push(gen3dStatus(state, now).seconds);
    },
  });
  return { stages, eta, models, state };
}

type Check = (name: string, actual: unknown, expected: unknown) => void;
const scenes = [
  { id: 'BOOTH-GEN3D-PHOTO', title: 'Preview and quality retain the photo prop placement', async check(id: string, check: Check) {
    const { stages, state } = await generate(id, 'quality');
    check('placement', stages, [['card', id, 1, -1, 1.5], ['preview', id, 1, -1, 1.5], ['quality', id, 1, -1, 1.5]]); // Source: photo scene fixture placement and scale across stages
    const file = gen3dDownload(state, 'NURION.png');
    check('download', file && [file.name, assetLabel(file.bytes)], ['NURION.glb', ['glTF', 2]]); // Source: quality GLB fixture’s two-byte marker
  } },
  { id: 'BOOTH-GEN3D-PHOTO-EDGES', title: 'Failed and stale jobs preserve the last asset', async check(id: string, check: Check) {
    const partial = await generate(id, 'preview');
    const failed = await generate(id, 'failed');
    check('preview retained', [partial.state.stage, gen3dStatus(partial.state, 150000).key, partial.state.bytes && assetLabel(partial.state.bytes)], // Source: failure scene checks status after the synthetic completion times
      ['preview', 'status.gen3dKeepPreview', ['glTF', 1]]); // Source: preview GLB fixture’s one-byte marker
    check('card retained', [failed.state.stage, gen3dStatus(failed.state, 150000).key, gen3dDownload(failed.state, 'NURION.png')], // Source: failure scene checks status after the synthetic completion times
      ['failed', 'status.gen3dKeepPhoto', null]);
    const card = createGen3dProp(id, 0); // Source: synthetic progress clock starts at zero
    check('stale ignored', reduceGen3dProp(card, 'old', { type: 'quality-ready', bytes: quality }, 140000) === card, true); // Source: stale-request fixture uses a synthetic progress timestamp
    let calls = 0; // Source: unconfigured scene expects no provider calls or cost
    const result = await handleGen3dEvent(photo, { endpoint: '', convert: async () => {
      calls++;
      return { bytes: preview, costMicros: 0 }; // Source: unconfigured scene expects no provider calls or cost
    }, emit: () => { calls++; } });
    check('not set up', [result.status, calls], ['not-set-up', 0]); // Source: unconfigured scene expects no provider calls or cost
  } },
  { id: 'BOOTH-GEN3D-PHOTO-EVENT', title: 'Synthetic request measures cold and warm time remaining', async check(id: string, check: Check) {
    const result = await generate(id, 'quality');
    check('model order', result.models, ['triposr', 'trellis2']);
    check('timing', result.eta, [320, 140, null]); // Source: graphs/policies/booth-studio-gen3d.yaml cold preview and warm quality timing and synthetic progress clock
    check('stage order', result.stages.map(stage => stage[0]), ['card', 'preview', 'quality']); // Source: placement snapshot tuple starts with the stage
  } },
];

export const simWorldScenarios: readonly SimWorldScenario[] = scenes.map(scene => ({
  id: scene.id, title: scene.title,
  async run(ctx) {
    const failures: string[] = [];
    await scene.check(`prop-${ctx.seed}`, (name, actual, expected) => {
      ctx.recorder.event('desktop.check', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) {
        failures.push(`${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
      }
    });
    return failures.length ? { ok: false, diff: failures.join('\n') } : { ok: true };
  },
}));
