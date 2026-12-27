// What a concept really holds: where each piece of furniture stands, where each thing the brief asks for is shown, how
// much furniture the picture shows, and what its colours are called. No drawing here.
import policy from '../../../../graphs/policies/booth-studio-concept-words-policy.yaml';
import { boothScene, type BoothDims } from './booth-model.js';
import { placeProp, propPolicy, type PropBounds, type PropState } from './gen3d-props.js';
import { findShelfItem, shelfPosition } from './prop-shelf.js';
import { conceptPolicy, type ConceptPlan } from './concept-3up.js';

type Prop = ConceptPlan['props'][number];
type Need = { id: string; words: string[]; assets: string[]; part?: string; partName?: string };
export type Place = { where?: string; name: string };

const needs = policy.needs as Need[];
const furniture = policy.furniture as Record<string, Record<string, number>>;
const productPlace = `shelf:${policy.productPlace.item}`;

/** Furniture of the shelf keeps its own size; anything else is the plain block of the concept policy. */
export function propSize(prop: Prop): { bounds: PropBounds; heightM: number } {
  const item = findShelfItem(prop.asset ?? '');
  if (!item) return { bounds: conceptPolicy.prop.bounds, heightM: prop.heightM };
  const [w, h, d] = item.size;
  return { bounds: { min: [-w / 2, 0, -d / 2], max: [w / 2, h, d / 2] }, heightM: h };
}

/** The things the brief asks for, one by one. */
export function briefNeeds(requirements: string): string[] {
  const kinds = (text: string): number => needsIn(text).length;
  const parts = requirements.split(/[,、;·\n]+/u).flatMap((part) => {
    const both = part.split(/(?:와|과)\s+|\s+(?:및|and|&)\s+/u);
    return both.length > 1 && both.every(kinds) ? both : [part];
  });
  return [...new Set(parts.map((part) => part.trim()).filter(Boolean))];
}

function needsIn(text: string): Need[] {
  const lower = text.toLowerCase();
  return needs.filter((need) => need.words.some((word) => lower.includes(word)));
}

/**
 * Gives every concept a place for the product and lets no two pieces stand in each other: a piece that is in the way
 * goes to the nearest free spot, and one with no room at all is left out and named. What the brief asks for is added when
 * the plan forgot it, and gets its room before anything else.
 */
export function arrangeConcept(plan: ConceptPlan, dims: BoothDims, wanted: readonly string[] = []): ConceptPlan {
  const props: Prop[] = plan.props.map((prop) => ({ ...prop }));
  if (!props.some((prop) => prop.asset === productPlace)) {
    const stand = props.find((prop) => prop.asset?.startsWith('shelf:display-pedestal'));
    if (stand) stand.asset = productPlace;
    else props.push({ name: policy.productPlace.name, asset: productPlace, x: 0, z: 0, heightM: propPolicy.minHeightM });
  }
  const asked = new Set<Prop>();
  for (const text of wanted) for (const need of said(text, props) ? [] : needsIn(text)) {
    const asset = need.assets[0], there = props.find((prop) => need.assets.includes(prop.asset ?? ''));
    if (there) asked.add(there);
    else if (asset && !need.part) asked.add(props[props.length] = { name: asset.replace(':', '.'), asset, x: 0, z: -0.3, heightM: propPolicy.minHeightM });
  }
  for (const text of wanted) { const shown = said(text, props); if (shown) asked.add(shown); }
  // What the brief asks for gets its spot first, then the product, then the rest from big to small.
  const area = (prop: Prop): number => { const { bounds } = propSize(prop); return (bounds.max[0] - bounds.min[0]) * (bounds.max[2] - bounds.min[2]); };
  const rank = (prop: Prop): number => prop.asset === productPlace ? 1 : asked.has(prop) ? 0 : 2;
  const standing: PropState = { props: [], selectedId: null };
  const put = (index: number, prop: Prop, position: { x: number; z: number }): void => {
    const { bounds, heightM } = propSize(prop);
    standing.props = [...standing.props, { id: String(index), name: prop.name, bounds, heightM, rotationDeg: 0, position } as PropState['props'][number]];
  };
  const order = props.map((_, index) => index).sort((a, b) => rank(props[a]!) - rank(props[b]!) || area(props[b]!) - area(props[a]!));
  const placed = new Map<number, Prop>(), leftOut: string[] = [];
  for (const index of order) {
    const prop = props[index]!, item = findShelfItem(prop.asset ?? '');
    const wish = { x: prop.x * dims.widthM, z: prop.z * dims.depthM };
    if (!item) { const size = propSize(prop); put(index, prop, placeProp(size.bounds, size.heightM, dims, wish, 0)); placed.set(index, prop); continue; }
    const spot = placed.size < propPolicy.maxCount ? nearest(wish, dims, (point) => shelfPosition(item, dims, standing, point)) : undefined;
    if (!spot) { leftOut.push(prop.name); continue; }
    put(index, prop, spot);
    placed.set(index, { ...prop, x: spot.x / dims.widthM, z: spot.z / dims.depthM, heightM: item.size[1] });
  }
  return { ...plan, props: [...placed].sort(([a], [b]) => a - b).map(([, prop]) => prop), ...(leftOut.length ? { leftOut } : {}) };
}

