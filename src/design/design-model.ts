// Elanous Design core data contract — 보드 · 플로우 단계 ↔ 프레임 양방향 링크 · 테마 토큰 · 컴포넌트 · 장치 프레임.
// Refer to 내부 문서 `ELANOUS-DESIGN` §1a (devices), §3 (ED2/ED3/ED4), §8 (project linkage).

export type DesignDevice = 'web' | 'mobile' | 'desktop';

export interface DesignDeviceSpec {
  readonly device: DesignDevice;
  readonly width: number;
  readonly height: number;
  readonly label: string;
}

/** Standard viewport bounds per target device (ELANOUS-DESIGN.md §1a · §3 ED8). */
export const DESIGN_DEVICE_SPECS: Readonly<Record<DesignDevice, DesignDeviceSpec>> = {
  web: { device: 'web', width: 1440, height: 900, label: 'Web Responsive' },
  mobile: { device: 'mobile', width: 390, height: 844, label: 'Mobile App' },
  desktop: { device: 'desktop', width: 1280, height: 800, label: 'Desktop Window' },
};

export const DESIGN_DEVICES: readonly DesignDevice[] = ['web', 'mobile', 'desktop'];

export type DesignLayerKind = 'container' | 'text' | 'button' | 'input' | 'image' | 'component';

export interface DesignLayer {
  readonly id: string;
  readonly name: string;
  readonly kind: DesignLayerKind;
  /** Visible content, independent of the layer name. */
  readonly text?: string;
  /** Inline PNG for an image layer, kept with the board for the canvas preview. */
  readonly imageSrc?: string;
  readonly componentId?: string;
  /** CSS custom-property token references (e.g. { fill: '--surface', foreground: '--text' }). */
  readonly tokenRefs: Readonly<Record<string, string>>;
  /** Optional shared `data-el` selector id linking Design layers ↔ Browser/SimKit DOM (ELANOUS-DESIGN.md §12b). */
  readonly dataEl?: string;
  /** Source map entry (ELANOUS-DESIGN.md §12 ⑥ · ED9): project-relative CSS file and the rule selector that styles this layer. */
  readonly source?: DesignSourceAnchor;
  /** DESIGN-BROWSER-ELEMENT-PICK: the web page element this layer was picked from (page URL + unique CSS selector). */
  readonly pickedFrom?: DesignPickOrigin;
  /** DESIGN-BROWSER-ELEMENT-PICK: the layer box in CSS px (picked element's page box, kept as picked). */
  readonly bounds?: DesignBounds;
  /** Explicit per-layer values the ED2 canvas editor writes. */
  readonly style?: DesignLayerStyle;
  /** Prototype navigation target and declared keyboard support for this button. */
  readonly flowTarget?: string;
  readonly keyboardAccessible?: boolean;
  readonly children?: readonly DesignLayer[];
}

export interface DesignPickOrigin {
  readonly url: string;
  readonly selector: string;
}

export interface DesignBounds {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}


/**
 * ED2 property-panel values that have no theme token of their own. Fill prefers `tokenRefs.fill`;
 * `style.fill` is a raw HEX written only as an explicit override and wins over the token when present.
 */
export interface DesignLayerStyle {
  /** Raw HEX override (#rgb · #rrggbb · #rrggbbaa). */
  readonly fill?: string;
  /** Text colour, raw HEX; wins over `tokenRefs.foreground`. */
  readonly color?: string;
  /** Corner radius in px (≥ 0). */
  readonly radius?: number;
  /** Padding in px as [vertical, horizontal] (each ≥ 0). */
  readonly padding?: readonly [number, number];
  /** Font shorthand as shown in the panel, e.g. "Pretendard SemiBold 14". */
  readonly font?: string;
  /** Component variant name, e.g. primary · secondary · ghost. */
  readonly variant?: string;
}

export const DESIGN_HEX_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/u;
const DESIGN_TEXT_MAX = 120; // not-policy: design board text schema length limit
export const DESIGN_LAYER_TEXT_MAX = 1000; // not-policy: design layer text schema length limit
const isPx = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;
const isSafeText = (v: unknown): v is string =>
  typeof v === 'string' && v.trim().length > 0 && v.length <= DESIGN_TEXT_MAX && !/[{};<>\\]/u.test(v);

