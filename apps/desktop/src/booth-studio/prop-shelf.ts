// The furniture of the shelf as numbers: what there is, how big it is and where it fits. Drawing is in prop-shelf-model.ts.
import type { PropState } from './gen3d-props.js';
import { boothScene, boothStudioPolicy, type BoothDims } from './booth-model.js';
import raw from '../../../../graphs/policies/booth-studio-shelf.yaml';

type Vector = [number, number, number];
type Part = { shape: 'box' | 'cylinder' | 'sphere' | 'leaf'; size: Vector; at: Vector; material: string; picture?: boolean; words?: string; radius?: number; taper?: number; turn?: Vector };
export type ShelfItem = { id: string; size: Vector; parts: Part[] };
export const shelfPolicy = raw as { items: ShelfItem[]; segments: number; leaf_segments: number; painted: string[]; ui: { gap_px: number; row_height_px: number; visible_rows: number }; materials: Record<string, { color: string; roughness: number; metalness: number }>; preview: { width: number; height: number; camera: Vector; distance_factor: number; background: string }; placement: { grid_steps: number; tolerance_m: number; wall_items: string[]; picture_items: string[]; max_triangles: number }; geometry: { bevel_radius: number; bevel_segments: number; picture_inset: number; picture_offset: number }; words: { width: number; font_ratio: number; color: string; background: string } };
export const shelfItems = shelfPolicy.items;

export function findShelfItem(asset: string): ShelfItem | undefined {
  return shelfItems.find(item => `shelf:${item.id}` === asset);
}

const plain = (words: string) => words.toLowerCase().replace(/^shelf:/u, '').replace(/[\s_-]+/gu, '');
/** Furniture by what a person or an AI calls it: its id with or without «shelf:», or its name on the shelf in any language. */
export function shelfItemNamed(asked: string, namesOf: (item: ShelfItem) => readonly string[]): ShelfItem | undefined {
  const wanted = plain(asked);
  return findShelfItem(asked) ?? shelfItems.find(item => [item.id, ...namesOf(item)].some(name => plain(name) === wanted));
}

type Floor = { widthM: number; depthM: number; heightM?: number; form?: BoothDims['form']; noCounter?: BoothDims['noCounter'] };
/** The floor that is taken: the booth's own counter and blocks, and the furniture as it stands. */
export function occupiedFloor(floor: Floor, state: PropState): { x: number; z: number; w: number; d: number }[] {
  const policy = boothStudioPolicy();
  const standing = boothScene({ ...floor, heightM: floor.heightM ?? policy.booth.heightM }, policy).parts.filter(part => ['counter-body', 'central-storage', 'meeting-corner'].includes(part.id));
  return [...standing.map(part => ({ x: part.center[0], z: part.center[2], w: part.size[0], d: part.size[2] })), ...state.props.map(prop => {
    const scale = prop.heightM / (prop.bounds.max[1] - prop.bounds.min[1]);
    const width = (prop.bounds.max[0] - prop.bounds.min[0]) * scale;
    const depth = (prop.bounds.max[2] - prop.bounds.min[2]) * scale;
    const angle = prop.rotationDeg * Math.PI / 180;
    return { ...prop.position, w: Math.abs(Math.cos(angle)) * width + Math.abs(Math.sin(angle)) * depth,
      d: Math.abs(Math.sin(angle)) * width + Math.abs(Math.cos(angle)) * depth };
  })];
}

/** Find a collision-free position before changing state. */
export function shelfPosition(item: { readonly id: string; readonly size: readonly [number, number, number] }, floor: { widthM: number; depthM: number; heightM?: number; form?: BoothDims['form'] }, state: PropState,
  point?: { x: number; z: number }, requestedWall?: string): { x: number; z: number } | undefined {
  const [w, , d] = item.size;
  const policy = boothStudioPolicy();
  const thickness = policy.booth.wallThicknessM;
  const minX = -floor.widthM / 2 + thickness + w / 2, maxX = floor.widthM / 2 - thickness - w / 2;
  const minZ = -floor.depthM / 2 + thickness + d / 2, maxZ = floor.depthM / 2 - d / 2;
  if (minX > maxX || minZ > maxZ) return;
  const occupied = occupiedFloor(floor, state);
  const wall = requestedWall && requestedWall !== 'center' ? requestedWall : shelfPolicy.placement.wall_items.includes(item.id) ? 'back' : undefined;
  const valid = (p: { x: number; z: number }) => p.x >= minX - shelfPolicy.placement.tolerance_m && p.x <= maxX + shelfPolicy.placement.tolerance_m &&
    p.z >= minZ - shelfPolicy.placement.tolerance_m && p.z <= maxZ + shelfPolicy.placement.tolerance_m && occupied.every(o =>
      Math.abs(p.x - o.x) >= (w + o.w) / 2 - shelfPolicy.placement.tolerance_m || Math.abs(p.z - o.z) >= (d + o.d) / 2 - shelfPolicy.placement.tolerance_m);
  if (point) {
    const candidate = wall === 'back' ? { x: point.x, z: minZ } : wall === 'left' ? { x: minX, z: point.z } : wall === 'right' ? { x: maxX, z: point.z } : point;
    return valid(candidate) ? candidate : undefined;
  }
  const steps = shelfPolicy.placement.grid_steps;
  for (let zi = 0; zi <= (wall === 'back' ? 0 : steps); zi++) for (let xi = 0; xi <= (wall === 'left' || wall === 'right' ? 0 : steps); xi++) {
    const candidate = { x: wall === 'right' ? maxX : minX + (maxX - minX) * xi / steps,
      z: minZ + (maxZ - minZ) * zi / steps };
    if (valid(candidate)) return candidate;
  }
}
