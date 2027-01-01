export const SAVED_KINDS = ['page', 'video', 'x', 'note', 'picture', 'sketch', 'sound', 'idea'] as const;
export type SavedKind = typeof SAVED_KINDS[number];
export const WAYS = ['chat', 'design', 'build'] as const;
export type Way = typeof WAYS[number];
/** What an idea came from, and what came out of it. */
export interface CameFrom { id: string; title: string; kind: SavedKind; words: string; /** Whose words, when the source says it. */ who: string | null }
export interface WentTo { way: Way; ref: string; title: string; at: string }
export type Reading = 'waiting' | 'read' | 'part' | 'none';
export interface SavedThing {
  id: string; kind: SavedKind; title: string; address: string | null; site: string | null; who: string | null; length: number | null;
  /** The first words, for a card. */
  start: string;
  picture: boolean; summary: string | null; tags: string[]; reading: Reading; missing: string | null; note: string;
  state: 'here' | 'away'; savedAt: string; topAt: string; awayAt: string | null; version: number; bytes: number;
}
export interface SavedPiece extends SavedThing { body: string; links: { name: string; id: string | null }[]; back: { id: string; title: string; kind: SavedKind }[]; perhaps: { id: string; title: string } | null; from: CameFrom[]; went: WentTo[] }
