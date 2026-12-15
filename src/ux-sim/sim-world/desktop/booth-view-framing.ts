import pack from '../../../../graphs/policies/booth-studio.yaml';
import {
  boothScene, boothStudioPolicy, cameraPreset, constrainOrbit, handleExportViewsEvent, parseBoothStudioPolicy,
  type BoothCamera, type BoothDims, type BoxPart, type Vec3,
} from '../../../../apps/desktop/src/booth-studio/booth-model.js';
import type { SimWorldScenario } from '../types.js';

export const framingCases = [
  { dims: { widthM: 3, depthM: 3, heightM: 2.5 }, min: [-1.5, -0.04, -1.5], max: [1.5, 2.5, 1.502] },
  { dims: { widthM: 6, depthM: 3, heightM: 2.5 }, min: [-3, -0.04, -1.5], max: [3, 2.5, 1.502] },
  { dims: { widthM: 9, depthM: 6, heightM: 3 }, min: [-4.5, -0.04, -3], max: [4.5, 3, 3.002] },
  { dims: { widthM: 12, depthM: 12, heightM: 6 }, min: [-6, -0.04, -6], max: [6, 6, 6.002] },
  { dims: { widthM: 1, depthM: 1, heightM: 1.8 }, min: [-0.7, -0.04, -0.5], max: [0.5, 1.8, 0.502] },
] as const;

export const framingViews = ['corner', 'front', 'top'] as const;
const axes = [0, 1, 2] as const;
const subtract = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0],
];
const unit = (v: Vec3): Vec3 => {
  const length = Math.hypot(...v);
  return [v[0] / length, v[1] / length, v[2] / length];
};

export function projectPoint(point: Vec3, camera: BoothCamera, aspect: number, fovDeg: number): { depth: number; extent: number } {
  const forward = unit(subtract(camera.target, camera.position));
  const right = unit(cross(forward, [0, 1, 0]));
  const up = cross(right, forward);
  const delta = subtract(point, camera.position);
  const depth = dot(delta, forward);
  const halfHeight = depth * Math.tan(fovDeg * Math.PI / 360);
  return { depth, extent: Math.max(Math.abs(dot(delta, right) / (halfHeight * aspect)), Math.abs(dot(delta, up) / halfHeight)) };
}

export function projectCorners(bounds: { min: Vec3; max: Vec3 }, camera: BoothCamera, aspect: number, fovDeg: number) {
  const { min, max } = bounds;
  return [min[0], max[0]].flatMap(x => [min[1], max[1]].flatMap(y => [min[2], max[2]].map(z =>
    projectPoint([x, y, z], camera, aspect, fovDeg))));
}

function intersectsBox(from: Vec3, to: Vec3, box: BoxPart): boolean {
  let entry = 0, exit = 1;
  for (const axis of axes) {
    const low = box.center[axis] - box.size[axis] / 2;
    const high = box.center[axis] + box.size[axis] / 2;
    const delta = to[axis] - from[axis];
    if (delta === 0) {
      if (from[axis] < low || from[axis] > high) return false;
      continue;
    }
    const a = (low - from[axis]) / delta, b = (high - from[axis]) / delta;
    entry = Math.max(entry, Math.min(a, b));
    exit = Math.min(exit, Math.max(a, b));
    if (entry > exit) return false;
  }
  return true;
}

export function cornerSightline(dims: BoothDims, camera: BoothCamera): { outside: boolean; blockers: string[] } {
  const scene = boothScene(dims);
  const back = scene.panels.find(panel => panel.kind === 'back');
  if (!back) throw new Error('Back panel missing from booth');
  return {
    outside: camera.position[2] > dims.depthM / 2,
    blockers: scene.parts.filter(part => part.id !== 'back-wall' && intersectsBox(camera.position, back.center, part)).map(part => part.id),
  };
}