/** Validate a layer style record; returns the normalized style (undefined when empty) and pushes errors. */
export function validateDesignLayerStyle(raw: unknown, path: string, errors: string[]): DesignLayerStyle | undefined {
  if (raw === undefined) return undefined;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) { errors.push(`${path}: style must be an object`); return undefined; }
  const r = raw as Record<string, unknown>;
  const out: { fill?: string; color?: string; radius?: number; padding?: [number, number]; font?: string; variant?: string } = {};
  for (const key of Object.keys(r)) {
    if (!['fill', 'color', 'radius', 'padding', 'font', 'variant'].includes(key)) errors.push(`${path}.${key}: unknown style field`);
  }
  if (r.fill !== undefined) {
    if (typeof r.fill === 'string' && DESIGN_HEX_RE.test(r.fill)) out.fill = r.fill;
    else errors.push(`${path}.fill: must be a HEX colour`);
  }
  if (r.color !== undefined) {
    if (typeof r.color === 'string' && DESIGN_HEX_RE.test(r.color)) out.color = r.color;
    else errors.push(`${path}.color: must be a HEX colour`);
  }
  if (r.radius !== undefined) {
    if (isPx(r.radius)) out.radius = r.radius;
    else errors.push(`${path}.radius: must be a number ≥ 0`);
  }
  if (r.padding !== undefined) {
    if (Array.isArray(r.padding) && r.padding.length === 2 && isPx(r.padding[0]) && isPx(r.padding[1])) out.padding = [r.padding[0], r.padding[1]];
    else errors.push(`${path}.padding: must be [vertical, horizontal] numbers ≥ 0`);
  }
  if (r.font !== undefined) {
    if (isSafeText(r.font)) out.font = r.font.trim();
    else errors.push(`${path}.font: must be a short font name`);
  }
  if (r.variant !== undefined) {
    if (isSafeText(r.variant)) out.variant = r.variant.trim();
    else errors.push(`${path}.variant: must be a short variant name`);
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

export interface DesignSourceAnchor {
  readonly file: string;
  readonly selector: string;
}

export interface DesignSourceMapEntry {
  readonly dataEl: string;
  readonly frameId: string;
  readonly layerId: string;
  readonly layerName: string;
  readonly layerText?: string;
  readonly source: DesignSourceAnchor | null;
}

export interface DesignComponent {
  readonly id: string;
  readonly name: string;
  readonly category?: string;
  readonly tokenRefs: readonly string[];
}

export interface ScreenDifference {
  readonly dataEl: string;
  readonly detail: string;
}

export interface FrameVerification {
  readonly runId: string;
  readonly recipeId: string;
  readonly cards: readonly ScreenDifference[];
  readonly outside: readonly string[];
  /** PNG captured from the browser during this verification run. */
  readonly screenshot?: string;
  /** Board content measured by a three-screen check; used to mark old results. */
  readonly checkedBoard?: string;
  readonly old?: boolean;
}

function isVerification(value: unknown): value is FrameVerification {
  return isObj(value) && isNonEmpty(value.runId) && isNonEmpty(value.recipeId)
    && Array.isArray(value.cards) && value.cards.every(c => isObj(c) && isNonEmpty(c.dataEl) && isNonEmpty(c.detail))
    && Array.isArray(value.outside) && value.outside.every(isNonEmpty)
    && (value.screenshot === undefined || (typeof value.screenshot === 'string'
      && /^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/.test(value.screenshot)));
}

export interface DesignFrame {
  readonly verification?: FrameVerification;
  readonly playtestPins?: readonly import('./playtest-pins.js').PlaytestPin[];
  readonly id: string;
  readonly title: string;
  readonly stepId: string | null;
  readonly device: DesignDevice;
  readonly width: number;
  readonly height: number;
  readonly layers: readonly DesignLayer[];
}

export type DesignFlowStepKind = 'screen' | 'decision' | 'action';

export interface DesignFlowStep {
  readonly id: string;
  readonly title: string;
  readonly kind: DesignFlowStepKind;
  readonly frameId: string | null;
  readonly nextStepIds: readonly string[];
  readonly stickies?: readonly string[];
  readonly completesFlow?: boolean;
  readonly personaBlockers?: readonly { readonly personaId: string; readonly text: string }[];
}

export interface DesignLayerNote {
  readonly id: string;
  readonly frameId: string;
  readonly layerId: string;
  readonly text: string;
  readonly status: 'open' | 'done';
  readonly failureReason?: string;
}

export interface DesignTimelineCut {
  readonly id: string;
  readonly frameId: string;
  readonly startSeconds: number;
  readonly endSeconds: number;
}

export interface DesignMomentNote {
  readonly id: string;
  readonly cutId: string;
  readonly momentSeconds: number;
  readonly text: string;
  readonly status: 'open' | 'done';
  readonly failureReason?: string;
}

export interface DesignBoard {
  readonly layerNotes?: readonly DesignLayerNote[];
  readonly momentNotes?: readonly DesignMomentNote[];
  readonly timeline?: { readonly cuts: readonly DesignTimelineCut[] };
  readonly schema: 1;
  readonly id: string;
  readonly projectId: string;
  readonly title: string;
  readonly activeDevice: DesignDevice;
  readonly themeTokens: Readonly<Record<string, string>>;
  readonly components: Readonly<Record<string, DesignComponent>>;
  readonly steps: readonly DesignFlowStep[];
  readonly frames: readonly DesignFrame[];
  readonly updatedAt: string;
}

export interface CreateDesignBoardInput {
  readonly id: string;
  readonly projectId: string;
  readonly title: string;
  readonly activeDevice?: DesignDevice;
  readonly themeTokens?: Readonly<Record<string, string>>;
  readonly components?: Readonly<Record<string, DesignComponent>>;
  readonly steps?: readonly DesignFlowStep[];
  readonly frames?: readonly DesignFrame[];
  readonly timeline?: { readonly cuts: readonly DesignTimelineCut[] };
  readonly layerNotes?: readonly DesignLayerNote[];
  readonly momentNotes?: readonly DesignMomentNote[];
  readonly updatedAt?: string;
}

export type DesignValidationResult =
  | { readonly ok: true; readonly board: DesignBoard }
  | { readonly ok: false; readonly errors: readonly string[] };

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const isNonEmpty = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0;
const isDevice = (v: unknown): v is DesignDevice => v === 'web' || v === 'mobile' || v === 'desktop';
import imagePolicy from './design-image-policy.json';
export const DESIGN_IMAGE_MAX_BYTES = imagePolicy.maxBytes;
export function isDesignImageSrc(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > Math.ceil(DESIGN_IMAGE_MAX_BYTES / 3) * 4 + 22
      || !/^data:image\/png;base64,iVBORw0KGgo[A-Za-z0-9+/]*={0,2}$/u.test(value)
      || (value.length - 22) % 4 !== 0) return false;
  const padding = value.endsWith('==') ? 2 : value.endsWith('=') ? 1 : 0;
  return ((value.length - 22) / 4) * 3 - padding <= DESIGN_IMAGE_MAX_BYTES;
}
const isLayerKind = (v: unknown): v is DesignLayerKind =>
  v === 'container' || v === 'text' || v === 'button' || v === 'input' || v === 'image' || v === 'component';
