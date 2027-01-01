// WEAVE-CAPTAIN-FLEET-TEMPLATE. A captain fleet is one weave: split, lend seats, carry pieces through
// handover@1, check and gather (C1); changing the number of seats or the kind of bodies changes values,
// not the picture (C2); a piece whose server disappears goes on elsewhere and the weave shows both
// places (E1). The weave runs on the shipped template (graphs/unions/templates/weave/captain-fleet.yaml)
// with the real engines: lendSeats, runCaptain, readReceipt and the shipped handover@1 unit. Only the
// body launch is synthetic. Sim: eln sim run fleet/WEAVE-CAPTAIN-FLEET-TEMPLATE.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runGraph } from '../../../graph-runner/runner.js';
import { loadFleetConductorPolicy, readLedger, type ConductorDeps, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { lendSeats } from '../../../kit/fleet-conductor/seat-lease.js';
import { captainFleetHandlers, handoverWorkOf, type CaptainFleetAsk } from '../../../kit/union-spec/captain-fleet.js';
import { envelopeId, type WorkEnvelope } from '../../../kit/grid/envelope.js';
import type { GridAnswer } from '../../../kit/grid/captain.js';
import type { HandoverRow, SavedWork } from '../../../kit/handover/index.js';
import { envelope } from './grid-work-envelope.js';
import type { SimWorldScenario } from '../types.js';

const T0 = Date.parse('2026-12-24T00:00:00Z'), MIN = 60_000, END = T0 + 60 * MIN;
const BASE = '0'.repeat(40), HEAD = '1'.repeat(40);
const TEMPLATE = join(import.meta.dir, '../../../../graphs/unions/templates/weave/captain-fleet.yaml');

/** The fleet's pieces: five files, one of them written by two envelopes (they share one body), and the piece of f3 whose server disappears. */
const pieces = (): WorkEnvelope[] => [
  envelope({ do: 'Repair src/f0.ts.', write: ['src/f0.ts'] }),
  envelope({ do: 'Also src/f0.ts.', write: ['src/f0.ts'] }),
  envelope({ do: 'Repair src/f1.ts.', write: ['src/f1.ts'] }),
  envelope({ do: 'Repair src/f2.ts.', write: ['src/f2.ts'] }),
  envelope({ do: 'Repair src/f3.ts.', write: ['src/f3.ts'] }),
  envelope({ do: 'Repair src/f4.ts.', write: ['src/f4.ts'] }),
];
const cutPiece = (): WorkEnvelope => pieces()[4]!;

interface WeaveResult { readonly outcome: string; readonly seats: readonly { seat: string; places: number }[]; readonly done: number; readonly stuck: number; readonly stopped: string | null; readonly handed: readonly HandoverRow[]; readonly gathered: readonly string[]; readonly body: string }
interface OneRun { readonly path: readonly string[]; readonly result: WeaveResult; readonly rows: readonly HandoverRow[]; readonly most: number; readonly seatsOf: (id: string) => readonly string[]; readonly groupSizes: readonly number[]; readonly lent: number }

/** One run of the weave on the shipped template: real lendSeats, real handover@1 carry, synthetic launch. */
async function oneWeave(root: string, tag: string, places: number, body: 'subagent' | 'child-harness'): Promise<OneRun> {
  const dir = join(root, tag, 'ledger', 'loop-agents', 'fleet-conductor');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: {}, batches: {}, pregates: {} }));
  const carry = join(root, tag, 'carry');
  const hosts = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'], state = { cap: 1, blocked: false };
  const policy = loadFleetConductorPolicy();
  const ports = { clock: () => T0, hosts: () => hosts, market: () => 'spot',
    resourceRoom: (_h: string, _n: unknown, _b: unknown, bodies: unknown[]) => ({ cap: state.cap, left: state.blocked ? 0 : Math.max(0, state.cap - (bodies?.length ?? 0)), slots: state.cap }),
    batchHost: (h: string) => ({ hostname: h, cpus: 16, load1: 1, totalRamMb: 131072, freeRamMb: 120000, measuredAt: new Date(T0).toISOString() }),
    sandbox: () => true, preemptible: () => false, goingAway: () => false, machineEnded: () => false, accountPin: () => ({ account: null, why: 'sim' }) } as unknown as ConductorPorts;
  const d = (): ConductorDeps => ({ dir, now: new Date(T0), liveNow: () => new Date(T0), runId: `sim-${tag}`, policy, ports });
  const all = pieces(), cut = all[4]!;
  const rows: HandoverRow[] = [], seatsOf = new Map<string, string[]>(), launched = new Map<string, number>();
  const groupSizes: number[] = [];
  let most = 0, live = 0;
  const ask: CaptainFleetAsk = {
    goal: `Repair the six pieces of one chunk on ${places} seat(s) with ${body} bodies.`, envelopes: all, places, body,
    captain: `captain-${tag}`, batch: `batch-${tag}`, until: END, now: () => T0,
    lend: want => lendSeats(d(), `captain-${tag}`, want),
    launch: async (group, seat) => {
      live++; most = Math.max(most, live); groupSizes.push(group.length);
      const place = seat?.seat ?? 'none';
      const answers: GridAnswer[] = group.map(e => {
        const id = envelopeId(e), n = (launched.get(id) ?? 0) + 1; launched.set(id, n);
        seatsOf.set(id, [...(seatsOf.get(id) ?? []), place]);
        const reply = n === 1 && e === cut
          ? [`GRID_RECEIPT ${id}`, ...e.done.map(x => `${x.id} not-done the body was cut mid-work`), 'GRID_END'].join('\n')
          : [`GRID_RECEIPT ${id}`, ...e.done.map(x => `${x.id} proven tsc on ${e.write[0]}`), 'GRID_END'].join('\n');
        return { envelope: id, reply };
      });
      await new Promise(r => setTimeout(r, 5));
      live--;
      return answers;
    },
    settle: r => r.complete ? 'taken' as const : 'again' as const,
    cut: e => e === cut,
    saved: work => work === handoverWorkOf(cut) ? { work, base: BASE, head: HEAD, turn: 1, at: T0 } : null,
    record: row => { rows.push(row); },
    carryDir: carry,
  };
  const run = await runGraph(TEMPLATE, { quiet: true, deps: { root: join(root, tag, 'graph-run'), inProcessHandlers: captainFleetHandlers(ask) } });
  const node = run.nodes.find(n => n.nodeId === run.path[0]);
  assert.ok(node?.ok, `the weave did not run: ${node?.error ?? run.status}`);
  const said = JSON.parse(String(node!.output)) as { outcome: string; result: WeaveResult };
  return { path: run.path, result: said.result, rows, most, seatsOf: id => seatsOf.get(id) ?? [], groupSizes, lent: Object.keys(readLedger(d()).lent ?? {}).length };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WEAVE-CAPTAIN-FLEET-TEMPLATE',
  title: 'A captain fleet is one weave: split, lend seats, carry pieces through handover@1, check and gather',
  async run(ctx) {
    try {
      // C1 the weave does the five steps, on the shipped template
      const a = await oneWeave(ctx.universeRoot, 'a', 2, 'subagent');
      assert.deepEqual(a.path, ['run', 'done'], JSON.stringify(a.path));
      assert.ok(a.groupSizes.includes(2), `the two pieces on one file did not go to one body: ${JSON.stringify(a.groupSizes)}`);
      assert.ok(a.lent >= 2, `the conductor lent no seats: ${a.lent}`);
      assert.deepEqual([a.result.done, a.result.stuck, a.result.stopped, a.result.gathered.length, a.most], [6, 0, null, 6, 2], JSON.stringify(a.result));
      // carry: the cut piece went through handover@1, from the saved commit, and its row is recorded
      assert.equal(a.rows.length, 1, JSON.stringify(a.rows));
      assert.deepEqual([a.rows[0]!.exit, a.rows[0]!.from, a.rows[0]!.resumed, a.rows[0]!.mine], ['moved', HEAD, true, true], JSON.stringify(a.rows[0]));
      // E1 a piece whose server disappears goes on elsewhere, and the weave shows both places
      const cut = envelopeId(cutPiece());
      assert.equal(a.seatsOf(cut).length, 2, `the cut piece ran ${a.seatsOf(cut).length} times`);
      assert.notEqual(a.seatsOf(cut)[0], a.seatsOf(cut)[1], `both runs were on the same seat: ${JSON.stringify(a.seatsOf(cut))}`);
      ctx.recorder.event('captain-fleet', { run: 'a', cutPiece: cut, places: a.seatsOf(cut), handed: a.rows.map(r => [r.exit, r.from]) });
      // C2 fewer seats change the values, not the picture
      const b = await oneWeave(ctx.universeRoot, 'b', 1, 'subagent');
      assert.deepEqual(b.path, ['run', 'done'], JSON.stringify(b.path));
      assert.deepEqual([b.result.done, b.result.stuck, b.result.stopped, b.result.gathered.length, b.rows.length], [6, 0, null, 6, 1], JSON.stringify(b.result));
      assert.equal(b.most, 1, 'one seat runs one body at a time');
      assert.equal(b.result.seats.reduce((n, s) => n + s.places, 0), 1, JSON.stringify(b.result.seats));
      assert.deepEqual(b.rows[0] ? [b.rows[0].exit, b.rows[0].from, b.rows[0].resumed] : [], ['moved', HEAD, true], 'the cut piece is still carried');
      // C2 another kind of body changes the values, not the picture
      const c = await oneWeave(ctx.universeRoot, 'c', 2, 'child-harness');
      assert.deepEqual(c.path, ['run', 'done'], JSON.stringify(c.path));
      assert.deepEqual([c.result.done, c.result.gathered.length, c.rows.length, c.most], [6, 6, 1, 2], JSON.stringify(c.result));
      assert.equal(c.result.body, 'child-harness');
      ctx.recorder.event('captain-fleet', { runs: ['b', 'c'], picture: 'split, lend, run and check, carry, gather', values: { seats: b.result.seats.length, body: c.result.body } });
      return { ok: true };
    } catch (error) {
      return { ok: false as const, reason: 'the weave does not hold', diff: String(error instanceof Error ? error.message : error).replace(/\s+/gu, ' ').slice(0, 1800) };
    }
  },
}];