function said(text: string, props: readonly Prop[]): Prop | undefined {
  return props.find((prop) => prop.for?.trim() && (text.includes(prop.for.trim()) || prop.for.includes(text)));
}

function nearest(wish: { x: number; z: number }, dims: BoothDims, free: (point: { x: number; z: number }) => { x: number; z: number } | undefined) {
  const steps = policy.productPlace.searchSteps;
  const points = [wish];
  for (let x = 0; x <= steps; x++) for (let z = 0; z <= steps; z++) points.push({ x: (x / steps - 0.5) * dims.widthM, z: (z / steps - 0.5) * dims.depthM });
  const far = (point: { x: number; z: number }): number => Math.hypot(point.x - wish.x, point.z - wish.z);
  for (const point of points.sort((a, b) => far(a) - far(b))) { const spot = free(point); if (spot) return spot; }
  return undefined;
}

/** Where one thing the brief asks for is shown. Nothing when the concept has no place for it. */
export function placeOfNeed(text: string, plan: ConceptPlan, dims: BoothDims): Place | undefined {
  const shown = said(text, plan.props);
  if (shown) return { where: whereabouts(shown), name: shown.name };
  for (const need of needsIn(text)) {
    const prop = plan.props.find((item) => need.assets.includes(item.asset ?? ''));
    if (prop) return { where: whereabouts(prop), name: prop.name };
    if (need.part && boothScene(dims).parts.some((part) => part.id === need.part)) return { name: need.partName! };
  }
  return undefined;
}

/** Why a thing the brief asks for is not in the concept: no room for it, or no furniture that shows it. */
export function whyMissing(text: string): 'noRoom' | 'noPiece' {
  return needsIn(text).length ? 'noRoom' : 'noPiece';
}

function whereabouts({ x, z }: Prop): string {
  const middle = policy.productPlace.middle;
  if (Math.abs(x) <= middle && Math.abs(z) <= middle) return 'concept-words.where.middle';
  if (Math.abs(z) >= Math.abs(x)) return z < 0 ? 'concept-words.where.back' : 'concept-words.where.front';
  return x < 0 ? 'concept-words.where.left' : 'concept-words.where.right';
}

/** Furniture as the picture shows it: the booth's own counter, and a table set is a table and its chairs. */
export function furnitureOf(plan: ConceptPlan, dims: BoothDims): Map<string, number> {
  const counts = new Map<string, number>();
  const add = (name: string, count: number): void => { counts.set(name, (counts.get(name) ?? 0) + count); };
  if (boothScene(dims).parts.some((part) => part.id === 'counter-body')) add('concept-words.piece.counter', 1);
  for (const prop of plan.props) {
    const pieces = furniture[prop.asset?.replace('shelf:', '') ?? ''];
    if (pieces) for (const [name, count] of Object.entries(pieces)) add(`concept-words.piece.${name}`, count);
    else add(findShelfItem(prop.asset ?? '') ? prop.asset!.replace(':', '.') : prop.name, 1);
  }
  return counts;
}

/** The nearest everyday name of a colour, as a string key. */
export function colorName(hex: string): string {
  const rgb = (value: string): number[] => [1, 3, 5].map((at) => Number.parseInt(value.slice(at, at + 2), 16));
  const [r, g, b] = rgb(hex) as [number, number, number];
  let best = '', least = Infinity;
  for (const [name, sample] of Object.entries(policy.colorNames as Record<string, string>)) {
    const [r2, g2, b2] = rgb(sample) as [number, number, number];
    // Weights that follow the eye more closely than plain distance («redmean»).
    const red = (r + r2) / 2;
    const distance = (2 + red / 256) * (r - r2) ** 2 + 4 * (g - g2) ** 2 + (2 + (255 - red) / 256) * (b - b2) ** 2;
    if (distance < least) { least = distance; best = name; }
  }
  return `concept-words.color.${best}`;
}
