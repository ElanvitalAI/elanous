import pack from '../../../../graphs/policies/booth-studio-lighting.yaml';
import { boothScene, type BoothDims, type Vec3 } from './booth-model.js';

type Light = { color: string; intensity: number };
type Preset = { id: string; exposure: number; environment: number; surroundings: number; signs: number; hemisphere: { sky: string; ground: string; intensity: number }; sun: Light & { position: Vec3 }; spot?: Light & { angleDeg: number; penumbra: number } };
export type LightingPolicy = { intensity: { min: number; max: number }; spotGeometry: { insetDepthRatio: number; heightOffsetM: number; distanceDepthRatio: number; distanceTargetRatio: number }; presets: readonly Preset[] };
export type LightingRig = { presetId: string; exposure: number; environment: number; surroundings: number; signs: number; hemisphere: Preset['hemisphere']; sun: Preset['sun']; spots: Array<Light & { panelId: string; position: Vec3; target: Vec3; angleDeg: number; penumbra: number; distanceM: number }> };
export type LightingResult = { ok: true; rig: LightingRig; notes: string[] } | { ok: false; reason: string; notes: string[] };

type Raw = Record<string, unknown>;
const object = (v: unknown): Raw => { if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('booth-studio-lighting.yaml: expected mapping'); return v as Raw; };
const number = (v: unknown): number => { if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error('booth-studio-lighting.yaml: expected finite number'); return v; };
const text = (v: unknown): string => { if (typeof v !== 'string' || !v.trim()) throw new Error('booth-studio-lighting.yaml: expected string'); return v; };
const color = (v: unknown): string => { const s = text(v); if (!/^#[0-9a-f]{6}$/i.test(s)) throw new Error('booth-studio-lighting.yaml: invalid color'); return s; };
const vector = (v: unknown): Vec3 => { if (!Array.isArray(v) || v.length !== 3) throw new Error('booth-studio-lighting.yaml: invalid vector'); return [number(v[0]), number(v[1]), number(v[2])]; };
export function parseLightingPolicy(raw: unknown): LightingPolicy {
  const root = object(raw), range = object(root.intensity), geometry = object(root.spot_geometry);
  if (root.version !== 1 || !Array.isArray(root.presets) || root.presets.length === 0) throw new Error('booth-studio-lighting.yaml: invalid version or presets');
  const intensity = { min: number(range.min), max: number(range.max) };
  const spotGeometry = { insetDepthRatio: number(geometry.inset_depth_ratio), heightOffsetM: number(geometry.height_offset_m), distanceDepthRatio: number(geometry.distance_depth_ratio), distanceTargetRatio: number(geometry.distance_target_ratio) };
  if (intensity.min < 0 || intensity.min > intensity.max || spotGeometry.insetDepthRatio <= 0 || spotGeometry.insetDepthRatio >= 0.5 || spotGeometry.heightOffsetM < 0 || spotGeometry.distanceDepthRatio <= 0 || spotGeometry.distanceTargetRatio <= 1) throw new Error('booth-studio-lighting.yaml: invalid limits or geometry');
  const ids = new Set<string>();
  const presets = root.presets.map((item): Preset => {
    const p = object(item), h = object(p.hemisphere), s = object(p.sun), id = text(p.id), exposure = number(p.exposure), environment = number(p.environment), surroundings = number(p.surroundings), signs = number(p.signs);
    if (environment < 0 || signs < 0 || signs > 1 || surroundings <= 0 || surroundings > 1) throw new Error('booth-studio-lighting.yaml: invalid environment, surroundings or signs');
    if (ids.has(id) || exposure <= 0) throw new Error('booth-studio-lighting.yaml: duplicate id or invalid exposure');
    ids.add(id);
    const result: Preset = { id, exposure, environment, surroundings, signs, hemisphere: { sky: color(h.sky), ground: color(h.ground), intensity: number(h.intensity) }, sun: { color: color(s.color), intensity: number(s.intensity), position: vector(s.position) } };
    if (p.spot !== undefined) { const spot = object(p.spot); result.spot = { color: color(spot.color), intensity: number(spot.intensity), angleDeg: number(spot.angle_deg), penumbra: number(spot.penumbra) }; if (result.spot.angleDeg <= 0 || result.spot.angleDeg > 90 || result.spot.penumbra < 0 || result.spot.penumbra > 1) throw new Error('booth-studio-lighting.yaml: invalid spot'); }
    return result;
  });
  for (const id of ['exhibition-hall', 'warm', 'evening-spot', 'daylight']) if (!ids.has(id)) throw new Error(`booth-studio-lighting.yaml: missing ${id}`);
  if (!presets.find(p => p.id === 'evening-spot')?.spot) throw new Error('booth-studio-lighting.yaml: evening-spot needs spot');
  return { intensity, spotGeometry, presets };
}
const defaultPolicy = parseLightingPolicy(pack);
export function lightingPolicy(): LightingPolicy { return defaultPolicy; }
export function listLightingPresets(policy: LightingPolicy = defaultPolicy): string[] { return policy.presets.map(p => p.id); }
export function lightingRig(presetId: string, dims: BoothDims, policy: LightingPolicy = defaultPolicy): LightingResult {
  const p = policy.presets.find(item => item.id === presetId);
  if (!p) return { ok: false, reason: `Unknown lighting preset: ${presetId}`, notes: [] };
  if (![dims.widthM, dims.depthM, dims.heightM].every(n => Number.isFinite(n) && n > 0)) return { ok: false, reason: 'Booth dimensions must be positive finite numbers', notes: [] };
  const notes: string[] = [];
  const clamp = (label: string, n: number): number => { const value = Math.min(policy.intensity.max, Math.max(policy.intensity.min, n)); if (value !== n) notes.push(`${label} intensity ${n} is outside ${policy.intensity.min}–${policy.intensity.max} — set to ${value}`); return value; };
  const hemisphere = { ...p.hemisphere, intensity: clamp('Hemisphere', p.hemisphere.intensity) };
  const sun = { ...p.sun, position: [...p.sun.position] as Vec3, intensity: clamp('Sun', p.sun.intensity) };
  const spots: LightingRig['spots'] = [];
  if (p.spot) {
    const intensity = clamp('Spot', p.spot.intensity);
    for (const panel of boothScene(dims).panels.filter(panel => panel.kind === 'back' || panel.kind === 'fascia')) {
      const position: Vec3 = [panel.center[0], dims.heightM + policy.spotGeometry.heightOffsetM, (panel.kind === 'back' ? -1 : 1) * dims.depthM * (0.5 - policy.spotGeometry.insetDepthRatio)];
      const target = panel.center;
      const targetDistance = Math.hypot(position[0] - target[0], position[1] - target[1], position[2] - target[2]);
      spots.push({ panelId: panel.id, position, target: [...target], color: p.spot.color, intensity, angleDeg: p.spot.angleDeg, penumbra: p.spot.penumbra, distanceM: Math.max(dims.depthM * policy.spotGeometry.distanceDepthRatio, targetDistance * policy.spotGeometry.distanceTargetRatio) });
    }
  }
  return { ok: true, rig: { presetId, exposure: p.exposure, environment: p.environment, surroundings: p.surroundings, signs: p.signs, hemisphere, sun, spots }, notes };
}
export function handleLightingEvent(event: { type: 'booth.lighting.requested'; presetId: string; dims: BoothDims }, policy: LightingPolicy = defaultPolicy): LightingResult {
  return lightingRig(event.presetId, event.dims, policy);
}
