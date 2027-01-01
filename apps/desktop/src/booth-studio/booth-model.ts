// BOOTH-STUDIO-M1 — the pure rules of Booth Studio (내부 문서 `BOOTH-STUDIO` §4): the policy pack
// (graphs/policies/booth-studio.yaml), the booth's geometry in metres, the studio state (which picture is on which panel),
// image checks, texture fit and the export file name. No Electron, no DOM, no three.js — the renderer (renderer.ts) draws
// what this file describes, and tests / the sim scene read the same description without a display.

import policyPack from '../../../../graphs/policies/booth-studio.yaml';
import studioPolicy from '../../../../graphs/policies/studio-mcp.yaml';
import { formPanels, formPolicy, isBoothForm, shapeBooth, type BoothForm } from './booth-forms.js';
import { atelierProduct, type AtelierLocale, type AtelierProduct } from './atelier-product.js';
import { boothStrings } from './booth-strings.js';

export type PanelKind = 'back' | 'left' | 'right' | 'fascia' | 'counter' | 'floor' | 'central-front' | 'central-back' | 'sign';
export type Vec3 = readonly [number, number, number];

export interface BoothDims {
  readonly widthM: number;
  readonly depthM: number;
  readonly heightM: number;
  readonly form?: BoothForm;
  /** The booth's own reception counter was taken out. */
  readonly noCounter?: true;
}

export interface BoothStudioPolicy {
  readonly window: { readonly title: string; readonly widthPx: number; readonly heightPx: number; readonly minWidthPx: number; readonly minHeightPx: number; readonly partition: string };
  readonly booth: BoothDims & {
    readonly wallThicknessM: number;
    readonly floorThicknessM: number;
    readonly limits: { readonly minSideM: number; readonly maxSideM: number; readonly minHeightM: number; readonly maxHeightM: number };
    readonly fasciaHeightM: number;
    readonly counter: { readonly widthM: number; readonly heightM: number; readonly depthM: number; readonly insetFromFrontM: number };
  };
  readonly panels: readonly { readonly id: string; readonly label: string; readonly kind: PanelKind }[];
  readonly colors: { readonly background: string; readonly floor: string; readonly wall: string; readonly counter: string; readonly selection: string };
  readonly images: { readonly accept: readonly string[]; readonly maxBytes: number; readonly maxTexturePx: number };
  readonly camera: {
    readonly fovDeg: number;
    readonly frameMargin: number;
    readonly presets: Readonly<Record<CameraView, CameraDirection>>;
    readonly orbitAzimuthDeg: number;
    readonly orbitMinDistanceFactor: number;
    readonly orbitMaxDistanceFactor: number;
    readonly orbitPanBoundsFactor: number;
    readonly topShadows: boolean;
  };
  readonly export: {
    readonly widthPx: number; readonly heightPx: number; readonly fileName: string;
    /** «Export views»: the camera presets rendered in turn, their file-name template ({view}) and the Downloads sub-folder. */
    readonly views: readonly CameraView[]; readonly viewFileName: string; readonly saveFolder: string;
  };
}

interface CameraDirection {
  readonly azimuthDeg: number;
  readonly elevationDeg: number;
}

export type CameraView = 'corner' | 'front' | 'top';
const CAMERA_VIEWS: readonly CameraView[] = ['corner', 'front', 'top'];

// Read lazily: eager access creates a temporal-dead-zone failure in the bundled renderer.
const panelKinds = (): readonly string[] => (studioPolicy as { app_bridge: { panels: readonly string[] } }).app_bridge.panels;
const HEX = /^#[0-9a-f]{6}$/iu;

type Raw = Record<string, unknown>;
function obj(v: unknown, at: string): Raw {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new Error(`booth-studio.yaml: ${at} must be a mapping`);
  return v as Raw;
}
function num(v: unknown, at: string, min = Number.MIN_VALUE): number {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < min) throw new Error(`booth-studio.yaml: ${at} must be a number ≥ ${min}`);
  return v;
}
function str(v: unknown, at: string): string {
  if (typeof v !== 'string' || v.trim() === '') throw new Error(`booth-studio.yaml: ${at} must be a non-empty string`);
  return v;
}
function color(v: unknown, at: string): string {
  const s = str(v, at);
  if (!HEX.test(s)) throw new Error(`booth-studio.yaml: ${at} must be #rrggbb`);
  return s;
}
function cameraDirection(raw: unknown, at: string, orbitAzimuthDeg: number): CameraDirection {
  const direction = obj(raw, at);
  const azimuthDeg = num(direction.azimuth_deg, `${at}.azimuth_deg`, -orbitAzimuthDeg);
  const elevationDeg = num(direction.elevation_deg, `${at}.elevation_deg`, 0);
  if (azimuthDeg > orbitAzimuthDeg || elevationDeg >= 90) {
    throw new Error(`booth-studio.yaml: ${at} must face the open front with elevation < 90°`);
  }
  return { azimuthDeg, elevationDeg };
}