const isSourceAnchor = (v: unknown): v is DesignSourceAnchor =>
  isObj(v) && isNonEmpty(v.file) && isNonEmpty(v.selector)
  && v.file.endsWith('.css') && !v.file.startsWith('/') && !/^[a-zA-Z]:|\\/.test(v.file)
  && !v.file.split('/').some((part) => part === '..' || part === '.' || part === '')
  && !/[{};@]/.test(v.selector);
const MAX_PICK_SELECTOR = 1000; // not-policy: stored selector schema length limit
const isPickOrigin = (v: unknown): v is DesignPickOrigin => {
  if (!isObj(v) || !isNonEmpty(v.url) || !isNonEmpty(v.selector)) return false;
  if (v.selector.length > MAX_PICK_SELECTOR || /[\u0000-\u001f\u007f{};]/u.test(v.selector)) return false;
  try { const u = new URL(v.url); return u.protocol === 'http:' || u.protocol === 'https:' || u.protocol === 'file:'; } catch { return false; }
};
const isFiniteNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isBounds = (v: unknown): v is DesignBounds =>
  isObj(v) && isFiniteNum(v.x) && isFiniteNum(v.y) && isFiniteNum(v.width) && isFiniteNum(v.height) && v.width > 0 && v.height > 0;
const isStepKind = (v: unknown): v is DesignFlowStepKind => v === 'screen' || v === 'decision' || v === 'action';

export function visitLayerTree(layers: readonly DesignLayer[], visit: (layer: DesignLayer) => void): void {
  for (const layer of layers) {
    visit(layer);
    if (layer.children?.length) visitLayerTree(layer.children, visit);
  }
}

