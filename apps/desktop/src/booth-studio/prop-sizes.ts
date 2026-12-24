import pack from '../../../../graphs/policies/booth-studio-prop-sizes.yaml';

/** The real size of a thing that came without one, the stand under a thing on show, and a free place for it. */
type Size = { readonly height_m: number; readonly width_m: number };
export const propSizes = pack as {
  readonly kinds: readonly (Size & { readonly id: string; readonly words: readonly string[] })[];
  readonly product: Size;
  readonly stand: { readonly below_m: number; readonly height_m: number; readonly margin_m: number; readonly min_side_m: number; readonly foot_m: number; readonly body: string; readonly top: string };
  readonly places: readonly (readonly [number, number])[];
  readonly gap_m: number;
};

const kindOf = (name: string) => {
  const text = name.toLowerCase().replace(/[-_.]+/gu, ' ');
  return propSizes.kinds.find((kind) => kind.words.some((word) => /^[a-z ]+$/u.test(word) ? new RegExp(`\\b${word}s?\\b`, 'u').test(text) : text.includes(word)));
};

/** The height that gives the thing its usual size without making it wider than its kind is. */
export function usualHeightM(name: string, bounds: { readonly min: readonly number[]; readonly max: readonly number[] }): number {
  const size = kindOf(name) ?? propSizes.product;
  const [w, h, d] = [0, 1, 2].map((axis) => bounds.max[axis]! - bounds.min[axis]!) as [number, number, number];
  const side = Math.max(w, d);
  return Math.round((side > 0 ? Math.min(size.height_m, size.width_m * h / side) : size.height_m) * 100) / 100;
}

/** The stand under a low thing on show · null when it stands on the floor by itself. */
export function standUnder(name: string, heightM: number, footprint: { readonly widthM: number; readonly depthM: number }): { readonly heightM: number; readonly sideM: number } | null {
  const { stand } = propSizes;
  if (heightM > stand.below_m || kindOf(name)) return null;
  return { heightM: stand.height_m, sideM: Math.max(stand.min_side_m, Math.max(footprint.widthM, footprint.depthM) + stand.margin_m * 2) };
}

type Spot = { readonly x: number; readonly z: number; readonly halfX: number; readonly halfZ: number };
/** The first place where the thing touches nothing that is already there; the middle when the booth is full. */
export function freePlace(floor: { readonly widthM: number; readonly depthM: number }, taken: readonly Spot[], at: (x: number, z: number) => Spot): { x: number; z: number } {
  const free = (a: Spot): boolean => taken.every((b) => Math.abs(a.x - b.x) >= a.halfX + b.halfX + propSizes.gap_m || Math.abs(a.z - b.z) >= a.halfZ + b.halfZ + propSizes.gap_m);
  for (const [x, z] of propSizes.places) {
    const spot = at(x * floor.widthM, z * floor.depthM);
    if (free(spot)) return { x: spot.x, z: spot.z };
  }
  return { x: 0, z: 0 };
}
