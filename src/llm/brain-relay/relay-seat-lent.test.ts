import { expect, test } from 'bun:test';
import { returningPlace, seatLentCases, servedDuringTools } from '../../ux-sim/sim-world/fleet/relay-seat-lent.js';

test('a long tool lends its seat and the returning body is first', async () => { await seatLentCases(); }, 30_000);
test('without lending nobody new is served', async () => { expect([await servedDuringTools(0), await returningPlace(0)]).toEqual([0, -1]); }, 30_000);