function validateLayer(raw: unknown, path: string, seenIds: Set<string>, errors: string[]): DesignLayer | null {
  if (!isObj(raw)) { errors.push(`${path}: layer must be an object`); return null; }
  if (!isNonEmpty(raw.id)) errors.push(`${path}: missing layer id`);
  else if (seenIds.has(raw.id)) errors.push(`${path}: duplicate layer id ${raw.id}`);
  else seenIds.add(raw.id);

  if (!isNonEmpty(raw.name)) errors.push(`${path}: missing layer name`);
  if (!isLayerKind(raw.kind)) errors.push(`${path}: invalid layer kind ${String(raw.kind)}`);
  if (raw.text !== undefined && (typeof raw.text !== 'string' || raw.text.length > DESIGN_LAYER_TEXT_MAX)) errors.push(`${path}.text: must be a string of at most ${DESIGN_LAYER_TEXT_MAX} characters`);
  if (raw.imageSrc !== undefined && (raw.kind !== 'image' || !isDesignImageSrc(raw.imageSrc))) errors.push(`${path}.imageSrc: expected a PNG data URL on an image layer`);
  if (raw.componentId !== undefined && !isNonEmpty(raw.componentId)) errors.push(`${path}: invalid componentId`);
  if (raw.dataEl !== undefined && !isNonEmpty(raw.dataEl)) errors.push(`${path}: invalid dataEl`);
  if (raw.source !== undefined && !isSourceAnchor(raw.source)) errors.push(`${path}: invalid source anchor`);
  if (raw.pickedFrom !== undefined && !isPickOrigin(raw.pickedFrom)) errors.push(`${path}: invalid pickedFrom`);
  if (raw.bounds !== undefined && !isBounds(raw.bounds)) errors.push(`${path}: invalid bounds`);

  const tokenRefs: Record<string, string> = {};
  if (!isObj(raw.tokenRefs)) errors.push(`${path}.tokenRefs: must be a record`);
  else {
    for (const [role, tokenName] of Object.entries(raw.tokenRefs)) {
      if (!isNonEmpty(role) || !isNonEmpty(tokenName)) errors.push(`${path}.tokenRefs.${role}: non-empty token name required`);
      else tokenRefs[role] = tokenName;
    }
  }

  const style = validateDesignLayerStyle(raw.style, `${path}.style`, errors);
  if (raw.flowTarget !== undefined && (raw.kind !== 'button' || !isNonEmpty(raw.flowTarget))) {
    errors.push(`${path}.flowTarget: expected a step id on a button`);
  }
  if (raw.keyboardAccessible !== undefined && (raw.kind !== 'button' || typeof raw.keyboardAccessible !== 'boolean')) {
    errors.push(`${path}.keyboardAccessible: expected a boolean on a button`);
  }

  let children: DesignLayer[] | undefined;
  if (raw.children !== undefined) {
    if (!Array.isArray(raw.children)) errors.push(`${path}.children: must be an array`);
    else {
      children = [];
      for (let i = 0; i < raw.children.length; i++) {
        const parsedChild = validateLayer(raw.children[i], `${path}.children[${i}]`, seenIds, errors);
        if (parsedChild) children.push(parsedChild);
      }
    }
  }

  return {
    id: isNonEmpty(raw.id) ? raw.id : '',
    name: isNonEmpty(raw.name) ? raw.name : '',
    kind: isLayerKind(raw.kind) ? raw.kind : 'container',
    ...(isNonEmpty(raw.componentId) ? { componentId: raw.componentId } : {}),
    ...(isNonEmpty(raw.dataEl) ? { dataEl: raw.dataEl } : {}),
    ...(isSourceAnchor(raw.source) ? { source: { file: raw.source.file, selector: raw.source.selector.trim() } } : {}),
    ...(isPickOrigin(raw.pickedFrom) ? { pickedFrom: { url: raw.pickedFrom.url, selector: raw.pickedFrom.selector } } : {}),
    ...(isBounds(raw.bounds) ? { bounds: { x: raw.bounds.x, y: raw.bounds.y, width: raw.bounds.width, height: raw.bounds.height } } : {}),
    tokenRefs,
    ...(typeof raw.text === 'string' ? { text: raw.text } : {}),
    ...(raw.kind === 'image' && isDesignImageSrc(raw.imageSrc) ? { imageSrc: raw.imageSrc } : {}),
    ...(style !== undefined ? { style } : {}),
    ...(isNonEmpty(raw.flowTarget) ? { flowTarget: raw.flowTarget } : {}),
    ...(typeof raw.keyboardAccessible === 'boolean' ? { keyboardAccessible: raw.keyboardAccessible } : {}),
    ...(children !== undefined ? { children } : {}),
  };
}

