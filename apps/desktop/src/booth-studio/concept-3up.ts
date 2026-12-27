import { findShelfItem } from './prop-shelf.js';
import { arrangeConcept, briefNeeds, placeOfNeed, propSize } from './concept-layout.js';
import { boothStrings, t } from './booth-strings.js';
import config from '../../../../graphs/policies/booth-studio-concept.yaml';
import wordsPolicy from '../../../../graphs/policies/booth-studio-concept-words-policy.yaml';
import { boothScene, boothStudioPolicy, checkImageFile, studioReducer, type BoothDims, type StudioAsset, type StudioState } from './booth-model.js';
import { listLightingPresets } from './lighting.js';
import { initialPropState, placeProp, propPolicy, propReducer, type PropBounds, type PropState } from './gen3d-props.js';

export const briefFields = ['event', 'area', 'tone', 'requirements'] as const;
export type Brief = Record<typeof briefFields[number], string>;
export type Palette = readonly [string, string, string];
const panels = ['back', 'fascia'] as const;
type Art<T> = Record<typeof panels[number], T>;
export interface ConceptPlan {
  axis: string;
  name: string;
  summary: string;
  mood: string;
  flow: string;
  material: string;
  colors: Palette;
  prompts: Art<string>;
  /** `for` = the thing of the brief this piece shows. */
  props: readonly { name: string; asset?: string; for?: string; x: number; z: number; heightM: number }[];
  /** Pieces that found no room in this booth. */
  leftOut?: readonly string[];
  texts?: Art<string>;
  lighting?: string;
  form?: string;
  floor?: string;
}

export const conceptPolicy = config as {
  theme: { accent: string; secondary: string };
  art: { width: number; height: number; fasciaWidth: number; fasciaHeight: number };
  prop: { bounds: PropBounds; faces: number; positionLimit: number };
  axes: readonly ConceptPlan[];
};

export const conceptWordsPolicy = wordsPolicy;
export type ConceptPicture = ({ kind: 'sample'; colors: Palette } | { kind: 'generated'; blob: Blob }) & { text?: string };
export type ConceptCard = { id?: string; plan: ConceptPlan; art: Art<ConceptPicture> };
export interface ConceptSeams {
  /** `missing` = what the first answer left out of its plans. */
  planConcepts?: (brief: Brief, missing?: readonly string[]) => Promise<readonly ConceptPlan[] | undefined>;
  generateImage?: (prompt: string) => Promise<Blob | undefined>;
}

export function sampleBrief(translate: (key: string) => string): Brief {
  return Object.fromEntries(briefFields.map(field => [field, translate(`concept.sample.${field}`)])) as Brief;
}

