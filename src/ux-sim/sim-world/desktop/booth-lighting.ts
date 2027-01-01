import { handleLightingEvent, lightingPolicy, lightingRig } from '../../../../apps/desktop/src/booth-studio/lighting.js';
import type { SimWorldScenario } from '../types.js';

const small = { widthM: 3, depthM: 3, heightM: 2.5 };
const large = { widthM: 9, depthM: 6, heightM: 4 };
const scenarios: Array<{ id: string; title: string; run: () => Array<[string, unknown, unknown]> }> = [
  { id: 'BOOTH-LIGHTING-PRESETS', title: 'Exhibition hall and evening lighting', run: () => {
    const base = lightingRig('exhibition-hall', small), spot = lightingRig('evening-spot', small);
    return [
      ['exhibition hall', base.ok && [base.rig.hemisphere.sky, base.rig.hemisphere.ground, base.rig.hemisphere.intensity, base.rig.sun.color, base.rig.sun.intensity, base.rig.spots.length], ['#ffffff', '#cfc8bd', 1.15, '#fff6e8', 1.5, 2]],
      ['hall environment and notes', base.ok && [base.rig.exposure, base.rig.environment, base.rig.surroundings, base.rig.signs, base.notes], [1, 0.42, 0.92, 0.2, []]],
      ['hall spot details', base.ok && base.rig.spots.map(s => [s.panelId, s.position, s.target, s.color, s.intensity, s.angleDeg, s.penumbra, s.distanceM]), [
        ['back', [0, 2.8, -0.75], [0, 1.25, -1.448], '#fff1da', 5, 48, 0.9, 4.5],
        ['fascia', [0, 2.8, 0.75], [0, 2.35, 1.502], '#fff1da', 5, 48, 0.9, 4.5],
      ]],
      ['spots', spot.ok && spot.rig.spots.map(s => [s.panelId, s.position, s.target]), [['back', [0, 2.8, -0.75], [0, 1.25, -1.448]], ['fascia', [0, 2.8, 0.75], [0, 2.35, 1.502]]]],
    ];
  } },
  { id: 'BOOTH-LIGHTING-RESIZE', title: 'Resize spot positions and distances', run: () => {
    const r = lightingRig('evening-spot', large);
    const tall = lightingRig('evening-spot', { widthM: 3, depthM: 1, heightM: 100 });
    return [
      ['resize', r.ok && r.rig.spots.map(s => [s.position, s.distanceM]), [[[0, 4.3, -1.5], 9], [[0, 4.3, 1.5], 9]]],
      ['tall booth attenuation', tall.ok && tall.rig.spots.map(s => {
        const distance = Math.hypot(...s.position.map((n, i) => n - s.target[i]!));
        const attenuation = Math.pow(Math.max(1 - Math.pow(distance / s.distanceM, 4), 0), 2) / Math.max(distance * distance, 0.01);
        return [s.panelId, Number.isFinite(s.distanceM) && attenuation > 0 && s.distanceM / distance >= 1.5];
      }), [['back', true], ['fascia', true]]],
    ];
  } },
  { id: 'BOOTH-LIGHTING-REFUSE', title: 'Refuse unknown and clamp intensity', run: () => {
    const p = lightingPolicy();
    const altered = { ...p, presets: p.presets.map(x => x.id === 'warm' ? { ...x, hemisphere: { ...x.hemisphere, intensity: 40 }, sun: { ...x.sun, intensity: -2 } } : x) };
    const r = lightingRig('warm', small, altered);
    const inRange = lightingRig('warm', small, { ...p, presets: p.presets.map(x => x.id === 'warm' ? { ...x, hemisphere: { ...x.hemisphere, intensity: 20 } } : x) });
    return [
      ['unknown', lightingRig('missing', small), { ok: false, reason: 'Unknown lighting preset: missing', notes: [] }],
      ['clamp', r.ok && [r.rig.hemisphere.intensity, r.rig.sun.intensity, r.notes], [30, 0, ['Hemisphere intensity 40 is outside 0–30 — set to 30', 'Sun intensity -2 is outside 0–30 — set to 0']]],
      ['in range', inRange.ok && [inRange.rig.hemisphere.intensity, inRange.notes], [20, []]],
    ];
  } },
  { id: 'BOOTH-LIGHTING-EVENT', title: 'Synthetic request enters real event handler', run: () => { const r = handleLightingEvent({ type: 'booth.lighting.requested', presetId: 'evening-spot', dims: small }); return [['event', r.ok && [r.rig.presetId, r.rig.spots.length], ['evening-spot', 2]]]; } },
];
export const simWorldScenarios: readonly SimWorldScenario[] = scenarios.map(scene => ({
  id: scene.id, title: scene.title,
  async run(ctx) {
    const failures: string[] = [];
    for (const [name, actual, expected] of scene.run()) {
      ctx.recorder.event('desktop.check', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    }
    return failures.length ? { ok: false, diff: failures.join('\n') } : { ok: true };
  },
}));