/** Validate a serialized or constructed DesignBoard, enforcing bidirectional step ↔ frame integrity (fail closed). */
export function validateDesignBoard(raw: unknown, opts: { readonly requireDefinedRefs?: boolean } = {}): DesignValidationResult {
  const errors: string[] = [];
  if (!isObj(raw)) return { ok: false, errors: ['board must be an object'] };
  if (raw.schema !== 1) errors.push(`unsupported schema: ${String(raw.schema)}`);
  if (!isNonEmpty(raw.id)) errors.push('board.id is required');
  if (!isNonEmpty(raw.projectId)) errors.push('board.projectId is required');
  if (!isNonEmpty(raw.title)) errors.push('board.title is required');
  if (!isDevice(raw.activeDevice)) errors.push(`board.activeDevice must be one of ${DESIGN_DEVICES.join('|')}`);
  if (!isNonEmpty(raw.updatedAt)) errors.push('board.updatedAt is required');

  const themeTokens: Record<string, string> = {};
  if (!isObj(raw.themeTokens)) errors.push('board.themeTokens must be an object');
  else {
    for (const [k, v] of Object.entries(raw.themeTokens)) {
      if (!isNonEmpty(k) || !isNonEmpty(v)) errors.push(`board.themeTokens.${k}: non-empty string required`);
      else themeTokens[k] = v;
    }
  }

  const components: Record<string, DesignComponent> = {};
  if (!isObj(raw.components)) errors.push('board.components must be an object');
  else {
    for (const [key, comp] of Object.entries(raw.components)) {
      if (!isObj(comp) || !isNonEmpty(comp.id) || comp.id !== key || !isNonEmpty(comp.name) || !Array.isArray(comp.tokenRefs)) {
        errors.push(`board.components.${key}: invalid component definition`);
      } else {
        const refs = comp.tokenRefs.filter(isNonEmpty);
        if (refs.length !== comp.tokenRefs.length) errors.push(`board.components.${key}.tokenRefs: non-empty strings required`);
        components[key] = {
          id: comp.id,
          name: comp.name,
          ...(isNonEmpty(comp.category) ? { category: comp.category } : {}),
          tokenRefs: refs,
        };
      }
    }
  }

  const steps: DesignFlowStep[] = [];
  const stepMap = new Map<string, DesignFlowStep>();
  if (!Array.isArray(raw.steps)) errors.push('board.steps must be an array');
  else {
    for (let i = 0; i < raw.steps.length; i++) {
      const s = raw.steps[i];
      if (!isObj(s)) { errors.push(`board.steps[${i}]: must be an object`); continue; }
      if (!isNonEmpty(s.id)) errors.push(`board.steps[${i}]: id is required`);
      else if (stepMap.has(s.id)) errors.push(`board.steps[${i}]: duplicate step id ${s.id}`);
      if (!isNonEmpty(s.title)) errors.push(`board.steps[${i}]: title is required`);
      if (!isStepKind(s.kind)) errors.push(`board.steps[${i}]: invalid kind ${String(s.kind)}`);
      if (s.frameId !== null && !isNonEmpty(s.frameId)) errors.push(`board.steps[${i}]: frameId must be string or null`);
      const nextStepIds = Array.isArray(s.nextStepIds) && s.nextStepIds.every(isNonEmpty) ? [...s.nextStepIds] : null;
      if (!nextStepIds) errors.push(`board.steps[${i}]: nextStepIds must be string[]`);
      const stickies = s.stickies === undefined ? undefined : (Array.isArray(s.stickies) && s.stickies.every(isNonEmpty) ? [...s.stickies] : null);
      if (stickies === null) errors.push(`board.steps[${i}]: stickies must be string[]`);

      const blockers = s.personaBlockers;
      const personaBlockers = Array.isArray(blockers) && blockers.every(
        (note) => isObj(note) && isNonEmpty(note.personaId) && isNonEmpty(note.text),
      ) ? blockers.map(({ personaId, text }) => ({ personaId, text })) : undefined;
      if (blockers !== undefined && !personaBlockers) errors.push(`board.steps[${i}]: invalid personaBlockers`);
      if (s.completesFlow !== undefined && typeof s.completesFlow !== 'boolean') errors.push(`board.steps[${i}]: completesFlow must be boolean`);

      const parsed: DesignFlowStep = {
        id: isNonEmpty(s.id) ? s.id : '',
        title: isNonEmpty(s.title) ? s.title : '',
        kind: isStepKind(s.kind) ? s.kind : 'screen',
        frameId: isNonEmpty(s.frameId) ? s.frameId : null,
        nextStepIds: nextStepIds ?? [],
        ...(typeof s.completesFlow === 'boolean' ? { completesFlow: s.completesFlow } : {}),
        ...(personaBlockers ? { personaBlockers } : {}),
        ...(stickies !== undefined && stickies !== null ? { stickies } : {}),
      };
      if (parsed.id && !stepMap.has(parsed.id)) stepMap.set(parsed.id, parsed);
      steps.push(parsed);
    }
  }

  const frames: DesignFrame[] = [];
  const frameMap = new Map<string, DesignFrame>();
  if (!Array.isArray(raw.frames)) errors.push('board.frames must be an array');
  else {
    for (let i = 0; i < raw.frames.length; i++) {
      const f = raw.frames[i];
      if (!isObj(f)) { errors.push(`board.frames[${i}]: must be an object`); continue; }
      if (!isNonEmpty(f.id)) errors.push(`board.frames[${i}]: id is required`);
      else if (frameMap.has(f.id)) errors.push(`board.frames[${i}]: duplicate frame id ${f.id}`);
      if (!isNonEmpty(f.title)) errors.push(`board.frames[${i}]: title is required`);
      if (f.stepId !== null && !isNonEmpty(f.stepId)) errors.push(`board.frames[${i}]: stepId must be string or null`);
      if (!isDevice(f.device)) errors.push(`board.frames[${i}]: invalid device ${String(f.device)}`);
      if (typeof f.width !== 'number' || !Number.isFinite(f.width) || f.width <= 0) errors.push(`board.frames[${i}]: invalid width`);
      if (typeof f.height !== 'number' || !Number.isFinite(f.height) || f.height <= 0) errors.push(`board.frames[${i}]: invalid height`);
      if (!Array.isArray(f.layers)) { errors.push(`board.frames[${i}]: layers must be an array`); continue; }

      const seenLayerIds = new Set<string>();
      const layers: DesignLayer[] = [];
      for (let li = 0; li < f.layers.length; li++) {
        const layer = validateLayer(f.layers[li], `board.frames[${i}].layers[${li}]`, seenLayerIds, errors);
        if (layer) layers.push(layer);
      }

      if (f.verification !== undefined && !isVerification(f.verification)) errors.push(`board.frames[${i}]: invalid verification`);
      const validPins = Array.isArray(f.playtestPins) && f.playtestPins.every((pin: unknown) => isObj(pin)
        && pin.frameId === f.id && (pin.layerId === null || isNonEmpty(pin.layerId))
        && (pin.rule === 'dead-button' || pin.rule === 'small-target' || pin.rule === 'cut-text')
        && isNonEmpty(pin.step) && isNonEmpty(pin.say) && isNonEmpty(pin.at));
      if (f.playtestPins !== undefined && !validPins) errors.push(`board.frames[${i}]: invalid playtest pins`);
      const parsed: DesignFrame = {
        ...(isVerification(f.verification) ? { verification: f.verification } : {}),
        ...(validPins ? { playtestPins: f.playtestPins as import('./playtest-pins.js').PlaytestPin[] } : {}),
        id: isNonEmpty(f.id) ? f.id : '',
        title: isNonEmpty(f.title) ? f.title : '',
        stepId: isNonEmpty(f.stepId) ? f.stepId : null,
        device: isDevice(f.device) ? f.device : 'web',
        width: typeof f.width === 'number' ? f.width : 0,
        height: typeof f.height === 'number' ? f.height : 0,
        layers,
      };
      if (parsed.id && !frameMap.has(parsed.id)) frameMap.set(parsed.id, parsed);
      frames.push(parsed);
    }
  }

  // Bidirectional invariant: step.frameId ↔ frame.stepId + valid nextStepIds
  for (const step of steps) {
    for (const nextId of step.nextStepIds) {
      if (!stepMap.has(nextId)) errors.push(`step ${step.id}: dangling nextStepId ${nextId}`);
    }
    if (step.frameId !== null) {
      const frame = frameMap.get(step.frameId);
      if (!frame) errors.push(`step ${step.id}: dangling frameId ${step.frameId}`);
      else if (frame.stepId !== step.id) errors.push(`step ${step.id} -> frame ${frame.id}: asymmetric back-link (frame.stepId=${String(frame.stepId)})`);
    }
  }
  for (const frame of frames) {
    if (frame.stepId !== null) {
      const step = stepMap.get(frame.stepId);
      if (!step) errors.push(`frame ${frame.id}: orphan stepId ${frame.stepId}`);
      else if (step.frameId !== frame.id) errors.push(`frame ${frame.id} -> step ${step.id}: asymmetric forward-link (step.frameId=${String(step.frameId)})`);
    }
    if (opts.requireDefinedRefs) {
      visitLayerTree(frame.layers, (layer) => {
        if (layer.componentId && !components[layer.componentId]) {
          errors.push(`frame ${frame.id} layer ${layer.id}: unknown componentId ${layer.componentId}`);
        }
        for (const [role, tokenName] of Object.entries(layer.tokenRefs)) {
          if (!themeTokens[tokenName]) {
            errors.push(`frame ${frame.id} layer ${layer.id} tokenRefs.${role}: unknown token ${tokenName}`);
          }
        }
      });
    }
  }

  let layerNotes: DesignLayerNote[] | undefined;
  if (raw.layerNotes !== undefined) {
    if (!Array.isArray(raw.layerNotes)) errors.push('board.layerNotes must be an array');
    else {
      layerNotes = [];
      const ids = new Set<string>();
      for (const note of raw.layerNotes) {
        if (!isObj(note) || !isNonEmpty(note.id) || ids.has(note.id) || !isNonEmpty(note.frameId) || !isNonEmpty(note.layerId) || !isNonEmpty(note.text) || note.text.length > 4000 || (note.status !== 'open' && note.status !== 'done') || (note.failureReason !== undefined && (typeof note.failureReason !== 'string' || note.failureReason.length > 4000))) { errors.push('board.layerNotes: invalid note'); continue; }
        ids.add(note.id);
        layerNotes.push({ id: note.id, frameId: note.frameId, layerId: note.layerId, text: note.text, status: note.status, ...(typeof note.failureReason === 'string' && note.failureReason.length <= 4000 ? { failureReason: note.failureReason } : {}) });
      }
    }
  }
  let timeline: { readonly cuts: DesignTimelineCut[] } | undefined;
  if (raw.timeline !== undefined) {
    if (!isObj(raw.timeline) || !Array.isArray(raw.timeline.cuts)) errors.push('board.timeline.cuts must be an array');
    else {
      const ids = new Set<string>();
      const cuts: DesignTimelineCut[] = [];
      for (const cut of raw.timeline.cuts) {
        if (!isObj(cut) || !isNonEmpty(cut.id) || ids.has(cut.id) || !isNonEmpty(cut.frameId) || !isFiniteNum(cut.startSeconds) || !isFiniteNum(cut.endSeconds) || cut.startSeconds < 0 || cut.endSeconds <= cut.startSeconds) { errors.push('board.timeline: invalid cut'); continue; }
        ids.add(cut.id);
        cuts.push({ id: cut.id, frameId: cut.frameId, startSeconds: cut.startSeconds, endSeconds: cut.endSeconds });
      }
      timeline = { cuts };
    }
  }
  let momentNotes: DesignMomentNote[] | undefined;
  if (raw.momentNotes !== undefined) {
    if (!Array.isArray(raw.momentNotes)) errors.push('board.momentNotes must be an array');
    else {
      momentNotes = [];
      const ids = new Set<string>();
      for (const note of raw.momentNotes) {
        if (!isObj(note) || !isNonEmpty(note.id) || ids.has(note.id) || !isNonEmpty(note.cutId) || !isFiniteNum(note.momentSeconds) || note.momentSeconds < 0 || !isNonEmpty(note.text) || note.text.length > 4000 || (note.status !== 'open' && note.status !== 'done') || (note.failureReason !== undefined && (typeof note.failureReason !== 'string' || note.failureReason.length > 4000))) { errors.push('board.momentNotes: invalid note'); continue; }
        ids.add(note.id);
        momentNotes.push({ id: note.id, cutId: note.cutId, momentSeconds: note.momentSeconds, text: note.text, status: note.status, ...(typeof note.failureReason === 'string' ? { failureReason: note.failureReason } : {}) });
      }
    }
  }
  if (errors.length > 0) return { ok: false, errors };
  return {
    ok: true,
    board: {
      ...(layerNotes === undefined ? {} : { layerNotes }),
      ...(momentNotes === undefined ? {} : { momentNotes }),
      ...(timeline === undefined ? {} : { timeline }),
      schema: 1,
      id: raw.id as string,
      projectId: raw.projectId as string,
      title: raw.title as string,
      activeDevice: raw.activeDevice as DesignDevice,
      themeTokens,
      components,
      steps,
      frames,
      updatedAt: raw.updatedAt as string,
    },
  };
}

