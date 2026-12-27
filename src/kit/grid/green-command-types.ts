// GREEN-COMMAND: what the parts of the graph green-command@1 say to each other. HQ holds the whole of green with it: which yellow cell needs what next,
// which of them go into the next chunk, what came back, and how many chunks may run. It never measures and never signs: another server measures, the
// judge butler signs. No brain is asked in a round.

/** What a yellow cell needs next. The order of the rules is in ./green-state.ts; a cell stands in exactly one branch. */
export const BRANCHES = ['person', 'copied-rows', 'landing', 'new-scene', 'fix-scene', 'find-lines', 'write-list', 'stale-stamp', 'receipt', 'waits'] as const;
export type Branch = (typeof BRANCHES)[number];
/** Branches a captain works on. The others need no body: a person, the landing line, the stamping door or the official check does them. */
export const FOR_CAPTAINS: readonly Branch[] = ['write-list', 'find-lines', 'fix-scene', 'new-scene'];
/** Branches that go on while no brain has room. */
export const WITHOUT_BRAIN: readonly Branch[] = ['stale-stamp', 'receipt', 'landing'];

export interface CellState {
  readonly cell: string; readonly branch: Branch; /** one line a person can read */ readonly why: string;
  /** the most common folder of the product files its pull request changed · '' = not known */ readonly organ: string;
  /** promises of its rows, and how many of them have a stamp that still holds */ readonly parts: number; readonly proven: number;
  /** pull requests that hold its scene, for «landing» */ readonly prs?: readonly number[];
}
export interface GreenState {
  readonly at: number; /** the commit of main everything was compared with */ readonly main: string; readonly yellow: number;
  readonly cells: readonly CellState[]; /** how long the round took */ readonly tookMs: number;
}

/** A chunk that has ended, after the stamping door measured every part of every proposal again on another server. */
export interface ChunkOutcome {
  readonly batch: string; readonly endedAt: number;
  /** cells the chunk was lent */ readonly cells: readonly string[]; /** … that came to an end: the door judged them, or the captain said why it cannot be done */ readonly finished: readonly string[];
  /** cells the captain gave proposals for */ readonly proposed: readonly string[];
  /** cells whose every part the door proved */ readonly stamped: readonly string[];
  /** cells the captain called proven and the door did not */ readonly false: readonly string[];
  /** cells the door could not measure (no server, a time that ran out): neither proven nor false */ readonly unmeasured: readonly string[];
  /** why a cell is false or not measured */ readonly why?: Readonly<Record<string, string>>;
  /** US dollars, null = nobody could say */ readonly money: number | null;
  /** it wrote part lists: nothing in it can be a false green, so it says nothing about the canary */ readonly lists?: true;
}
/** The size of the canary. The table is in graphs/policies/green-command.yaml. */
export interface Step { readonly step: number; readonly chunks: number; readonly cells: number; /** above this load of HQ no new chunk */ readonly hqLoad: number }
export type StepMove = 'up' | 'down' | 'stay' | 'unmeasured';