export function planProblem(plan: ConceptPlan, dims: BoothDims = boothStudioPolicy().booth): string | undefined {
  if (!plan || ![plan.axis, plan.name, plan.summary, plan.mood, plan.flow, plan.material,
    plan.prompts?.back, plan.prompts?.fascia].every(value => typeof value === 'string' && value.trim())
    || !Array.isArray(plan.colors) || plan.colors.length !== conceptPolicy.axes[0]!.colors.length
    || !plan.colors.every(color => typeof color === 'string' && /^#[\da-f]{6}$/iu.test(color))
    || !Array.isArray(plan.props) || plan.props.length > propPolicy.maxCount) return 'concept.invalid';
  for (const prop of plan.props) {
    if (!prop || typeof prop.name !== 'string' || !prop.name.trim()
      || ![prop.x, prop.z, prop.heightM].every(Number.isFinite)
      || prop.heightM < propPolicy.minHeightM || prop.heightM > propPolicy.maxHeightM) return 'concept.invalid';
    const position = { x: prop.x * dims.widthM, z: prop.z * dims.depthM };
    // Furniture of the shelf is moved to a free spot later; it only has to be meant for this booth.
    if (findShelfItem(prop.asset ?? '') ? Math.max(Math.abs(prop.x), Math.abs(prop.z)) > conceptPolicy.prop.positionLimit
      : placeProp(conceptPolicy.prop.bounds, prop.heightM, dims, position, 0).clamped) return 'concept.outside';
  }
  if (plan.lighting && !listLightingPresets().includes(plan.lighting)) return 'concept.invalid';
  if (plan.texts && ![plan.texts.back, plan.texts.fascia].every(value => typeof value === 'string' && value.trim())) return 'concept.invalid';
  return undefined;
}

function samplePlans(brief: Brief): ConceptPlan[] {
  const wanted = briefNeeds(brief.requirements);
  return conceptPolicy.axes.map((plan, index) => ({ ...plan,
    texts: { back: [brief.event, ...wanted][index] ?? brief.event, fascia: brief.event } }));
}

function checkPlans(plans: readonly ConceptPlan[], wanted: readonly string[], dims: BoothDims) {
  const seen = new Set<string>();
  const rejected: { index: number; reason: string }[] = [];
  if (!Array.isArray(plans) || plans.length !== conceptPolicy.axes.length) return { plans: [] as ConceptPlan[], rejected, complete: false };
  const kept = (plans as readonly ConceptPlan[]).filter((plan, index) => {
    let reason = planProblem(plan, dims);
    const fingerprint = JSON.stringify([plan?.colors, plan?.props, plan?.texts, plan?.prompts]);
    if (!reason && (seen.has(plan.axis) || seen.has(fingerprint))) reason = 'concept.duplicate';
    if (reason) { rejected.push({ index, reason }); return false; }
    seen.add(plan.axis);
    seen.add(fingerprint);
    return true;
  });
  return { plans: kept.map(plan => arrangeConcept(plan, dims, wanted)), rejected, complete: true };
}

function leftUndone(plans: readonly ConceptPlan[], wanted: readonly string[], dims: BoothDims): string[] {
  return plans.flatMap(plan => wanted.filter(need => !placeOfNeed(need, plan, dims)));
}

export async function createConcepts(input: Partial<Brief>, seams: ConceptSeams = {}, fallback = sampleBrief(key => t(boothStrings.default_locale, key)), dims: BoothDims = boothStudioPolicy().booth) {
  const brief = { ...fallback };
  for (const field of briefFields) brief[field] = input[field]?.trim() || fallback[field];
  const notices: string[] = [];

  let usedSampleImages = !seams.generateImage;
  const wanted = briefNeeds(brief.requirements);
  let made: ReturnType<typeof checkPlans>;
  try {
    const planned = seams.planConcepts ? await seams.planConcepts(brief) : undefined;
    if (!planned) notices.unshift('concept.samplePlans');
    made = checkPlans(planned ?? samplePlans(brief), wanted, dims);
    // What the customer calls required belongs in every concept: the planner is asked once more for what is not in one.
    const missing = planned ? leftUndone(made.plans, wanted, dims) : [];
    if (missing.length) {
      const again = await seams.planConcepts!(brief, [...new Set(missing)]).then(plans => plans && checkPlans(plans, wanted, dims), () => undefined);
      if (again && again.plans.length >= made.plans.length && leftUndone(again.plans, wanted, dims).length < missing.length) made = again;
    }
  } catch {
    return { brief, notices: [...notices, 'concept.planFailed'], cards: [], rejected: [] };
  }
  const { plans: arranged, rejected } = made;
  if (!made.complete) return { brief, notices: [...notices, 'concept.count'], cards: [], rejected };

  async function picture(plan: ConceptPlan, panel: keyof Art<unknown>): Promise<ConceptPicture> {
    const text = plan.texts?.[panel] ?? brief.event;
    if (!seams.generateImage) return { kind: 'sample', colors: plan.colors, text };
    const context = briefFields.map(field => brief[field]).join('\n');
    const blob = await seams.generateImage(`${plan.prompts[panel]}\n${conceptWordsPolicy.backgroundPrompt}\n${context}`);
    if (!blob) { usedSampleImages = true; return { kind: 'sample', colors: plan.colors, text }; }
    if (!(blob instanceof Blob) || !checkImageFile({ name: panel, type: blob.type, size: blob.size }, boothStudioPolicy()).ok) {
      throw new Error('Invalid panel image');
    }
    return { kind: 'generated', blob, text };
  }

  const results = await Promise.allSettled(arranged.map(async (plan): Promise<ConceptCard> => {
    const [back, fascia] = await Promise.all(panels.map(panel => picture(plan, panel)));
    return { id: plan.axis, plan, art: { back: back!, fascia: fascia! } };
  }));
  if (usedSampleImages) notices.push('concept.sampleImages');
  const cards = results.flatMap(result => result.status === 'fulfilled' ? [result.value] : []);
  if (!cards.length) notices.push('concept.none');
  else if (cards.length < conceptPolicy.axes.length) notices.push('concept.partial');
  return { brief, notices, cards, rejected };
}

/** Area of the booth floor not covered by the built-in counter or furniture footprints. */
export function freeFloorArea(plan: ConceptPlan, dims: BoothDims): number {
  const rects = boothScene(dims).parts.filter(part => ['counter-body', 'central-storage', 'meeting-corner'].includes(part.id)).map(({ center, size }) => ({
    x1: center[0] - size[0] / 2, x2: center[0] + size[0] / 2, z1: center[2] - size[2] / 2, z2: center[2] + size[2] / 2 }));
  for (const prop of plan.props) {
    const { bounds: { min, max }, ...size } = propSize(prop);
    const place = placeProp({ min, max }, size.heightM, dims, { x: prop.x * dims.widthM, z: prop.z * dims.depthM }, 0);
    const halfWidth = (max[0] - min[0]) * place.scale / 2, halfDepth = (max[2] - min[2]) * place.scale / 2;
    rects.push({ x1: place.x - halfWidth, x2: place.x + halfWidth, z1: place.z - halfDepth, z2: place.z + halfDepth });
  }
  const xs = [...new Set(rects.flatMap(rect => [rect.x1, rect.x2]))].sort((a, b) => a - b);
  let used = 0;
  for (let i = 1; i < xs.length; i++) {
    const left = xs[i - 1]!, right = xs[i]!;
    const intervals = rects.filter(rect => rect.x1 < right && rect.x2 > left).map(rect => [rect.z1, rect.z2] as const).sort((a, b) => a[0] - b[0]);
    let end = -Infinity, length = 0;
    for (const [start, stop] of intervals) { length += Math.max(0, stop - Math.max(start, end)); end = Math.max(end, stop); }
    used += (right - left) * length;
  }
  return Math.max(0, dims.widthM * dims.depthM - used);
}

export interface ConceptBooth {
  studio: StudioState;
  props: PropState;
  palette?: Palette;
}
export interface ConceptChange {
  previous: ConceptBooth;
  current: ConceptBooth;
}

export function applyConcept(previous: ConceptBooth, card: ConceptCard, assets: Art<StudioAsset>, id: string): ConceptChange {
  const policy = boothStudioPolicy();
  let studio = previous.studio;
  for (const kind of panels) {
    const panel = policy.panels.find(panel => panel.kind === kind);
    if (!panel) continue;
    const asset = assets[kind];
    studio = studioReducer(studio, { type: 'add-asset', asset }, policy);
    studio = studioReducer(studio, { type: 'assign', panelId: panel.id, assetId: asset.id }, policy);
    studio = studioReducer(studio, { type: 'set-fit', panelId: panel.id, fit: 'cover' }, policy);
  }
  let props = initialPropState();
  const { faces, positionLimit } = conceptPolicy.prop;
  const fraction = (value: number) => Math.max(-positionLimit, Math.min(positionLimit, value));
  for (const [index, prop] of card.plan.props.entries()) {
    const propId = `${id}-${index}`;
    const { bounds, heightM } = propSize(prop);
    props = propReducer(props, { type: 'add', id: propId, name: prop.name, shelfId: prop.asset?.startsWith('shelf:') ? prop.asset.slice(6) : undefined, bounds, faces, heightM }, studio.dims).state;
    props = propReducer(props, { type: 'move', id: propId, position: {
      x: fraction(prop.x) * studio.dims.widthM, z: fraction(prop.z) * studio.dims.depthM,
    } }, studio.dims).state;
  }
  return { previous, current: { studio, props, palette: card.plan.colors } };
}

export function undoConcept(change: ConceptChange, current?: ConceptBooth): ConceptBooth {
  if (!current) return change.previous;
  const { previous, current: applied } = change;
  const dims = JSON.stringify(current.studio.dims) !== JSON.stringify(applied.studio.dims)
    ? current.studio.dims : previous.studio.dims;
  const panels = { ...previous.studio.panels };
  for (const panelId of new Set([...Object.keys(applied.studio.panels), ...Object.keys(current.studio.panels)])) {
    const prev = previous.studio.panels[panelId];
    const app = applied.studio.panels[panelId];
    const cur = current.studio.panels[panelId];
    if (!cur) {
      delete panels[panelId];
      continue;
    }
    if (!app) {
      panels[panelId] = cur;
      continue;
    }
    const assetChanged = cur.assetId !== app.assetId;
    const fitChanged = cur.fit !== app.fit;
    if (!assetChanged && !fitChanged) continue;
    panels[panelId] = {
      assetId: assetChanged ? cur.assetId : (prev?.assetId ?? null),
      fit: fitChanged ? cur.fit : (prev?.fit ?? cur.fit),
    };
  }
  const previousAssetIds = new Set(previous.studio.assets.map(asset => asset.id));
  const conceptAssetIds = new Set(applied.studio.assets.map(asset => asset.id).filter(id => !previousAssetIds.has(id)));
  const referenced = new Set(Object.values(panels).map(panel => panel.assetId));
  const assets = current.studio.assets.filter(asset => !conceptAssetIds.has(asset.id) || referenced.has(asset.id));
  const selectedPanel = current.studio.selectedPanel !== applied.studio.selectedPanel
    ? current.studio.selectedPanel : previous.studio.selectedPanel;
  const appliedProps = new Map(applied.props.props.map(prop => [prop.id, prop]));
  const keptProps = current.props.props.filter(prop => {
    const original = appliedProps.get(prop.id);
    return !original || JSON.stringify(prop) !== JSON.stringify(original);
  });
  const keptIds = new Set(keptProps.map(prop => prop.id));
  const mergedProps = [...previous.props.props.filter(prop => !keptIds.has(prop.id)), ...keptProps];
  const selectedId = current.props.selectedId && keptIds.has(current.props.selectedId)
    ? current.props.selectedId : previous.props.selectedId;
  return {
    studio: { ...previous.studio, dims, panels, assets, selectedPanel },
    props: { props: mergedProps, selectedId },
    palette: previous.palette,
  };
}