/** Construct a validated DesignBoard. Throws on invalid contract invariants. */
export function createDesignBoard(input: CreateDesignBoardInput): DesignBoard {
  const candidate: DesignBoard = {
    schema: 1,
    id: input.id,
    projectId: input.projectId,
    title: input.title,
    activeDevice: input.activeDevice ?? 'web',
    themeTokens: input.themeTokens ?? {},
    components: input.components ?? {},
    steps: input.steps ?? [],
    frames: input.frames ?? [],
    ...(input.timeline === undefined ? {} : { timeline: input.timeline }),
    ...(input.layerNotes === undefined ? {} : { layerNotes: input.layerNotes }),
    ...(input.momentNotes === undefined ? {} : { momentNotes: input.momentNotes }),
    updatedAt: input.updatedAt ?? new Date(0).toISOString(),
  };
  const checked = validateDesignBoard(candidate);
  if (!checked.ok) throw new Error(`invalid design board: ${checked.errors.join('; ')}`);
  return checked.board;
}

/** Pair an existing step and frame bidirectionally (detaching any prior 1:1 link cleanly). */
export function linkStepAndFrame(board: DesignBoard, stepId: string, frameId: string, updatedAt = board.updatedAt): DesignBoard {
  const step = board.steps.find((s) => s.id === stepId);
  const frame = board.frames.find((f) => f.id === frameId);
  if (!step) throw new Error(`step not found: ${stepId}`);
  if (!frame) throw new Error(`frame not found: ${frameId}`);

  const nextSteps = board.steps.map((s) => {
    if (s.id === stepId) return { ...s, frameId };
    if (s.frameId === frameId) return { ...s, frameId: null };
    return s;
  });
  const nextFrames = board.frames.map((f) => {
    if (f.id === frameId) return { ...f, stepId };
    if (f.stepId === stepId) return { ...f, stepId: null };
    return f;
  });
  return { ...board, steps: nextSteps, frames: nextFrames, updatedAt };
}

