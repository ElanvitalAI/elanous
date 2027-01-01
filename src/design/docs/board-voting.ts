// Voting data for a drawing board. The caller must serialize mutations against the latest saved drawing;
// this module is not a collaboration service and its view is not an access-control boundary.
export interface Vote { readonly roundId: string; readonly voterId: string }
export interface Stamp { readonly voterId: string; readonly mark: string }
export interface BoardNote {
  readonly id: string;
  readonly customData?: Readonly<Record<string, unknown>> & {
    readonly elanous?: Readonly<Record<string, unknown>> & { readonly votes?: readonly Vote[]; readonly stamps?: readonly Stamp[] };
  };
}
export type DotAllowance = number | Readonly<Record<string, number>>;
export interface VotingRound { readonly id: string; readonly allowance: DotAllowance; readonly ended: boolean }

const validAllowance = (allowance: DotAllowance): boolean => typeof allowance === 'number'
  ? Number.isSafeInteger(allowance) && allowance >= 0
  : Object.keys(allowance).length > 0 && Object.entries(allowance).every(([voterId, dots]) => Boolean(voterId) && Number.isSafeInteger(dots) && dots >= 0);

export function startRound(id: string, allowance: DotAllowance): VotingRound {
  if (!id || !validAllowance(allowance)) throw new Error('Invalid voting round');
  return { id, allowance, ended: false };
}
const allowanceFor = (round: VotingRound, voterId: string): number => typeof round.allowance === 'number' ? round.allowance : round.allowance[voterId] ?? 0;
const votes = (note: BoardNote): readonly Vote[] => note.customData?.elanous?.votes ?? [];
const update = (note: BoardNote, changes: { votes?: readonly Vote[]; stamps?: readonly Stamp[] }): BoardNote => ({
  ...note, customData: { ...note.customData, elanous: { ...note.customData?.elanous, ...changes } },
});
export function placeDot(notes: readonly BoardNote[], round: VotingRound, noteId: string, voterId: string): readonly BoardNote[] {
  if (round.ended || !voterId || !notes.some(note => note.id === noteId)) return notes;
  const used = notes.reduce((n, note) => n + votes(note).filter(v => v.roundId === round.id && v.voterId === voterId).length, 0);
  if (used >= allowanceFor(round, voterId)) return notes;
  return notes.map(note => note.id === noteId ? update(note, { votes: [...votes(note), { roundId: round.id, voterId }] }) : note);
}
export function retractDot(notes: readonly BoardNote[], round: VotingRound, noteId: string, voterId: string): readonly BoardNote[] {
  if (round.ended || !voterId) return notes;
  const note = notes.find(one => one.id === noteId);
  if (!note) return notes;
  const index = votes(note).findIndex(v => v.roundId === round.id && v.voterId === voterId);
  if (index < 0) return notes;
  return notes.map(one => one === note ? update(one, { votes: votes(one).filter((_, i) => i !== index) }) : one);
}
export function endRound(round: VotingRound): VotingRound { return round.ended ? round : { ...round, ended: true }; }
/** A presentation value only: persisted votes remain readable in the drawing file. */
export function visibleCount(note: BoardNote, round: VotingRound): number | null {
  return round.ended ? votes(note).filter(v => v.roundId === round.id).length : null;
}
/** Sort only the chosen notes; ties retain their original order. */
export function sortSection(notes: readonly BoardNote[], round: VotingRound, selected: readonly string[]): readonly BoardNote[] {
  if (!round.ended) return notes;
  const ids = new Set(selected), sorted = notes.filter(note => ids.has(note.id)).sort((a, b) => visibleCount(b, round)! - visibleCount(a, round)!);
  let i = 0;
  return notes.map(note => ids.has(note.id) ? sorted[i++]! : note);
}
export function placeStamp(note: BoardNote, voterId: string, mark: string, initial: string): BoardNote {
  if (!voterId || !['👍', '❓', '❗', '✅', initial].includes(mark) || !mark || (mark === initial && Array.from(initial).length !== 1)) return note;
  return update(note, { stamps: [...(note.customData?.elanous?.stamps ?? []), { voterId, mark }] });
}
