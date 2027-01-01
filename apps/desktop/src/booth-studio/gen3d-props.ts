import pack from '../../../../graphs/policies/booth-studio-gen3d.yaml';
import { clearOfCentre } from './booth-forms.js';
import { freePlace, standUnder, usualHeightM } from './prop-sizes.js';

export function parsePropPolicy(raw: unknown) {
  const { props } = (raw ?? {}) as { props?: Record<string, unknown> };
  const read = (key: string, integer = false): number => {
    const value = props?.[key];
    if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0 || (integer && !Number.isSafeInteger(value))) {
      throw new Error(`booth-studio-gen3d.yaml: invalid props.${key}`);
    }
    return value;
  };
  const minHeightM = read('min_height_m');
  const defaultHeightM = read('default_height_m');
  const maxHeightM = read('max_height_m');
  if (minHeightM > defaultHeightM || defaultHeightM > maxHeightM) {
    throw new Error('booth-studio-gen3d.yaml: prop heights must be ordered');
  }
  return {
    minHeightM, defaultHeightM, maxHeightM,
    maxBytes: read('max_glb_mb', true) * 1_000_000,
    warnFaces: read('warn_faces', true),
    maxCount: read('max_count', true),
    rotationStepDeg: read('rotation_step_deg', true),
  };
}

export const propPolicy = parsePropPolicy(pack);
const fullTurnDeg = 360;
const halfTurnDeg = fullTurnDeg / 2;
const magic = new TextEncoder().encode('glTF');
type Vec3 = readonly [number, number, number];
export type PropBounds = { min: Vec3; max: Vec3 };
type Floor = { widthM: number; depthM: number; form?: string };
type Position = { x: number; z: number };
type FileError = 'error.propExtension' | 'error.propSize' | 'error.propMagic';
type PropStatus = {
  level: 'error' | 'info';
  key: FileError | 'error.propLoad' | 'error.propCount' | 'error.propHeight' |
    'status.propAdded' | 'status.propHeavy' | 'status.propClamped' | 'status.propHeightClamped' |
    'status.propMoved' | 'status.propResized' | 'status.propRotated' | 'status.propRemoved';
  vars?: Readonly<Record<string, number>>;
};

const clamp = (value: number, min: number, max: number): number => Math.max(min, Math.min(max, value));

export function checkGlb(name: string, size: number, signature?: Uint8Array): FileError | null {
  if (!/\.glb$/iu.test(name)) return 'error.propExtension';
  if (size > propPolicy.maxBytes) return 'error.propSize';
  if (signature && !magic.every((byte, index) => signature[index] === byte)) return 'error.propMagic';
  return null;
}

export async function readPropGlb(file: Pick<File, 'name' | 'size' | 'arrayBuffer'>): Promise<
  { ok: true; bytes: ArrayBuffer } | { ok: false; status: PropStatus }
> {
  const metadataError = checkGlb(file.name, file.size);
  if (metadataError) return { ok: false, status: { level: 'error', key: metadataError } };
  const bytes = await file.arrayBuffer();
  const key = checkGlb(file.name, bytes.byteLength, new Uint8Array(bytes));
  return key ? { ok: false, status: { level: 'error', key } } : { ok: true, bytes };
}

export function placeProp(bounds: PropBounds, heightM: number, floor: Floor, position: Position, rotationDeg: number, name?: string) {
  const [minX, minY, minZ] = bounds.min;
  const [maxX, maxY, maxZ] = bounds.max;
  const scale = heightM / (maxY - minY);
  const width = (maxX - minX) * scale;
  const depth = (maxZ - minZ) * scale;
  const stand = name === undefined ? null : standUnder(name, heightM, { widthM: width, depthM: depth });
  const wide = Math.max(width, stand?.sideM ?? 0), deep = Math.max(depth, stand?.sideM ?? 0);
  const rotationRad = rotationDeg * Math.PI / halfTurnDeg;
  const cos = Math.abs(Math.cos(rotationRad));
  const sin = Math.abs(Math.sin(rotationRad));
  const limitX = Math.max(0, (floor.widthM - (wide * cos + deep * sin)) / 2);
  const limitZ = Math.max(0, (floor.depthM - (wide * sin + deep * cos)) / 2);
  const halfX = (wide * cos + deep * sin) / 2, halfZ = (wide * sin + deep * cos) / 2;
  const { x, z } = clearOfCentre(floor, { x: halfX, z: halfZ }, { x: clamp(position.x, -limitX, limitX), z: clamp(position.z, -limitZ, limitZ) });
  return {
    scale, x, y: -minY * scale + (stand?.heightM ?? 0), z, rotationRad, stand,
    halfX, halfZ,
    centerX: (minX + maxX) / 2,
    centerZ: (minZ + maxZ) / 2,
    clamped: x !== position.x || z !== position.z,
  };
}

type Prop = {
  id: string;
  name: string;
  shelfId?: string;
  bounds: PropBounds;
  heightM: number;
  rotationDeg: number;
  position: Position;
};