/** Break the bidirectional link between a step and its linked frame (fail closed if missing). */
export function unlinkStepAndFrame(board: DesignBoard, stepId: string, updatedAt = board.updatedAt): DesignBoard {
  const step = board.steps.find((s) => s.id === stepId);
  if (!step) throw new Error(`step not found: ${stepId}`);
  const linkedFrameId = step.frameId;
  const nextSteps = board.steps.map((s) => (s.id === stepId ? { ...s, frameId: null } : s));
  const nextFrames = board.frames.map((f) => (f.id === linkedFrameId || f.stepId === stepId ? { ...f, stepId: null } : f));
  return { ...board, steps: nextSteps, frames: nextFrames, updatedAt };
}

/** Atomically add a new flow step and frame already linked bidirectionally; refuses duplicate IDs. */
export function addLinkedStepAndFrame(
  board: DesignBoard,
  entry: { readonly step: Omit<DesignFlowStep, 'frameId'>; readonly frame: Omit<DesignFrame, 'stepId'>; readonly updatedAt?: string },
): DesignBoard {
  if (board.steps.some((s) => s.id === entry.step.id)) throw new Error(`duplicate step id: ${entry.step.id}`);
  if (board.frames.some((f) => f.id === entry.frame.id)) throw new Error(`duplicate frame id: ${entry.frame.id}`);
  const step: DesignFlowStep = { ...entry.step, frameId: entry.frame.id };
  const frame: DesignFrame = { ...entry.frame, stepId: entry.step.id };
  const candidate: DesignBoard = {
    ...board,
    steps: [...board.steps, step],
    frames: [...board.frames, frame],
    updatedAt: entry.updatedAt ?? board.updatedAt,
  };
  const checked = validateDesignBoard(candidate);
  if (!checked.ok) throw new Error(`invalid linked step/frame: ${checked.errors.join('; ')}`);
  return checked.board;
}

