import raw from '../../../../graphs/policies/booth-studio-forms.yaml';
import type { BoothDims, BoothScene, BoothStudioPolicy, BoxPart, PanelGeometry, PanelKind } from './booth-model.js';

export type BoothForm = 'row' | 'corner' | 'end' | 'island';
export const formPolicy = raw as {
  version: number;
  min_print_dpi: number;
  panel_offset_m: number;
  picker: { layout: string; button: string; icon: string; counter: string };
  forms: Record<BoothForm, { open: string[]; walls: string[]; surfaces: PanelKind[]; sample: [number, number] }>;
  island: { camera_clearance_m: number; prop_x_ratio: number; prop_z_ratio: number; central_width_ratio: number; central_depth_ratio: number; central_height_ratio: number; sign_width_ratio: number; sign_height_m: number; sign_thickness_m: number; sign_above_m: number; meeting_min_side_m: number; meeting_width_m: number; meeting_depth_m: number; meeting_height_m: number; tower_width_m: number; tower_height_extra_m: number };
};
export const forms = Object.keys(formPolicy.forms) as BoothForm[];
export function isBoothForm(value: unknown): value is BoothForm { return typeof value === 'string' && forms.includes(value as BoothForm); }
export function formPanels(form: BoothForm): readonly { id: string; kind: PanelKind; label: string }[] {
  return formPolicy.forms[form].surfaces.map(id => ({ id, kind: id, label: id }));
}

/** Move a prop that would stand inside the middle block of an island to the nearest free side of it. */
export function clearOfCentre(floor: { widthM: number; depthM: number; form?: string }, half: { x: number; z: number }, at: { x: number; z: number }): { x: number; z: number } {
  if (floor.form !== 'island') return at;
  const reachX = floor.widthM * formPolicy.island.central_width_ratio / 2 + half.x + formPolicy.island.camera_clearance_m;
  const reachZ = floor.depthM * formPolicy.island.central_depth_ratio / 2 + half.z + formPolicy.island.camera_clearance_m;
  if (Math.abs(at.x) >= reachX || Math.abs(at.z) >= reachZ) return at;
  const front = { x: at.x, z: at.z < 0 ? -reachZ : reachZ }, beside = { x: at.x < 0 ? -reachX : reachX, z: at.z };
  const fits = (p: { x: number; z: number }): boolean => Math.abs(p.x) + half.x <= floor.widthM / 2 && Math.abs(p.z) + half.z <= floor.depthM / 2;
  if (fits(front)) return front;
  return fits(beside) ? beside : at;
}

/** Add the form's structures and printable faces to the same geometry used by the page. */
export function shapeBooth(base: BoothScene, form: BoothForm, policy: BoothStudioPolicy): BoothScene {
  const spec = formPolicy.forms[form];
  const { widthM: w, depthM: d, heightM: h } = base.dims;
  const parts = base.parts.filter(part => !['back-wall', 'left-wall', 'right-wall'].includes(part.id) || spec.walls.includes(part.id.replace('-wall', '')))
    .filter(part => form !== 'island' || part.id !== 'fascia-board');
  // Where a side wall is taken out, a post carries that end of the name board.
  const t = policy.booth.wallThicknessM;
  if (form !== 'island') for (const [side, x] of [['left', -1], ['right', 1]] as const) {
    if (!spec.walls.includes(side)) parts.push({ id: `post-${side}`, center: [x * (w - t) / 2, h / 2, (d - t) / 2], size: [t, h, t], color: 'wall' });
  }
  const panels = base.panels.filter(panel => spec.surfaces.includes(panel.kind));
  const offset = formPolicy.panel_offset_m;
  panels.push({ id: 'floor', kind: 'floor', label: 'floor', center: [0, offset, 0], size: [w, d], rotationY: 0, rotationX: -Math.PI / 2 });
  if (form === 'island') {
    const a = formPolicy.island;
    const cw = w * a.central_width_ratio, cd = d * a.central_depth_ratio, ch = h * a.central_height_ratio;
    const sw = w * a.sign_width_ratio, sy = h + a.sign_above_m;
    parts.push({ id: 'central-storage', center: [0, ch / 2, 0], size: [cw, ch, cd], color: 'wall' });
    parts.push({ id: 'hanging-sign', center: [0, sy, 0], size: [sw, a.sign_height_m, a.sign_thickness_m], color: 'wall' });
    for (const x of [-1, 1]) parts.push({ id: `tower-${x}`, center: [x * sw / 2, (h + a.tower_height_extra_m) / 2, 0], size: [a.tower_width_m, h + a.tower_height_extra_m, a.tower_width_m], color: 'counter' });
    if (Math.min(w, d) >= a.meeting_min_side_m) parts.push({ id: 'meeting-corner', center: [w / 3, a.meeting_height_m / 2, -d / 3], size: [a.meeting_width_m, a.meeting_height_m, a.meeting_depth_m], color: 'counter' });
    panels.push(
      { id: 'central-front', kind: 'central-front', label: 'central-front', center: [0, ch / 2, cd / 2 + offset], size: [cw, ch], rotationY: 0 },
      { id: 'central-back', kind: 'central-back', label: 'central-back', center: [0, ch / 2, -cd / 2 - offset], size: [cw, ch], rotationY: Math.PI },
      { id: 'sign', kind: 'sign', label: 'sign', center: [0, sy, a.sign_thickness_m / 2 + offset], size: [sw, a.sign_height_m], rotationY: 0 },
    );
  }
  return { ...base, parts, panels };
}