export type PropState = { props: readonly Prop[]; selectedId: string | null };
export type PropAction =
  | { type: 'add'; id: string; name: string; shelfId?: string; bounds: PropBounds; faces: number; heightM?: number; insteadOf?: string }
  | { type: 'select'; id: string | null }
  | { type: 'move'; id: string; position: Position }
  | { type: 'set-height'; id: string; heightM: number }
  | { type: 'rotate' | 'remove'; id: string }
  | { type: 'fit-floor' };
type PropResult = { state: PropState; status: PropStatus | null };

export const initialPropState = (): PropState => ({ props: [], selectedId: null });

export function propReducer(state: PropState, action: PropAction, floor: Floor): PropResult {
  const same = { state, status: null };
  const info = (next: PropState, key: PropStatus['key']): PropResult => ({ state: next, status: { level: 'info', key } });
  const error = (key: PropStatus['key'], vars?: PropStatus['vars']): PropResult => ({ state, status: { level: 'error', key, ...(vars ? { vars } : {}) } });
  const height = (value: number): number => clamp(value, propPolicy.minHeightM, propPolicy.maxHeightM);
  const fit = (prop: Prop) => placeProp(prop.bounds, prop.heightM, floor, prop.position, prop.rotationDeg, prop.name);
  if (action.type === 'fit-floor') {
    const props = state.props.map(prop => {
      const { x, z, clamped } = fit(prop);
      return clamped ? { ...prop, position: { x, z } } : prop;
    });
    return props.some((prop, i) => prop !== state.props[i]) ? info({ ...state, props }, 'status.propClamped') : same;
  }
  const current = state.props.find(prop => prop.id === action.id);
  if (action.type === 'select') {
    return action.id === null || current ? { state: { ...state, selectedId: action.id }, status: null } : same;
  }
  if (action.type === 'add') {
    if (current) return same;
    const held = state.props.find(prop => prop.id === action.insteadOf), others = state.props.filter(prop => prop !== held);
    if (others.length >= propPolicy.maxCount) return error('error.propCount', { max: propPolicy.maxCount });
    const { min, max } = action.bounds;
    if (![...min, ...max].every(Number.isFinite) || max.some((v, i) => !Number.isFinite(v - min[i]) || v < min[i]) || max[1] <= min[1]) {
      return error('error.propLoad');
    }
    const requested = action.heightM ?? usualHeightM(action.name, action.bounds);
    if (!Number.isFinite(requested)) return error('error.propHeight');
    const asked: Prop = { id: action.id, name: action.name, shelfId: action.shelfId, bounds: action.bounds, heightM: height(requested), rotationDeg: 0, position: { x: 0, z: 0 } };
    if (!Number.isFinite(fit(asked).scale)) return error('error.propLoad');
    const prop: Prop = { ...asked, position: held ? held.position : freePlace(floor, others.map(fit), (x, z) => fit({ ...asked, position: { x, z } })) };
    const key = action.faces > propPolicy.warnFaces ? 'status.propHeavy' : prop.heightM !== requested ? 'status.propHeightClamped' : 'status.propAdded';
    return info({ props: [...others, prop], selectedId: prop.id }, key);
  }
  if (!current) return same;
  if (action.type === 'remove') {
    return info({ props: state.props.filter(prop => prop !== current), selectedId: state.selectedId === current.id ? null : state.selectedId }, 'status.propRemoved');
  }
  let next = { ...current };
  let key: PropStatus['key'];
  switch (action.type) {
    case 'move':
      if (!Number.isFinite(action.position.x) || !Number.isFinite(action.position.z)) return same;
      next.position = action.position;
      key = 'status.propMoved';
      break;
    case 'set-height':
      if (!Number.isFinite(action.heightM)) return error('error.propHeight');
      next.heightM = height(action.heightM);
      key = next.heightM === action.heightM ? 'status.propResized' : 'status.propHeightClamped';
      break;
    case 'rotate':
      next.rotationDeg = (next.rotationDeg + propPolicy.rotationStepDeg) % fullTurnDeg;
      key = 'status.propRotated';
      break;
  }
  const { x, z, clamped, scale } = fit(next);
  if (!Number.isFinite(scale)) return error('error.propLoad');
  next = { ...next, position: { x, z } };
  return info({ ...state, props: state.props.map(prop => prop === current ? next : prop) }, clamped ? 'status.propClamped' : key);
}

export function handlePropEvent(event: { type: 'booth.prop.requested'; action: PropAction }, state: PropState, floor: Floor): PropResult {
  return propReducer(state, event.action, floor);
}

/** Both viewport and PNG renders draw these transforms in the shared scene. */
export function propRenderPlan(state: PropState, floor: Floor) {
  return state.props.map(prop => ({
    id: prop.id,
    ...placeProp(prop.bounds, prop.heightM, floor, prop.position, prop.rotationDeg, prop.name),
  }));
}
