// MEMORY-STOP-LARGER-SERVER — a goal whose body gave way for memory went to any other server, often one just as small, and the try was held against it.
// Fake outside = the fleet's servers and launches (fleet-place-in-two-minutes). Real code = nodeRefill → nodeHarvest → nodePlace.
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { readLedger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { REFILL_FILE, nodeRefill } from '../../../kit/fleet-conductor/refill.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { batchRow, goal, world } from './fleet-place-in-two-minutes.js';

const STOP = 'memory: 900 MB free, under 2048 MB; this body held 9000 MB, the most';
/** `gib` = the memory of each server; the goal ran on the first one. `full` = servers without room. */
async function run(root: string, gib: Record<string, number>, full: readonly string[], minutes: readonly number[]) {
  const hosts = Object.keys(gib), w = world(root, 'w', { goals: [{ ...goal('G-1', 'placed', 'B1'), host: hosts[0]! }], batches: [batchRow('B1', ['G-1'], hosts[0])], hosts });
  w.seen.ended = ['B1'];
  const seen: string[] = [];
  for (const min of minutes) {
    const d = w.d(`tick${min}`, min);
    Object.assign(d.ports, {
      batchHost: (h: string) => ({ hostname: h, cpus: 16, load1: 1, totalRamMb: gib[h]! * 1024, freeRamMb: gib[h]! * 1000 }),
      resourceRoom: (h: string, inflight: number) => full.includes(h) ? { cap: 1, left: 0, slots: 0, why: 'full' } : { cap: 1, left: Math.max(0, 1 - inflight), slots: 1 },
      readBatch: (_: string, id: string) => id === 'B1' ? JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [{ id: 'G-1', state: 'stopped', summary: STOP, measurement: { rss_mb: 9000, body_mb: 6000, check_mb: 3000, minutes: 5 } }] }) : null,
    });
    rmSync(join(w.dir, REFILL_FILE), { force: true }); // something changed since the last look, so it places again
    await nodeRefill(d);
    seen.push(w.seen.launched.join());
  }
  const g = readLedger({ dir: w.dir }).goals['G-1']!;
  return [seen, g.attempts, g.memoryStop?.mb, g.expectedRamMb];
}

const CASES: Record<string, { title: string; run(root: string): Promise<unknown>; want: unknown }> = {
  '': { title: 'A goal that gave way for memory goes to a server with more memory than that one, with its measured size and no try counted',
    run: root => run(root, { one: 16, same: 16, large: 64 }, [], [1]), want: [['large:G-1'], 0, 9000, 6000] },
  '-FULL': { title: 'While the larger server is full the goal waits for it, and after the rest time of a failed host any server takes it',
    run: root => run(root, { one: 16, same: 16, large: 64 }, ['large'], [1, 2, 25]), want: [['', '', 'one:G-1'], 0, 9000, 6000] },
  '-NONE-LARGER': { title: 'With no larger server in the fleet the goal goes on at once on another one',
    run: root => run(root, { one: 16, same: 16 }, ['one'], [1]), want: [['same:G-1'], 0, 9000, 6000] },
};
export const CASE_NAMES = Object.keys(CASES);
export async function redOf(name: string, root: string): Promise<string | null> {
  const got = JSON.stringify(await CASES[name]!.run(root)), want = JSON.stringify(CASES[name]!.want);
  return got === want ? null : JSON.stringify({ got, want });
}
export const simWorldScenarios: readonly SimWorldScenario[] = CASE_NAMES.map(name => ({ id: `MEMORY-STOP-LARGER-SERVER${name}`, title: CASES[name]!.title, async run(ctx) {
  const red = await redOf(name, ctx.universeRoot); ctx.recorder.event('memory-stop', { ok: !red }); return red ? simWorldFailure('a goal that ran out of memory went the wrong way', red) : { ok: true }; } }));