/** Parse the policy pack. Throws on anything malformed — the studio never opens on guessed numbers. */
export function parseBoothStudioPolicy(raw: unknown, product: AtelierProduct = atelierProduct, locale: AtelierLocale = boothStrings.default_locale): BoothStudioPolicy {
  const root = obj(raw, 'root');
  if (root.version !== 1) throw new Error('booth-studio.yaml: version must be 1');
  const w = obj(root.window, 'window');
  const b = obj(root.booth, 'booth');
  const lim = obj(b.limits, 'booth.limits');
  const ctr = obj(b.counter, 'booth.counter');
  const c = obj(root.colors, 'colors');
  const img = obj(root.images, 'images');
  const cam = obj(root.camera, 'camera');
  const pre = obj(cam.presets, 'camera.presets');
  const fovDeg = num(cam.fov_deg, 'camera.fov_deg', 1);
  if (fovDeg >= 180) throw new Error('booth-studio.yaml: camera.fov_deg must be < 180');
  const frameMargin = num(cam.frame_margin, 'camera.frame_margin');
  if (frameMargin >= 0.5) throw new Error('booth-studio.yaml: camera.frame_margin must be < 0.5');
  const orbitAzimuthDeg = num(cam.orbit_azimuth_deg, 'camera.orbit_azimuth_deg');
  if (orbitAzimuthDeg >= 90) throw new Error('booth-studio.yaml: camera.orbit_azimuth_deg must be < 90');
  const orbitMinDistanceFactor = num(cam.orbit_min_distance_factor, 'camera.orbit_min_distance_factor');
  const orbitMaxDistanceFactor = num(cam.orbit_max_distance_factor, 'camera.orbit_max_distance_factor', 1);
  if (orbitMinDistanceFactor > 1) throw new Error('booth-studio.yaml: camera.orbit_min_distance_factor must be ≤ 1');
  const orbitPanBoundsFactor = num(cam.orbit_pan_bounds_factor, 'camera.orbit_pan_bounds_factor');
  if (orbitPanBoundsFactor > 1) throw new Error('booth-studio.yaml: camera.orbit_pan_bounds_factor must be ≤ 1');
  if (typeof cam.top_shadows !== 'boolean') throw new Error('booth-studio.yaml: camera.top_shadows must be a boolean');
  const ex = obj(root.export, 'export');
  if (!Array.isArray(root.panels) || root.panels.length === 0) throw new Error('booth-studio.yaml: panels must be a non-empty list');
  const seen = new Set<string>();
  const panels = root.panels.map((p, i) => {
    const row = obj(p, `panels[${i}]`);
    const id = str(row.id, `panels[${i}].id`);
    const kind = str(row.kind, `panels[${i}].kind`) as PanelKind;
    if (!panelKinds().includes(kind)) throw new Error(`booth-studio.yaml: panels[${i}].kind must be one of ${panelKinds().join(', ')}`);
    if (seen.has(id)) throw new Error(`booth-studio.yaml: duplicate panel id ${id}`);
    seen.add(id);
    return { id, label: str(row.label, `panels[${i}].label`), kind };
  });
  const limits = {
    minSideM: num(lim.min_side_m, 'booth.limits.min_side_m'),
    maxSideM: num(lim.max_side_m, 'booth.limits.max_side_m'),
    minHeightM: num(lim.min_height_m, 'booth.limits.min_height_m'),
    maxHeightM: num(lim.max_height_m, 'booth.limits.max_height_m'),
  };
  if (limits.minSideM > limits.maxSideM || limits.minHeightM > limits.maxHeightM) throw new Error('booth-studio.yaml: booth.limits min > max');
  const accept = Array.isArray(img.accept) ? img.accept.map((a, i) => str(a, `images.accept[${i}]`)) : [];
  if (accept.length === 0) throw new Error('booth-studio.yaml: images.accept must list at least one type');
  const fileName = str(ex.file_name, 'export.file_name');
  if (!fileName.endsWith('.png')) throw new Error('booth-studio.yaml: export.file_name must end with .png');
  const views = Array.isArray(ex.views) ? ex.views.map((v, i) => str(v, `export.views[${i}]`) as CameraView) : [];
  if (views.length === 0 || views.some((v) => !CAMERA_VIEWS.includes(v)) || new Set(views).size !== views.length) {
    throw new Error(`booth-studio.yaml: export.views must list distinct views from ${CAMERA_VIEWS.join(', ')}`);
  }
  const viewFileName = str(ex.view_file_name, 'export.view_file_name');
  if (!viewFileName.endsWith('.png') || !viewFileName.includes('{view}')) throw new Error('booth-studio.yaml: export.view_file_name must contain {view} and end with .png');
  return {
    window: {
      title: product.displayName(locale),
      widthPx: num(w.width_px, 'window.width_px', 1), heightPx: num(w.height_px, 'window.height_px', 1),
      minWidthPx: num(w.min_width_px, 'window.min_width_px', 1), minHeightPx: num(w.min_height_px, 'window.min_height_px', 1),
      partition: str(w.partition, 'window.partition'),
    },
    booth: {
      widthM: num(b.width_m, 'booth.width_m'), depthM: num(b.depth_m, 'booth.depth_m'), heightM: num(b.wall_height_m, 'booth.wall_height_m'),
      wallThicknessM: num(b.wall_thickness_m, 'booth.wall_thickness_m'), floorThicknessM: num(b.floor_thickness_m, 'booth.floor_thickness_m'),
      limits,
      fasciaHeightM: num(b.fascia_height_m, 'booth.fascia_height_m'),
      counter: {
        widthM: num(ctr.width_m, 'booth.counter.width_m'), heightM: num(ctr.height_m, 'booth.counter.height_m'),
        depthM: num(ctr.depth_m, 'booth.counter.depth_m'), insetFromFrontM: num(ctr.inset_from_front_m, 'booth.counter.inset_from_front_m', 0),
      },
    },
    panels,
    colors: {
      background: color(c.background, 'colors.background'), floor: color(c.floor, 'colors.floor'), wall: color(c.wall, 'colors.wall'),
      counter: color(c.counter, 'colors.counter'), selection: color(c.selection, 'colors.selection'),
    },
    images: { accept, maxBytes: num(img.max_bytes, 'images.max_bytes', 1), maxTexturePx: num(img.max_texture_px, 'images.max_texture_px', 1) },
    camera: {
      fovDeg, frameMargin, orbitAzimuthDeg, orbitMinDistanceFactor, orbitMaxDistanceFactor, orbitPanBoundsFactor, topShadows: cam.top_shadows,
      presets: {
        corner: cameraDirection(pre.corner, 'camera.presets.corner', orbitAzimuthDeg),
        front: cameraDirection(pre.front, 'camera.presets.front', orbitAzimuthDeg),
        top: cameraDirection(pre.top, 'camera.presets.top', orbitAzimuthDeg),
      },
    },
    export: { widthPx: num(ex.width_px, 'export.width_px', 1), heightPx: num(ex.height_px, 'export.height_px', 1), fileName, views, viewFileName, saveFolder: product.saveFolder(locale) },
  };
}