/** Switch device viewport across the board (or one targeted frame) while preserving all links, tokenRefs, and componentIds. */
export function switchDesignDevice(
  board: DesignBoard,
  device: DesignDevice,
  opts: { readonly frameId?: string; readonly updatedAt?: string } = {},
): DesignBoard {
  const spec = DESIGN_DEVICE_SPECS[device];
  if (!spec) throw new Error(`unsupported design device: ${String(device)}`);
  if (opts.frameId !== undefined && !board.frames.some((f) => f.id === opts.frameId)) {
    throw new Error(`frame not found: ${opts.frameId}`);
  }
  const usedIds = new Set<string>();
  if (device === 'desktop') {
    for (const frame of board.frames) visitLayerTree(frame.layers, (layer) => { if (layer.dataEl) usedIds.add(layer.dataEl); });
  }
  let nextId = 1;
  const prepareLayers = (layers: readonly DesignLayer[]): DesignLayer[] => layers.map((layer) => {
    const requiresId = ['container', 'button', 'input', 'component'].includes(layer.kind);
    let dataEl = layer.dataEl;
    if (requiresId && !dataEl?.trim()) {
      do { dataEl = `design.layer.${nextId++}`; } while (usedIds.has(dataEl));
      usedIds.add(dataEl);
    }
    return { ...layer, ...(dataEl !== undefined ? { dataEl } : {}), ...(layer.children ? { children: prepareLayers(layer.children) } : {}) };
  });
  return {
    ...board,
    ...(opts.frameId === undefined ? { activeDevice: device } : {}),
    frames: board.frames.map((frame) => {
      if (opts.frameId !== undefined && frame.id !== opts.frameId) return frame;
      return {
        ...frame,
        device: spec.device,
        width: spec.width,
        height: spec.height,
        ...(device === 'desktop' ? { layers: prepareLayers(frame.layers) } : {}),
      };
    }),
    updatedAt: opts.updatedAt ?? board.updatedAt,
  };
}

/** Collect every sorted unique token reference used across a frame's layer hierarchy. */
export function collectFrameTokenRefs(frame: DesignFrame): string[] {
  const refs = new Set<string>();
  visitLayerTree(frame.layers, (layer) => {
    for (const tokenName of Object.values(layer.tokenRefs)) refs.add(tokenName);
  });
  return [...refs].sort();
}

/** Collect every sorted unique componentId referenced across a frame's layer hierarchy. */
export function collectFrameComponentIds(frame: DesignFrame): string[] {
  const ids = new Set<string>();
  visitLayerTree(frame.layers, (layer) => {
    if (layer.componentId) ids.add(layer.componentId);
  });
  return [...ids].sort();
}

export function serializeDesignBoard(board: DesignBoard): string {
  const checked = validateDesignBoard(board);
  if (!checked.ok) throw new Error(`cannot serialize invalid design board: ${checked.errors.join('; ')}`);
  return JSON.stringify(checked.board, null, 2);
}

export function parseDesignBoardJson(jsonText: string, opts: { readonly requireDefinedRefs?: boolean } = {}): DesignValidationResult {
  let parsed: unknown;
  try { parsed = JSON.parse(jsonText); } catch (e) {
    return { ok: false, errors: [`corrupt design JSON: ${e instanceof Error ? e.message : String(e)}`] };
  }
  return validateDesignBoard(parsed, opts);
}

/** Map every data-el in the board to its frame, layer and (optional) CSS source anchor — the renderer pick lookup table. */
export function buildDesignSourceMap(board: DesignBoard): Record<string, DesignSourceMapEntry> {
  const map: Record<string, DesignSourceMapEntry> = {};
  for (const frame of board.frames) {
    visitLayerTree(frame.layers, (layer) => {
      if (!layer.dataEl || map[layer.dataEl]) return;
      map[layer.dataEl] = {
        dataEl: layer.dataEl,
        frameId: frame.id,
        layerId: layer.id,
        layerName: layer.name,
        ...(layer.text !== undefined ? { layerText: layer.text } : {}),
        source: layer.source ? { file: layer.source.file, selector: layer.source.selector } : null,
      };
    });
  }
  return map;
}
