import {
  handlePropEvent, initialPropState, propReducer, propRenderPlan, readPropGlb,
  type PropAction, propPolicy
} from '../../../../apps/desktop/src/booth-studio/gen3d-props.js';
import type { SimWorldScenario } from '../types.js';

const floor = { widthM: 3, depthM: 3 };
const bounds = { min: [0, -0.25, 0], max: [0.5, 0.25, 0.25] } as const;
const add = { heightM: 1, type: 'add', id: 'nurion', name: 'nurion.glb', bounds, faces: 1 } as const;

// One glTF triangle with a half-metre accessor, including the GLB JSON and BIN chunks.
function syntheticGlb(): ArrayBuffer {
  const json = JSON.stringify({
    asset: { version: '2.0' },
    scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', ...bounds }],
    bufferViews: [{ buffer: 0, byteLength: 36 }], buffers: [{ byteLength: 36 }],
  });
  const padded = json.padEnd(Math.ceil(json.length / 4) * 4);
  const positions = new Float32Array([0, -0.25, 0, 0.5, 0.25, 0, 0, 0, 0.25]);
  const bytes = new ArrayBuffer(28 + padded.length + positions.byteLength);
  const header = new DataView(bytes);
  header.setUint32(0, 0x46546c67, true);
  header.setUint32(4, 2, true);
  header.setUint32(8, bytes.byteLength, true);
  header.setUint32(12, padded.length, true);
  header.setUint32(16, 0x4e4f534a, true);
  new Uint8Array(bytes, 20, padded.length).set(new TextEncoder().encode(padded));
  header.setUint32(20 + padded.length, positions.byteLength, true);
  header.setUint32(24 + padded.length, 0x004e4942, true);
  new Float32Array(bytes, 28 + padded.length).set(positions);
  return bytes;
}

type Check = (name: string, actual: unknown, expected: unknown) => void;
const scenes: Array<{ id: string; title: string; check: (check: Check, seed: number) => void | Promise<void> }> = [
  { id: 'BOOTH-GEN3D-PLACE', title: 'Floor placement, editing and shared render plan', async check(check, seed) {
    const loaded = await readPropGlb(new File([syntheticGlb()], add.name));
    check('valid GLB', loaded.ok, true);
    if (!loaded.ok) return;
    // The three.js boundary supplies the measured bounds of this fixture.
    const placed = propReducer(initialPropState(), add, floor);
    const moved = propReducer(placed.state, { type: 'move', id: add.id, position: { x: 10 + seed, z: 0 } }, floor);
    const resized = propReducer(moved.state, { type: 'set-height', id: add.id, heightM: 0.75 }, floor);
    const rotated = propReducer(resized.state, { type: 'rotate', id: add.id }, floor);
    const plan = propRenderPlan(rotated.state, floor);
    const removed = propReducer(rotated.state, { type: 'remove', id: add.id }, floor);
    check('heights', [placed.state.props[0]?.heightM, resized.state.props[0]?.heightM], [1, 0.75]);
    check('move', [moved.state.props[0]?.position, moved.status], [{ x: 1, z: 0 }, { level: 'info', key: 'status.propClamped' }]);
    check('rotation', rotated.state.props[0]?.rotationDeg, 90);
    check('shared PNG scene transform', plan.map(({ halfX: _x, halfZ: _z, ...rest }) => rest), [{ id: 'nurion', scale: 1.5, x: 1, y: 0.375, z: 0, rotationRad: Math.PI / 2, stand: null, centerX: 0.25, centerZ: 0.125, clamped: false }]);
    check('lowest point', plan[0]?.y + bounds.min[1] * plan[0]?.scale, 0);
    check('after removal', propRenderPlan(removed.state, floor), []);
  } },
  { id: 'BOOTH-GEN3D-PLACE-EDGES', title: 'Refusal, heavy models and floor limits', async check(check, seed) {
    const previous = propReducer(initialPropState(), add, floor).state;
    const cases = [
      { name: 'nurion.obj', size: 12, key: 'error.propExtension' },
      { name: 'nurion.glb', size: 64_000_001, key: 'error.propSize' },
      { name: 'nurion.glb', size: 12, key: 'error.propMagic' },
    ];
    for (const { name, size, key } of cases) {
      let reads = 0;
      const result = await readPropGlb({ name, size, async arrayBuffer() { reads++; return new ArrayBuffer(12); } });
      check(key, result, { ok: false, status: { level: 'error', key } });
      check('reads after preflight', reads, key === 'error.propMagic' ? 1 : 0);
    }
    check('existing prop', previous.props.map(prop => prop.id), ['nurion']);
    const heavy = propReducer(previous, { ...add, id: 'heavy', faces: propPolicy.warnFaces + seed }, floor);
    check('heavy retained', [heavy.state.props.length, heavy.status], [2, { level: 'info', key: 'status.propHeavy' }]);
    const outside = propReducer(heavy.state, { type: 'move', id: 'heavy', position: { x: 0, z: -10 - seed } }, floor);
    check('clamped', [outside.state.props[1]?.position, outside.status], [{ x: 0, z: -1.25 }, { level: 'info', key: 'status.propClamped' }]);
  } },
  { id: 'BOOTH-GEN3D-PLACE-EVENT', title: 'Synthetic request through the prop event entry', check(check, seed) {
    let state = initialPropState();
    const actions: PropAction[] = [
      { ...add, heightM: 1.2 },
      { type: 'move', id: add.id, position: { x: 5 + seed, z: 0 } },
      { type: 'set-height', id: add.id, heightM: 0.75 },
      { type: 'rotate', id: add.id },
      { type: 'remove', id: add.id },
    ];
    const results = actions.map(action => {
      const result = handlePropEvent({ type: 'booth.prop.requested', action }, state, floor);
      state = result.state;
      const prop = state.props[0];
      return [result.status?.key, prop?.heightM ?? null, prop?.position.x ?? null, prop?.rotationDeg ?? null, state.selectedId];
    });
    check('event state and status', results, [
      ['status.propAdded', 1.2, 0, 0, 'nurion'],
      ['status.propClamped', 1.2, 0.9, 0, 'nurion'],
      ['status.propResized', 0.75, 0.9, 0, 'nurion'],
      ['status.propRotated', 0.75, 0.9, 90, 'nurion'],
      ['status.propRemoved', null, null, null, null],
    ]);
  } },
];

export const simWorldScenarios: readonly SimWorldScenario[] = scenes.map(scene => ({
  id: scene.id,
  title: scene.title,
  async run(ctx) {
    const failures: string[] = [];
    await scene.check((name, actual, expected) => {
      ctx.recorder.event('desktop.check', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) {
        failures.push(`${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
      }
    }, ctx.seed);
    return failures.length ? { ok: false, diff: failures.join('\n') } : { ok: true };
  },
}));