let cached: BoothStudioPolicy | null = null;
/** The shipped pack (graphs/policies/booth-studio.yaml). */
export function boothStudioPolicy(product: AtelierProduct = atelierProduct, locale: AtelierLocale = boothStrings.default_locale): BoothStudioPolicy {
  if (product !== atelierProduct || locale !== boothStrings.default_locale) return parseBoothStudioPolicy(policyPack, product, locale);
  cached ??= parseBoothStudioPolicy(policyPack);
  return cached;
}

/** The booth size the studio opens with. */
export function defaultDims(policy: BoothStudioPolicy = boothStudioPolicy()): BoothDims {
  return { widthM: policy.booth.widthM, depthM: policy.booth.depthM, heightM: policy.booth.heightM };
}

const round2 = (n: number): number => Math.round(n * 100) / 100;

/** Clamp typed sizes into the policy limits. `notes` = one English line per value that was changed (shown in the status line). */
export function clampDims(input: { widthM: number; depthM: number; heightM: number }, policy: BoothStudioPolicy = boothStudioPolicy()): { dims: BoothDims; notes: string[]; noteMsgs: StatusMsg[] } {
  const { minSideM, maxSideM, minHeightM, maxHeightM } = policy.booth.limits;
  const notes: string[] = [];
  const noteMsgs: StatusMsg[] = [];
  const fix = (label: string, labelKey: string, v: number, lo: number, hi: number, fallback: number): number => {
    if (!Number.isFinite(v)) {
      notes.push(`${label} was not a number — kept ${fallback} m`);
      noteMsgs.push({ key: 'status.notNumber', vars: { label: labelKey, fallback } });
      return fallback;
    }
    const out = round2(Math.min(hi, Math.max(lo, v)));
    if (out !== round2(v)) {
      notes.push(`${label} ${round2(v)} m is outside ${lo}–${hi} m — set to ${out} m`);
      noteMsgs.push({ key: 'status.clamped', vars: { label: labelKey, value: round2(v), min: lo, max: hi, out } });
    }
    return out;
  };
  const d = defaultDims(policy);
  return {
    dims: {
      widthM: fix('Width', 'ui.width', input.widthM, minSideM, maxSideM, d.widthM),
      depthM: fix('Depth', 'ui.depth', input.depthM, minSideM, maxSideM, d.depthM),
      heightM: fix('Wall height', 'ui.wallHeight', input.heightM, minHeightM, maxHeightM, d.heightM),
    },
    notes,
    noteMsgs,
  };
}

/** One surface a picture can go on. Centre in metres (origin = floor centre · +x right · +y up · +z toward the visitor). */
export interface PanelGeometry {
  readonly id: string;
  readonly label: string;
  readonly kind: PanelKind;
  readonly center: Vec3;
  /** Width × height of the picture surface, metres. */
  readonly size: readonly [number, number];
  /** Rotation about +y, radians — the picture faces +z after this rotation. */
  readonly rotationY: number;
  readonly rotationX?: number;
}

/** Solid parts drawn plain (walls behind the pictures, floor, counter body). */
export interface BoxPart {
  readonly id: string;
  readonly center: Vec3;
  readonly size: Vec3;
  readonly color: 'floor' | 'wall' | 'counter';
}

export interface BoothScene {
  readonly dims: BoothDims;
  readonly parts: readonly BoxPart[];
  readonly panels: readonly PanelGeometry[];
}

/** Lift a picture this far off its wall so it never z-fights the wall face. */
export const PANEL_OFFSET_M = 0.002;

