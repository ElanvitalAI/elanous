// THE-FIRST-PLACE-SAYS-SO — the first line a person saw of every job of the grid was «moved, turn 1: its server does not answer», although there never was a server before (12-29). Six
// patterns were asked how to repair it, and the case they left open is here too: a first start that fails and a second one that holds. Real round and handover, made-up servers.
import assert from 'node:assert/strict';
import { carryOnce, type CarryBook, type CarryPorts } from '../../../kit/grid/carry.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

async function says(root: string): Promise<unknown> {
  const play = async (captains: number | undefined, starts: (true | string)[], places = ['desk', 'spot']) => {
    let now = 1_800_000_000_000, n = 0; const said: string[] = [];
    const book = { batch: 'b', captain: 'c', at: 'no-server-yet', dir: '~/no-server-yet', until: now + 7_200_000, want: 0, chunk: { batch: 'b', captain: 'c', base: '0'.repeat(40), places: 1, envelopes: [] }, seats: [], running: {}, done: [], turn: 0, leaseUntil: 1, ...(captains === undefined ? {} : { captains }) } as unknown as CarryBook;
    const ports = { root, now: () => now, save() {}, working() {}, renew: async () => [], lend: async () => [], back: async () => 0, look: () => null, holdOwn: async () => {},
      place: async () => ({ at: places[Math.min(n, places.length - 1)]!, dir: '~/work/b' }), begin: () => starts[n++] ?? true } as unknown as CarryPorts;
    for (let i = 0; i < starts.length; i++) { said.push(String((await carryOnce(book, ports)).note)); now += 60_000; }
    return said;
  };
  // C1: the first captain of a job is called the first, with its server.
  const first = await play(0, [true]); assert.deepEqual(first, ['the first captain begins on desk, turn 1']);
  // E1: the first start fails. Nobody is called the first captain until one works, and then on the server where it does.
  const second = await play(0, ['no room', true]); assert.ok(!/first captain/u.test(second[0]!), second[0]); assert.match(second[1]!, /^the first captain begins on spot, turn 2$/u);
  // E2: a captain that takes over from another one still says why it came.
  const later = await play(1, [true]); assert.match(later[0]!, /^moved, turn 1: its server does not answer$/u);
  // E3: a book from before captains were counted had one from the beginning.
  const old = await play(undefined, [true]); assert.match(old[0]!, /^moved, turn 1: /u);
  return { first, second, later };
}
export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'THE-FIRST-PLACE-SAYS-SO', title: 'The first captain of a job is announced as the first, with its server', async run(ctx) {
  try { ctx.recorder.event('place', { seen: await says(ctx.universeRoot) }); return { ok: true as const }; }
  catch (error) { return simWorldFailure(String(error instanceof Error ? error.message : error).replace(/\s+/gu, ' ').slice(0, 900), 'a first place reads as a move'); }
} }];
