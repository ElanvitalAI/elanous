// WEAVE-CAPTAIN-FLEET-TEMPLATE. A captain fleet is one weave: split, lend seats, carry pieces
// through handover@1, check and gather. The trusted host binds handler:captain-fleet to the real
// engines: runCaptain (src/kit/grid/captain.ts) splits and runs the pieces, the host lends the seats
// (src/kit/fleet-conductor/seat-lease.ts in production), a cut piece is carried by the shipped
// handover@1 unit (graphs/units/handover.yaml) through runGraph, readReceipt (src/kit/grid/envelope.ts)
// checks each reply, and the rows are gathered by the one weave. Sim: eln sim run fleet/WEAVE-CAPTAIN-FLEET-TEMPLATE.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runGraph } from '../../graph-runner/runner.js';
import type { InProcessHandlerRegistry } from '../../graph-runner/in-process-registry.js';
import { runCaptain, type ChunkLease } from '../../kit/grid/captain.js';
import { envelopeId, readReceipt, type GridReceipt, type WorkEnvelope } from '../../kit/grid/envelope.js';
import type { SeatRow, SeatWant, SeatsGiven } from '../../kit/fleet-conductor/seat-lease.js';
import { folderStore, handoverHandlers, type HandoverPorts, type HandoverRow, type SavedWork } from '../../kit/handover/index.js';

/** The base of every carried piece in this weave: the commit the fleet began at. */
export const HANDOVER_BASE = '0'.repeat(40);
/** The handover@1 work name of a piece: the first 40 hex of its envelope id. */
export const handoverWorkOf = (e: WorkEnvelope): string => envelopeId(e).slice(0, 40);

/** What one run of the captain-fleet weave is asked to do. The host supplies the pieces, the seats and the seams. */
export interface CaptainFleetAsk {
  readonly goal: string;
  readonly envelopes: readonly WorkEnvelope[];
  /** seats at the same time (C2: changing this changes values, not the picture) */
  readonly places: number;
  /** which kind of body runs the pieces (C2) */
  readonly body: 'subagent' | 'child-harness';
  readonly captain: string;
  readonly batch: string;
  /** the end of the whole chunk, ms */
  readonly until: number;
  readonly now: () => number;
  /** lends the seats for the fleet (a real lendSeats call in production) */
  readonly lend: (ask: SeatWant) => Promise<SeatsGiven> | SeatsGiven;
  /** runs one group of pieces on one seat */
  readonly launch: (group: readonly WorkEnvelope[], seat: SeatRow | null) => Promise<readonly import('../../kit/grid/captain.js').GridAnswer[]> | readonly import('../../kit/grid/captain.js').GridAnswer[];
  /** HQ's settlement of a receipt */
  readonly settle: (receipt: GridReceipt) => 'taken' | 'said' | 'again' | 'stuck' | 'late' | 'lost';
  /** true when a piece's body was cut mid-work: the weave carries it through handover@1 */
  readonly cut: (envelope: WorkEnvelope, attempt: number) => boolean;
  /** where a carried piece stands, or null */
  readonly saved: (work: string) => SavedWork | null;
  /** one row for every handover, as handover@1 records it */
  readonly record: (row: HandoverRow) => void;
  /** the folder the carry graphs of this universe live in */
  readonly carryDir: string;
}

export interface CaptainFleetResult {
  readonly outcome: 'done' | 'no-quorum' | 'conflict' | 'needs-human' | 'cancelled' | 'failed';
  readonly seats: readonly SeatRow[];
  readonly done: number;
  readonly stuck: number;
  readonly said: number;
  readonly stopped: string | null;
  readonly handed: readonly HandoverRow[];
  readonly gathered: readonly string[];
  readonly body: string;
}

/** The one handler of graphs/unions/templates/weave/captain-fleet.yaml: `handler:captain-fleet`. */
export function captainFleetHandlers(ask: CaptainFleetAsk): InProcessHandlerRegistry {
  return {
    'captain-fleet': async () => {
      try {
        const result = await runCaptainFleetWeave(ask);
        return { ok: true, outcome: result.outcome, result, evidence: { body: ask.body, done: result.done, handed: result.handed.length, gathered: result.gathered.length } };
      } catch (e) {
        return { ok: true, outcome: 'failed', result: { outcome: 'failed' as const, reason: String(e) }, evidence: {} };
      }
    },
  };
}