/** The booth as boxes and picture surfaces, in real metres. */
export function boothScene(dims: BoothDims, policy: BoothStudioPolicy = boothStudioPolicy()): BoothScene {
  const { widthM: w, depthM: d, heightM: h } = dims;
  const t = policy.booth.wallThicknessM;
  const ft = policy.booth.floorThicknessM;
  const fh = Math.min(policy.booth.fasciaHeightM, h / 4);
  const c = policy.booth.counter;
  const cw = Math.min(c.widthM, w - 2 * t);
  const ch = Math.min(c.heightM, h - fh);
  const cd = Math.min(c.depthM, d / 3);
  const cx = round2(-w / 4);
  const cz = d / 2 - c.insetFromFrontM - cd / 2;
  const parts: BoxPart[] = [
    { id: 'floor', center: [0, -ft / 2, 0], size: [w, ft, d], color: 'floor' },
    { id: 'back-wall', center: [0, h / 2, -d / 2 + t / 2], size: [w, h, t], color: 'wall' },
    { id: 'left-wall', center: [-w / 2 + t / 2, h / 2, 0], size: [t, h, d], color: 'wall' },
    { id: 'right-wall', center: [w / 2 - t / 2, h / 2, 0], size: [t, h, d], color: 'wall' },
    { id: 'fascia-board', center: [0, h - fh / 2, d / 2 - t / 2], size: [w - 2 * t, fh, t], color: 'wall' },
    { id: 'counter-body', center: [cx, ch / 2, cz], size: [cw, ch, cd], color: 'counter' },
  ];
  const place = (kind: Exclude<PanelKind, 'floor' | 'central-front' | 'central-back' | 'sign'>): Omit<PanelGeometry, 'id' | 'label' | 'kind'> => {
    switch (kind) {
      case 'back': return { center: [0, h / 2, -d / 2 + t + PANEL_OFFSET_M], size: [w - 2 * t, h], rotationY: 0 };
      case 'left': return { center: [-w / 2 + t + PANEL_OFFSET_M, h / 2, t / 2], size: [d - t, h], rotationY: Math.PI / 2 };
      case 'right': return { center: [w / 2 - t - PANEL_OFFSET_M, h / 2, t / 2], size: [d - t, h], rotationY: -Math.PI / 2 };
      case 'fascia': return { center: [0, h - fh / 2, d / 2 + PANEL_OFFSET_M], size: [w - 2 * t, fh], rotationY: 0 };
      case 'counter': return { center: [cx, ch / 2, cz + cd / 2 + PANEL_OFFSET_M], size: [cw, ch], rotationY: 0 };
    }
  };
  const panels = policy.panels.flatMap((p) => {
    const geometry = place(p.kind as Exclude<PanelKind, 'floor' | 'central-front' | 'central-back' | 'sign'>);
    return geometry ? [{ id: p.id, label: p.label, kind: p.kind, ...geometry }] : [];
  });
  const standing = dims.noCounter ? { parts: parts.filter((p) => p.id !== 'counter-body'), panels: panels.filter((p) => p.kind !== 'counter') } : { parts, panels };
  return shapeBooth({ dims, ...standing }, dims.form ?? 'row', policy);
}

// ── Studio state ────────────────────────────────────────────────────────────────────────────────────────────────────────

export type PanelFit = 'cover' | 'contain';

export interface PanelAssignment {
  /** Asset id (an entry of `assets`) or null = plain wall. */
  readonly assetId: string | null;
  readonly fit: PanelFit;
}

export interface StudioAsset {
  readonly id: string;
  readonly name: string;
  readonly widthPx: number;
  readonly heightPx: number;
  /** Lines drawn here with their letter height (reading.ts). A picture from a file has none. */
  readonly letters?: PictureWords;
  /** Words drawn here, kept with their picture: another booth size draws them again, and new words take their place. */
  readonly words?: PanelWords;
  /** Pictures and words laid over each other (wall-layers.ts): the wall can be laid out again and drawn for another size. */
  readonly wall?: WallLayers;
}

/** Where a thing lies on a wall: its middle and its height as shares of the wall. */
export interface LayerPlace { readonly x: number; readonly y: number; readonly h: number }
export type WallLayer =
  | LayerPlace & { readonly kind: 'picture'; readonly assetId: string; readonly fill?: boolean }
  | LayerPlace & { readonly kind: 'text'; readonly text: string; readonly color: string };
/** Kept with the picture it draws. The first layer is at the back. */
export interface WallLayers { readonly panelId: string; readonly sizeM: readonly [number, number]; readonly background: string; readonly layers: readonly WallLayer[] }

/** One line on a picture. `share` = the height of a letter against the height of the picture, `contrast` = how far its colour stands out from what is behind it (1 = the same). */
export type PictureWords = readonly { readonly text: string; readonly share: number; readonly contrast?: number }[];

export interface PanelWords {
  readonly text: string;
  readonly color: string;
  readonly background: string;
  readonly alignment?: string;
  readonly weight?: string;
  readonly fontMaxPx?: number;
  /** The panel the words were put on, and its size (width, height in metres) at that time. */
  readonly panelId: string;
  readonly sizeM: readonly [number, number];
}

export interface StudioState {
  readonly dims: BoothDims;
  readonly assets: readonly StudioAsset[];
  readonly panels: Readonly<Record<string, PanelAssignment>>;
  readonly selectedPanel: string | null;
  /** What was on the walls the present booth form does not have. It comes back with the wall. */
  readonly away?: Readonly<Record<string, PanelAssignment>>;
  /** One English line for the status bar ⊕ the same line as string-table keys (booth-strings.ts) so the page can show it
   *  in the person's language. `error` keeps everything else as it was. */
  readonly status: { readonly level: 'info' | 'error'; readonly text: string; readonly msgs?: readonly StatusMsg[] };
}

/** A status line as a string-table key and its values. `panel` holds a panel id and `label` a ui.* key — the page shows
 *  both in the person's language. */
export interface StatusMsg { readonly key: string; readonly vars?: Readonly<Record<string, string | number>> }

export type StudioAction =
  | { readonly type: 'add-asset'; readonly asset: StudioAsset }
  | { readonly type: 'remove-asset'; readonly assetId: string }
  | { readonly type: 'select-panel'; readonly panelId: string | null }
  | { readonly type: 'assign'; readonly panelId: string; readonly assetId: string }
  | { readonly type: 'put-words'; readonly panelId: string; readonly asset: StudioAsset }
  | { readonly type: 'clear-panel'; readonly panelId: string }
  | { readonly type: 'set-fit'; readonly panelId: string; readonly fit: PanelFit }
  | { readonly type: 'set-form'; readonly form: BoothForm }
  | { readonly type: 'set-counter'; readonly standing: boolean }
  | { readonly type: 'set-dims'; readonly input: { widthM: number; depthM: number; heightM: number } }
  | { readonly type: 'error'; readonly text: string; readonly msg?: StatusMsg }
  | { readonly type: 'info'; readonly text: string; readonly msg?: StatusMsg };

