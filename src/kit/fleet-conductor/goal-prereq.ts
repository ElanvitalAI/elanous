// FLEET-GOAL-PREREQ-GATE — «the earlier cell is not on main yet» is a wait, not a failure.
//
// S: 12-22 the fleet's needs-decompose results were mostly a missing earlier cell (OFFICE-FANOUT-JOB, WIN-PS-FANOUT-SUBCAPTAIN …).
//    The goal was split or launched again and met the same wall.
// A: the gate already exists — a board cell's `predecessors`, read by the fleet's read node and by `eln work next`. This module only
//    feeds it: autopsy records the cells the brain named, the next read tick writes them on the board (the goal row goes, the board
//    holds the cell), and a named cell that lands on main is taken off again, so the goal is a candidate again by itself.
//    A named cell on no board cannot be a predecessor (the checklist refuses it): the ledger row holds the goal and the coordinator
//    is asked once to register it. A circular prerequisite is marked and never gated.
// 세 얼굴: 관측 = events prereq-recorded · prereq-settled / 판단 근거 = autopsy.prerequisite (policy) ⊕ board statuses ⊕ main subjects /
//          수복과 인계 = the registration ask (cards.to → prerequisite.to).

export interface GoalPrereq {
  readonly version: string;
  readonly at: string;
  /** cells this goal still waits for */
  readonly names: readonly string[];
  /** of those, the ones this gate wrote on the board (one that is gone from the cell again was cleared by someone: it is over) */
  readonly written?: readonly string[];
  /** of those, the ones no board knows */
  readonly unregistered?: readonly string[];
  /** named, but they wait for this goal themselves: marked, never gated */
  readonly cyclic?: readonly string[];
  /** a repair waits for the goal that mends a file outside its pull request (cause-elsewhere.ts): only the ledger holds it */
  readonly elsewhere?: true;
  /** the letter about a card for a hand, until it is out */
  readonly letter?: string;
}
export interface PrereqPolicy { readonly patterns: readonly RegExp[]; readonly newIdSegmentsMin: number; readonly to: string; /** absent = a repair waits for no cause */ readonly causeWaitHours?: number }
export interface PrereqCell { readonly id: string; readonly predecessors?: readonly string[] | null }

/** The cell ids named in the sentences of `answer` that speak of a missing prerequisite. `known` = the cell is on some board; an id
 *  that is not needs more segments (UTF-8 and SHA-256 are not cells). */
export function namedPrereqs(answer: string, self: string, policy: PrereqPolicy, known: (id: string) => boolean): string[] {
  const out = new Set<string>();
  for (const sentence of answer.split(/(?<=[.!?。])\s+|\n+/)) {
    if (!policy.patterns.some((p) => p.test(sentence))) continue;
    for (const [id] of sentence.matchAll(/(?<![A-Za-z0-9_-])[A-Z][A-Z0-9]*(?:-[A-Z0-9]+)+(?![A-Za-z0-9_-])/g)) {
      if (id !== self && (known(id) || id.split('-').length >= policy.newIdSegmentsMin)) out.add(id);
    }
  }
  return [...out];
}

/** Does `from` wait, directly or not, for `target`? */
export function waitsFor(from: string, target: string, cells: ReadonlyMap<string, PrereqCell>): boolean {
  const seen = new Set<string>();
  const stack = [from];
  while (stack.length) {
    const id = stack.pop()!;
    if (id === target) return true;
    if (seen.has(id)) continue;
    seen.add(id);
    stack.push(...(cells.get(id)?.predecessors ?? []));
  }
  return false;
}

export interface PrereqSettle {
  /** the cell's new predecessor list · null = the board already says so */
  readonly predecessors: readonly string[] | null;
  /** the row to keep · null = nothing left to remember */
  readonly row: GoalPrereq | null;
  /** the ledger itself still holds the goal (a cell no board knows) */
  readonly held: boolean;
  readonly met: readonly string[];
}

/** One goal's row against the boards and main. Pure. */
export function settlePrereq(cell: PrereqCell, row: GoalPrereq, facts: {
  met(id: string): boolean; known(id: string): boolean; cells: ReadonlyMap<string, PrereqCell>;
}): PrereqSettle {
  const now = cell.predecessors ?? [];
  const written = new Set(row.written ?? []);
  const met = row.names.filter((n) => facts.met(n) || (written.has(n) && !now.includes(n)));
  const open = row.names.filter((n) => !met.includes(n));
  const unregistered = open.filter((n) => !facts.known(n));
  const newCyclic = open.filter((n) => !unregistered.includes(n) && !written.has(n) && !now.includes(n) && waitsFor(n, cell.id, facts.cells));
  const gate = open.filter((n) => !unregistered.includes(n) && !newCyclic.includes(n));
  const next = [...new Set([...now.filter((n) => !(written.has(n) && met.includes(n))), ...gate])];
  const cyclic = [...new Set([...(row.cyclic ?? []), ...newCyclic])];
  const names = [...gate, ...unregistered];
  return {
    predecessors: next.length === now.length && next.every((n) => now.includes(n)) ? null : next,
    // a predecessor someone else declared is theirs to clear: only what this gate added counts as written
    row: names.length || cyclic.length ? { version: row.version, at: row.at, names,
      written: gate.filter((n) => written.has(n) || !now.includes(n)), unregistered, ...(cyclic.length ? { cyclic } : {}) } : null,
    held: unregistered.length > 0, met,
  };
}