/** One run of the weave: split, lend seats, run and check each piece, carry cut pieces through handover@1, gather. */
export async function runCaptainFleetWeave(ask: CaptainFleetAsk): Promise<CaptainFleetResult> {
  // lend seats for the fleet (a real lendSeats call in production; the host's seam here)
  const given = await ask.lend({ batch: ask.batch, want: ask.places, until: ask.until });
  const seats = given.seats;
  const handed: HandoverRow[] = [];
  const checked: GridReceipt[] = [];
  const store = folderStore(ask.carryDir);
  const tries = new Map<string, number>();
  const lease: ChunkLease = { batch: ask.batch, captain: ask.captain, until: ask.until, envelopes: ask.envelopes };
  const launch = async (group: readonly WorkEnvelope[]): Promise<readonly import('../../kit/grid/captain.js').GridAnswer[]> => {
    // A piece that is given out again runs on the next seat: the weave shows both places.
    const key = group.map(e => envelopeId(e)).join(',');
    const n = tries.get(key) ?? 0;
    tries.set(key, n + 1);
    const seat = seats[Math.min(n, Math.max(0, seats.length - 1))] ?? null;
    const answers = await ask.launch(group, seat);
    for (const e of group) {
      const receipt = readReceipt(e, answers.find(a => a.envelope === envelopeId(e))?.reply ?? '');
      checked.push(receipt);
      if (!receipt.complete && ask.cut(e, checked.length)) {
        const row = await carryThroughHandover(e, ask, store);
        if (row) handed.push(row);
      }
    }
    return answers;
  };
  const out = await runCaptain({ lease, places: Math.max(1, seats.reduce((n, s) => n + s.places, 0)), batch: launch, now: ask.now, renew: () => ask.until, settle: ask.settle });
  const gathered = ask.envelopes.map(envelopeId).filter(id => checked.some(r => r.envelope === id && r.complete));
  return { outcome: 'done', seats, done: out.done, stuck: out.stuck, said: out.said, stopped: out.stopped, handed, gathered, body: ask.body };
}

/** The parent graph of one carried piece, as carry-round.yaml includes handover@1. */
const PARENT = `graph_id: carry-piece
version: 1
entry_node: piece
terminal_nodes: [done, failed]
nodes:
  - { node_id: piece, kind: agent, recipe: 'handler:carry-piece', max_visits: 1 }
  - { node_id: handover, kind: subgraph, recipe: none, call: handover@1, max_visits: 1, budget: { inner_steps: 12 }, contract: { inputs: [work, saved, leaving, turn], tools: none, outputs: [result, evidence] }, input: { work: '$piece.result.work', saved: '$piece.result.saved', leaving: '$piece.result.leaving', turn: '$piece.result.turn' } }
  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }
  - { node_id: failed, kind: gate, recipe: none, max_visits: 1 }
edges:
  - { from: piece, on: outcome, map: { cut: handover } }
  - { from: handover, on: outcome, map: { moved: done, waits: done, fresh: done, person: done } }
`;

/** One cut piece, carried by the shipped handover@1 unit through runGraph with real commits of the folder store. */
async function carryThroughHandover(e: WorkEnvelope, ask: CaptainFleetAsk, store: ReturnType<typeof folderStore>): Promise<HandoverRow | null> {
  const work = handoverWorkOf(e);
  const saved = ask.saved(work) ?? store.read(work);
  const graphs = join(ask.carryDir, 'graphs'), units = join(graphs, 'units');
  mkdirSync(units, { recursive: true });
  writeFileSync(join(graphs, 'recipes.yaml'), '{}\n');
  writeFileSync(join(units, 'recipes.yaml'), '{}\n');
  writeFileSync(join(units, 'handover.yaml'), readFileSync(join(import.meta.dir, '../../../graphs/units/handover.yaml')));
  writeFileSync(join(graphs, 'carry-piece.yaml'), PARENT);
  const ports: HandoverPorts<string> = {
    now: () => ask.now(),
    midStep: () => null,
    save: a => a.saved,
    receive: () => true,
    ended: () => true,
    place: () => 'seat-handover',
    own: a => a.turn + 1,
    start: () => true,
    record: r => { ask.record(r); },
  };
  const run = await runGraph(join(graphs, 'carry-piece.yaml'), { quiet: true, madeByUs: true, // the text above, nothing of a member in it
    deps: { root: join(ask.carryDir, 'runs'), inProcessHandlers: { ...handoverHandlers(ports),
    'carry-piece': async () => ({ ok: true, outcome: 'cut', result: { work, saved, leaving: { why: 'the body was cut mid-work', since: ask.now() }, turn: 1 }, evidence: {} }) } } });
  const call = run.unitCalls?.at(-1), end = run.nodes.find(n => n.nodeId === call?.node);
  if (!end?.ok) return null;
  const said = JSON.parse(String(end.output)) as { outcome: string; result: Omit<HandoverRow, 'work' | 'exit'> };
  return { work, exit: said.outcome as HandoverRow['exit'], ...said.result };
}