export function initialStudioState(policy: BoothStudioPolicy = boothStudioPolicy()): StudioState {
  const panels: Record<string, PanelAssignment> = {};
  for (const p of formPanels('row')) panels[p.id] = { assetId: null, fit: 'cover' };
  const d = defaultDims(policy);
  return { dims: d, assets: [], panels, selectedPanel: null, status: { level: 'info', text: `Booth ${d.widthM} × ${d.depthM} m · wall ${d.heightM} m. Add pictures on the left, then drop one on a wall.`, msgs: [{ key: 'status.initial', vars: { w: d.widthM, d: d.depthM, h: d.heightM } }] } };
}

const labelOf = (policy: BoothStudioPolicy, panelId: string): string => policy.panels.find((p) => p.id === panelId)?.label ?? panelId;

/** The studio's one state transition. Unknown panels/assets come back as an error line and change nothing else. */
export function studioReducer(state: StudioState, action: StudioAction, policy: BoothStudioPolicy = boothStudioPolicy()): StudioState {
  const err = (text: string, msg?: StatusMsg): StudioState => ({ ...state, status: { level: 'error', text, ...(msg ? { msgs: [msg] } : {}) } });
  const info = (next: Partial<StudioState>, text: string, msgs?: readonly StatusMsg[]): StudioState => ({ ...state, ...next, status: { level: 'info', text, ...(msgs ? { msgs } : {}) } });
  const hasPanel = (id: string): boolean => id in state.panels && !(id === 'counter' && state.dims.noCounter);
  switch (action.type) {
    case 'add-asset':
      if (state.assets.some((a) => a.id === action.asset.id)) return err(`${action.asset.name} is already in the list`, { key: 'status.duplicate', vars: { name: action.asset.name } });
      return info({ assets: [...state.assets, action.asset] }, `Added ${action.asset.name} (${action.asset.widthPx} × ${action.asset.heightPx} px)`, [{ key: 'status.added', vars: { name: action.asset.name, w: action.asset.widthPx, h: action.asset.heightPx } }]);
    case 'remove-asset': {
      const asset = state.assets.find((a) => a.id === action.assetId);
      if (!asset) return err('That picture is not in the list', { key: 'status.missingPicture' });
      const panels: Record<string, PanelAssignment> = {};
      for (const [id, p] of Object.entries(state.panels)) panels[id] = p.assetId === action.assetId ? { ...p, assetId: null } : p;
      const away = state.away && Object.fromEntries(Object.entries(state.away).filter(([, p]) => p.assetId !== action.assetId));
      return info({ assets: state.assets.filter((a) => a.id !== action.assetId), panels, ...(away ? { away } : {}) }, `Removed ${asset.name}`, [{ key: 'status.removed', vars: { name: asset.name } }]);
    }
    case 'select-panel':
      if (action.panelId !== null && !hasPanel(action.panelId)) return err(`No panel ${action.panelId}`, { key: 'status.noPanel', vars: { panel: action.panelId } });
      return info({ selectedPanel: action.panelId }, action.panelId ? `${labelOf(policy, action.panelId)} selected` : 'Nothing selected',
        [action.panelId ? { key: 'status.selected', vars: { panel: action.panelId } } : { key: 'status.nothingSelected' }]);
    case 'assign': {
      if (!hasPanel(action.panelId)) return err(`No panel ${action.panelId}`, { key: 'status.noPanel', vars: { panel: action.panelId } });
      const asset = state.assets.find((a) => a.id === action.assetId);
      if (!asset) return err('That picture is not in the list', { key: 'status.missingPicture' });
      return info({ panels: { ...state.panels, [action.panelId]: { ...state.panels[action.panelId]!, assetId: asset.id } }, selectedPanel: action.panelId }, `${labelOf(policy, action.panelId)} ← ${asset.name}`, [{ key: 'status.assigned', vars: { panel: action.panelId, name: asset.name } }]);
    }
    case 'put-words': {
      // The former words of this panel leave the list with it, unless another wall still shows them.
      const others = [...Object.entries(state.panels), ...Object.entries(state.away ?? {})].filter(([id]) => id !== action.panelId).map(([, p]) => p.assetId);
      // Plain words over a laid out wall leave that layout in the list: it is work to keep.
      const own = (a: StudioAsset): boolean => a.words?.panelId === action.panelId || Boolean(action.asset.wall) && a.wall?.panelId === action.panelId;
      const assets = state.assets.filter((a) => !own(a) || others.includes(a.id));
      return studioReducer({ ...state, assets: [...assets, action.asset] }, { type: 'assign', panelId: action.panelId, assetId: action.asset.id }, policy);
    }
    case 'clear-panel':
      if (!hasPanel(action.panelId)) return err(`No panel ${action.panelId}`, { key: 'status.noPanel', vars: { panel: action.panelId } });
      return info({ panels: { ...state.panels, [action.panelId]: { ...state.panels[action.panelId]!, assetId: null } } }, `${labelOf(policy, action.panelId)} cleared`, [{ key: 'status.cleared', vars: { panel: action.panelId } }]);
    case 'set-fit':
      if (!hasPanel(action.panelId)) return err(`No panel ${action.panelId}`, { key: 'status.noPanel', vars: { panel: action.panelId } });
      return info({ panels: { ...state.panels, [action.panelId]: { ...state.panels[action.panelId]!, fit: action.fit } } }, `${labelOf(policy, action.panelId)}: ${action.fit === 'cover' ? 'fill the panel' : 'show the whole picture'}`,
        [{ key: action.fit === 'cover' ? 'status.fitFill' : 'status.fitWhole', vars: { panel: action.panelId } }]);
    case 'set-form': {
      if (!isBoothForm(action.form)) return err('That booth form is not available', { key: 'forms.invalid' });
      const ids = formPanels(action.form).map(p => p.id);
      const removed = Object.entries(state.panels).filter(([id, p]) => !ids.includes(id) && p.assetId).map(([id]) => id);
      const panels: Record<string, PanelAssignment> = {};
      const known = { ...state.away, ...state.panels };
      for (const id of ids) panels[id] = known[id] ?? { assetId: null, fit: 'cover' };
      const away = Object.fromEntries(Object.entries(known).filter(([id, p]) => !ids.includes(id) && p.assetId));
      const text = removed.length ? `Removed pictures from: ${removed.join(', ')}` : 'Booth form changed';
      return info({ dims: { ...state.dims, form: action.form }, panels, away, selectedPanel: state.selectedPanel && ids.includes(state.selectedPanel) ? state.selectedPanel : null }, text, [{ key: removed.length ? 'forms.removed' : 'forms.changed', vars: { panels: removed.join(', ') } }]);
    }
    case 'set-counter': {
      const { noCounter: _, ...dims } = state.dims; // its picture stays with the panel, for when it comes back
      return info(action.standing ? { dims } : { dims: { ...dims, noCounter: true }, selectedPanel: state.selectedPanel === 'counter' ? null : state.selectedPanel },
        action.standing ? 'Counter put back' : 'Counter taken out', [{ key: action.standing ? 'forms.counterBack' : 'forms.counterOut' }]);
    }
    case 'set-dims': {
      const result = clampDims(action.input, policy);
      const { notes, noteMsgs } = result;
      const { form, noCounter } = state.dims;
      const dims: BoothDims = { ...result.dims, ...(form ? { form } : {}), ...(noCounter ? { noCounter } : {}) };
      return info({ dims }, notes.length > 0 ? notes.join(' · ') : `Booth ${dims.widthM} × ${dims.depthM} m · wall ${dims.heightM} m`,
        noteMsgs.length > 0 ? noteMsgs : [{ key: 'status.size', vars: { w: dims.widthM, d: dims.depthM, h: dims.heightM } }]);
    }
    case 'error': return err(action.text, action.msg);
    case 'info': return info({}, action.text, action.msg ? [action.msg] : undefined);
  }
}

