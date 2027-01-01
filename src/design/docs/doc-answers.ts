// What /v1/design/docs says about ids and the map. A file of its own with no import: the page reads these types.
export interface RefPlace { readonly path: string; readonly line: number; readonly text: string }
export interface RefId { readonly id: string; readonly defined: readonly RefPlace[]; readonly used: readonly RefPlace[] }
export interface Refs {
  readonly ids: readonly RefId[];
  /** Pointed at and defined nowhere. */
  readonly missing: readonly string[];
  /** Defined more than once. */
  readonly double: readonly string[];
  /** Not every document was read. */
  readonly more?: boolean;
}
export interface MapMade { readonly ok: true; readonly path: string; readonly cards: number; readonly arrows: number }
export type MapAnswer = MapMade | { readonly ok: false; readonly reason: 'nothing' | 'not-a-canvas' | 'changed' | 'outside' | 'too-large' | 'not-editable' | 'gone' | 'exists' };