function policyError(raw: unknown): string | null {
  try {
    parseBoothStudioPolicy(raw);
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

type Check = (name: string, actual: unknown, expected: unknown) => void;
const policy = boothStudioPolicy();
const framingLimit = 0.920000001; // Literal 8% inset plus floating-point tolerance.
const scenes: Array<{ id: string; title: string; check: (check: Check) => void }> = [
  { id: 'BOOTH-VIEW-FRAMING', title: 'Booth bounds and corner sightline', check(check) {
    for (const aspect of [16 / 9, 1.15]) {
      for (const sample of framingCases) {
        for (const view of framingViews) {
          const camera = cameraPreset(view, sample.dims, policy, aspect);
          const corners = projectCorners(sample, camera, aspect, 42);
          check(`${JSON.stringify(sample.dims)} ${aspect} ${view}`, [
            corners.every(p => p.depth > 0 && p.extent <= framingLimit),
            Math.max(...corners.map(p => p.extent)) >= 0.84,
          ], [true, true]);
        }
      }
      for (const { dims } of [framingCases[0], framingCases[2]]) {
        check(`corner sightline ${dims.widthM}m ${aspect}`, cornerSightline(dims, cameraPreset('corner', dims, policy, aspect)), { outside: true, blockers: [] });
      }
    }
  } },
  { id: 'BOOTH-VIEW-FRAMING-EDGES', title: 'Extreme dimensions, aspects and policy refusal', check(check) {
    for (const sample of [framingCases[3], framingCases[4]]) {
      for (const aspect of [0.8, 2.4]) {
        for (const view of framingViews) {
          const camera = cameraPreset(view, sample.dims, policy, aspect);
          check(`extreme ${sample.dims.widthM}m ${aspect} ${view}`, [
            Number.isFinite(camera.distance),
            projectCorners(sample, camera, aspect, 42).every(p => p.depth > 0 && p.extent <= framingLimit),
          ], [true, true]);
        }
      }
    }
    const { dims } = framingCases[2];
    const panned = constrainOrbit([1, 4, 5], [1, 1, -4], 'corner', dims, policy);
    check('pan target stops at the back wall', panned, { position: [1, 4, 6], target: [1, 1, -3] });
    const turned = constrainOrbit([1, 4, -7], panned.target, 'corner', dims, policy);
    check('rearward turn keeps the camera in front', turned, { position: [1, 4, 3.002], target: [1, 1, -3] });
    check('missing elevation', policyError({ ...pack, camera: { ...pack.camera, presets: { ...pack.camera.presets, top: { azimuth_deg: 0 } } } }),
      'booth-studio.yaml: camera.presets.top.elevation_deg must be a number ≥ 0');
    check('zero margin', policyError({ ...pack, camera: { ...pack.camera, frame_margin: 0 } })?.includes('camera.frame_margin'), true);
    check('half-frame margin', policyError({ ...pack, camera: { ...pack.camera, frame_margin: 0.5 } }), 'booth-studio.yaml: camera.frame_margin must be < 0.5');
  } },
  { id: 'BOOTH-VIEW-FRAMING-EVENT', title: 'Three fitted PNG views from the export event', check(check) {
    const sample = framingCases[2];
    const result = handleExportViewsEvent({ type: 'booth.export-views.requested', dims: sample.dims, now: new Date(2026, 11, 14, 10, 30) });
    check('event accepted', [result.ok, result.reason, result.notes], [true, null, []]);
    if (!result.ok) return;
    check('view, filename and shadow state', result.plan.map(({ view, fileName, shadows }) => [view, fileName, shadows]), [
      ['corner', 'booth-9x6m-20261214-1030-corner.png', true],
      ['front', 'booth-9x6m-20261214-1030-front.png', true],
      ['top', 'booth-9x6m-20261214-1030-top.png', false],
    ]);
    for (const step of result.plan) {
      check(`${step.view} PNG framing`, projectCorners(sample, step.camera, 1920 / 1080, 42).every(p => p.depth > 0 && p.extent <= framingLimit), true);
    }
  } },
];

export const simWorldScenarios: readonly SimWorldScenario[] = scenes.map(scene => ({
  id: scene.id, title: scene.title,
  async run(ctx) {
    const failures: string[] = [];
    scene.check((name, actual, expected) => {
      ctx.recorder.event('desktop.check', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    });
    return failures.length ? { ok: false, diff: failures.join('\n') } : { ok: true };
  },
}));