// ── Images ──────────────────────────────────────────────────────────────────────────────────────────────────────────────

/** Check a picture before reading it. Returns an English line when it cannot be used. */
export function checkImageFile(file: { name: string; type: string; size: number }, policy: BoothStudioPolicy = boothStudioPolicy()): { ok: true } | { ok: false; message: string; msg: StatusMsg } {
  if (!policy.images.accept.includes(file.type)) return { ok: false, message: `${file.name}: only PNG, JPEG or WebP pictures can go on a panel`, msg: { key: 'error.imageType', vars: { name: file.name } } };
  if (file.size <= 0) return { ok: false, message: `${file.name}: the file is empty`, msg: { key: 'error.imageEmpty', vars: { name: file.name } } };
  if (file.size > policy.images.maxBytes) {
    const size = Math.round(file.size / 1e6);
    const limit = Math.round(policy.images.maxBytes / 1e6);
    return { ok: false, message: `${file.name}: ${size} MB is over the ${limit} MB limit`, msg: { key: 'error.imageSize', vars: { name: file.name, size, limit } } };
  }
  return { ok: true };
}

/** Pixel size a picture is scaled to before it becomes a texture (long side ≤ max_texture_px, aspect kept). */
export function textureSize(widthPx: number, heightPx: number, policy: BoothStudioPolicy = boothStudioPolicy()): { widthPx: number; heightPx: number } {
  const max = policy.images.maxTexturePx;
  const long = Math.max(widthPx, heightPx);
  if (long <= max) return { widthPx, heightPx };
  const k = max / long;
  return { widthPx: Math.max(1, Math.round(widthPx * k)), heightPx: Math.max(1, Math.round(heightPx * k)) };
}

/**
 * Texture repeat/offset so a picture of `imageAspect` (w/h) lands on a panel of `panelAspect`.
 * cover = fill the panel, crop the overflow (centred) · contain = whole picture, the rest of the panel shows the wall.
 * For contain the scale is returned as `scale` (the plane is shrunk), repeat stays 1.
 */
export function fitTexture(imageAspect: number, panelAspect: number, fit: PanelFit): { repeat: readonly [number, number]; offset: readonly [number, number]; scale: readonly [number, number] } {
  if (!(imageAspect > 0) || !(panelAspect > 0)) return { repeat: [1, 1], offset: [0, 0], scale: [1, 1] };
  if (fit === 'cover') {
    if (imageAspect > panelAspect) {
      const rx = panelAspect / imageAspect;
      return { repeat: [rx, 1], offset: [(1 - rx) / 2, 0], scale: [1, 1] };
    }
    const ry = imageAspect / panelAspect;
    return { repeat: [1, ry], offset: [0, (1 - ry) / 2], scale: [1, 1] };
  }
  return imageAspect > panelAspect
    ? { repeat: [1, 1], offset: [0, 0], scale: [1, panelAspect / imageAspect] }
    : { repeat: [1, 1], offset: [0, 0], scale: [imageAspect / panelAspect, 1] };
}

// ── Camera · export ─────────────────────────────────────────────────────────────────────────────────────────────────────

const radians = (degrees: number): number => degrees * Math.PI / 180;
const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

function boothBounds(scene: BoothScene): { min: Vec3; max: Vec3 } {
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  const parts = [
    ...scene.parts,
    ...scene.panels.map(({ center, size, rotationY, rotationX }) => ({
      center,
      size: rotationX ? [size[0], 0, size[1]] as Vec3 : [size[0] * Math.abs(Math.cos(rotationY)), size[1], size[0] * Math.abs(Math.sin(rotationY))] as Vec3,
    })),
  ];
  for (const { center, size } of parts) {
    for (const axis of [0, 1, 2] as const) {
      min[axis] = Math.min(min[axis], center[axis] - size[axis] / 2);
      max[axis] = Math.max(max[axis], center[axis] + size[axis] / 2);
    }
  }
  return { min, max };
}

