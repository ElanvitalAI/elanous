import { handleLightingEvent, lightingPolicy, lightingRig } from '../../../../apps/desktop/src/booth-studio/lighting.js';
import type { SimWorldScenario } from '../types.js';

const small = { widthM: 3, depthM: 3, heightM: 2.5 };
const large = { widthM: 9, depthM: 6, heightM: 4 };
const scenarios: Array<{ id: string; title: string; run: () => Array<[string, unknown, unknown]> }> = [
  { id: 'BOOTH-LIGHTING-PRESETS', title: 'M1 and evening lighting', run: () => {
    const base = lightingRig('exhibition-hall', small), spot = lightingRig('evening-spot', small);
    return [
      ['M1', base.ok && [base.rig.hemisphere.sky, base.rig.hemisphere.ground, base.rig.hemisphere.intensity, base.rig.sun.color, base.rig.sun.intensity, base.rig.spots.length], ['#ffffff', '#d4d7de', 2.4, '#ffffff', 1.1, 0]],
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
    const altered = { ...p, presets: p.presets.map(x => x.id === 'warm' ? { ...x, hemisphere: { ...x.hemisphere, intensity: 20 } } : x) };
    const r = lightingRig('warm', small, altered);
    return [['unknown', lightingRig('missing', small), { ok: false, reason: 'Unknown lighting preset: missing', notes: [] }], ['clamp', r.ok && [r.rig.hemisphere.intensity, r.notes], [5, ['Hemisphere intensity 20 is outside 0–5 — set to 5']]]];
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