export interface BoothCamera {
  readonly position: Vec3;
  readonly target: Vec3;
  readonly distance: number;
  readonly shadows: boolean;
}

/** Fit the eight scene-bound corners to the perspective frustum inset by frameMargin in NDC. */
export function cameraPreset(
  name: CameraView,
  dims: BoothDims,
  policy: BoothStudioPolicy = boothStudioPolicy(),
  aspect = policy.export.widthPx / policy.export.heightPx,
  azimuthCap = Number.POSITIVE_INFINITY,
  elevationCap = Number.POSITIVE_INFINITY,
): BoothCamera {
  if (!Number.isFinite(aspect) || aspect <= 0) throw new Error('Booth camera aspect must be positive and finite');
  const { min, max } = boothBounds(boothScene(dims, policy));
  const target: Vec3 = [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2];
  const preset = policy.camera.presets[name];
  let azimuth = radians(preset.azimuthDeg);
  let elevation = radians(preset.elevationDeg);
  if (name === 'corner' && (!dims.form || dims.form === 'row')) {
    // Keep the sightline to the back panel inside the opening, including on narrow, deep booths.
    const clearance = dims.widthM / 2 - policy.booth.wallThicknessM - PANEL_OFFSET_M - Math.abs(target[0]);
    const openingAngle = Math.atan2(Math.max(0, clearance), dims.depthM);
    const limit = Math.min(openingAngle, azimuthCap);
    azimuth = Math.max(-limit, Math.min(limit, azimuth));

    const fasciaHeight = Math.min(policy.booth.fasciaHeightM, dims.heightM / 4);
    const headroom = dims.heightM / 2 - fasciaHeight - PANEL_OFFSET_M;
    // A low booth keeps this view: from any lower, the counter would hide the middle of the back wall.
    elevation = Math.min(elevation, dims.heightM / 2 > policy.booth.counter.heightM ? elevationCap : Math.atan2(headroom * Math.cos(azimuth), dims.depthM));
  }
  const sinAz = Math.sin(azimuth), cosAz = Math.cos(azimuth);
  const sinEl = Math.sin(elevation), cosEl = Math.cos(elevation);
  const back: Vec3 = [sinAz * cosEl, sinEl, cosAz * cosEl];
  const right: Vec3 = [cosAz, 0, -sinAz];
  const up: Vec3 = [-sinAz * sinEl, cosEl, -cosAz * sinEl];

  const vertical = Math.tan(radians(policy.camera.fovDeg) / 2) * (1 - policy.camera.frameMargin);
  const horizontal = vertical * aspect;
  let distance = 0;
  for (const x of [min[0], max[0]]) {
    for (const y of [min[1], max[1]]) {
      for (const z of [min[2], max[2]]) {
        const point: Vec3 = [x - target[0], y - target[1], z - target[2]];
        // Corner depth is distance - dot(point, back). Solve both projection inequalities for distance.
        distance = Math.max(distance, dot(point, back) + Math.max(
          Math.abs(dot(point, right)) / horizontal,
          Math.abs(dot(point, up)) / vertical,
        ));
      }
    }
  }
  if (name === 'corner' && (!dims.form || dims.form === 'row')) {
    distance = Math.max(distance, (dims.depthM / 2 + PANEL_OFFSET_M - target[2]) / back[2]);
    // The whole back wall stays in sight: a camera beside the side wall would lose its last letters behind that wall.
    const inner = dims.widthM / 2 - policy.booth.wallThicknessM;
    const beside = Math.abs(target[0] + back[0] * distance);
    if (beside > inner + 1e-6) return cameraPreset(name, dims, policy, aspect, Math.abs(azimuth) * Math.max(0.5, (inner / beside) * 0.995), elevationCap);
    // From above the lower edge of the name board, the board covers the words high on the back wall. A booth so low that
    // the counter would then hide the middle of that wall keeps the higher view.
    const boardBottom = dims.heightM - Math.min(policy.booth.fasciaHeightM, dims.heightM / 4) - PANEL_OFFSET_M;
    if (dims.heightM / 2 > policy.booth.counter.heightM && target[1] + back[1] * distance > boardBottom + 1e-6) {
      const level = Math.asin(Math.max(0, Math.min(1, (boardBottom - target[1]) / distance)));
      return cameraPreset(name, dims, policy, aspect, azimuthCap, Math.min(level, elevation * 0.995));
    }
  }
  return {
    position: [target[0] + back[0] * distance, target[1] + back[1] * distance, target[2] + back[2] * distance],
    target, distance, shadows: name !== 'top' || policy.camera.topShadows,
  };
}

/** Azimuth is measured on the floor plane, so use the horizontal camera-to-target distance. */
export function orbitLimits(
  dims: BoothDims,
  distance: number,
  policy: BoothStudioPolicy = boothStudioPolicy(),
  targetZ = 0,
): { minAzimuthAngle: number; maxAzimuthAngle: number; minHorizontalDistance: number } {
  const minHorizontalDistance = dims.depthM / 2 + PANEL_OFFSET_M - targetZ;
  const azimuth = Math.min(
    radians(policy.camera.orbitAzimuthDeg),
    Math.acos(Math.min(1, minHorizontalDistance / distance)),
  );
  return { minAzimuthAngle: -azimuth, maxAzimuthAngle: azimuth, minHorizontalDistance };
}

export function clampOrbitTarget(target: Vec3, dims: BoothDims, policy: BoothStudioPolicy): Vec3 {
  const halfScale = policy.camera.orbitPanBoundsFactor / 2;
  const halfWidth = dims.widthM * halfScale;
  const halfHeight = dims.heightM * halfScale;
  const halfDepth = dims.depthM * halfScale;
  const centerY = dims.heightM / 2;
  return [
    Math.max(-halfWidth, Math.min(halfWidth, target[0])),
    Math.max(centerY - halfHeight, Math.min(centerY + halfHeight, target[1])),
    Math.max(-halfDepth, Math.min(halfDepth, target[2])),
  ];
}

export function constrainOrbit(
  cameraPosition: Vec3,
  target: Vec3,
  view: CameraView,
  dims: BoothDims,
  policy: BoothStudioPolicy,
): { position: Vec3; target: Vec3 } {
  if (dims.form === 'island') {
    const bounded = clampOrbitTarget(target, dims, policy);
    if (cameraPosition[1] > dims.heightM + formPolicy.island.tower_height_extra_m) return { position: cameraPosition, target: bounded };
    const x = cameraPosition[0] - bounded[0], z = cameraPosition[2] - bounded[2];
    const distance = Math.hypot(x, z);
    const dx = distance ? x / distance : 0, dz = distance ? z / distance : 1;
    const clearance = formPolicy.island.camera_clearance_m;
    const limitX = dx > 0 ? (dims.widthM / 2 + clearance - bounded[0]) / dx : dx < 0 ? (-dims.widthM / 2 - clearance - bounded[0]) / dx : Infinity;
    const limitZ = dz > 0 ? (dims.depthM / 2 + clearance - bounded[2]) / dz : dz < 0 ? (-dims.depthM / 2 - clearance - bounded[2]) / dz : Infinity;
    const radius = Math.max(distance, Math.min(limitX, limitZ));
    return { position: [bounded[0] + dx * radius, cameraPosition[1], bounded[2] + dz * radius], target: bounded };
  }
  const offsetX = cameraPosition[0] - target[0];
  const offsetZ = cameraPosition[2] - target[2];
  const boundedTarget = clampOrbitTarget(target, dims, policy);
  const position: Vec3 = [
    boundedTarget[0] + offsetX,
    boundedTarget[1] + (cameraPosition[1] - target[1]),
    boundedTarget[2] + offsetZ,
  ];
  // Above the booth, stop at the back wall without changing the camera's height or lateral position.
  if (view === 'top' && position[1] > dims.heightM && Math.abs(position[0]) <= dims.widthM / 2) {
    return {
      position: [position[0], position[1], Math.max(position[2], -dims.depthM / 2 + PANEL_OFFSET_M)],
      target: boundedTarget,
    };
  }

  const distance = Math.hypot(offsetX, offsetZ);
  const limits = orbitLimits(dims, distance, policy, boundedTarget[2]);
  const azimuth = Math.max(limits.minAzimuthAngle, Math.min(limits.maxAzimuthAngle, Math.atan2(offsetX, offsetZ)));
  const radius = Math.max(distance, limits.minHorizontalDistance);
  return {
    position: [boundedTarget[0] + radius * Math.sin(azimuth), position[1], boundedTarget[2] + radius * Math.cos(azimuth)],
    target: boundedTarget,
  };
}

/** Export file name from the pack's template ({w} {d} {stamp}). Only [A-Za-z0-9._-] survive. */
export function exportFileName(dims: BoothDims, now: Date, policy: BoothStudioPolicy = boothStudioPolicy()): string {
  return fillFileName(policy.export.fileName, dims, now, '');
}

export interface BoothExportView {
  readonly view: CameraView;
  readonly fileName: string;
  readonly camera: BoothCamera;
  readonly shadows: boolean;
}

/** One fitted PNG per preset in the pack's order, all stamped with the same minute. */
export function exportViewsPlan(dims: BoothDims, now: Date, policy: BoothStudioPolicy = boothStudioPolicy()): readonly BoothExportView[] {
  const aspect = policy.export.widthPx / policy.export.heightPx;
  return policy.export.views.map((view) => {
    const camera = cameraPreset(view, dims, policy, aspect);
    return { view, fileName: fillFileName(policy.export.viewFileName, dims, now, view), camera, shadows: camera.shadows };
  });
}

export function handleExportViewsEvent(
  event: { readonly type: 'booth.export-views.requested'; readonly dims: BoothDims; readonly now: Date },
  policy: BoothStudioPolicy = boothStudioPolicy(),
): { ok: true; reason: null; notes: readonly string[]; plan: readonly BoothExportView[] }
  | { ok: false; reason: string; notes: readonly string[] } {
  const { dims, now } = event;
  const { limits } = policy.booth;
  const { widthM, depthM, heightM } = dims;
  if (![widthM, depthM].every((side) => side >= limits.minSideM && side <= limits.maxSideM)
    || !(heightM >= limits.minHeightM && heightM <= limits.maxHeightM)) {
    return { ok: false, reason: 'Booth dimensions are outside policy limits', notes: [] };
  }
  if (!Number.isFinite(now.getTime())) return { ok: false, reason: 'Invalid export date', notes: [] };
  return { ok: true, reason: null, notes: [], plan: exportViewsPlan(dims, now, policy) };
}

function fillFileName(template: string, dims: BoothDims, now: Date, view: string): string {
  const p2 = (n: number): string => String(n).padStart(2, '0');
  const stamp = `${now.getFullYear()}${p2(now.getMonth() + 1)}${p2(now.getDate())}-${p2(now.getHours())}${p2(now.getMinutes())}`;
  return template
    .replaceAll('{w}', String(dims.widthM))
    .replaceAll('{d}', String(dims.depthM))
    .replaceAll('{stamp}', stamp)
    .replaceAll('{view}', view)
    .replace(/[^A-Za-z0-9._-]/gu, '-');
}
