// 12-31: headquarters wanted an idle server to leave, a listener repeated that word as if the cloud had said it, and the server stayed for 90 minutes. A pass of the
// refill began for it every minute, and it would never have got work again. The shipped loop and the shipped word; the ledger and the servers are made up.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy } from '../../../kit/fleet-conductor/graph-nodes.js';
import { refillLoop } from '../../../kit/fleet-conductor/refill.js';
import { acceptSpotSignal, endStaleLeave, spotDrain } from '../../../worker/spot-park.js';
import type { SimWorldScenario } from '../types.js';

const MIN = 60_000, none = (): void => undefined;
export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'A-SERVER-THAT-STAYS-COSTS-NO-ROUND', title: 'A server long past its time starts no pass, one that leaves now does, and a stay gives it work again', async run(ctx) {
  try {
    const root = mkdtempSync(join(ctx.universeRoot, 'stays-')), now = Date.now(), iso = (ms: number): string => new Date(ms).toISOString(), policy = loadFleetConductorPolicy();
    const passes = async (times: Record<string, string>): Promise<string[][]> => {
      const dir = mkdtempSync(join(root, 'hq-')), back: string[][] = [], batch = (host: string) => ({ id: host, host, goals: [], at: iso(now - 90 * MIN), state: 'placed', account: null, executionPath: 'subagent', lease: { at: iso(now), obeys: true } });
      writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ pregates: {}, goals: {}, batches: Object.fromEntries(Object.keys(times).map(h => [h, batch(h)])) }));
      const ports = { hosts: () => [], endedBatches: async () => [], renewLeasesAhead: async () => null, drain: (h: string) => times[h] ? { signal: 'interrupt', time: times[h] } : null };
      await refillLoop(() => ({ dir, runId: 'r', now: new Date(now), policy, ports }) as never, { ...policy.refill, loopSec: 0.5, everySec: 0.05, leavingSec: 0, roomSec: 3600 }, async (_d, _known, taken) => { if (taken?.length) back.push([...taken]); return { outcome: 'none' }; });
      return back;
    };
    assert.deepEqual(await passes({ stayed: iso(now - 11 * MIN) }), [], 'a server that stayed began a pass');
    const leaving = await passes({ stayed: iso(now - 90 * MIN), leaves: iso(now + MIN), left: iso(now - 2 * MIN), odd: 'no time' });
    assert.ok(leaving.length > 0); for (const hosts of leaving) assert.deepEqual([...hosts].sort(), ['leaves', 'left', 'odd']);

    // Headquarters' own word, said again by the listener with the same time: it stays headquarters' word, and ends when the server stayed.
    const word = 'server-a', at = iso(now), file = join(root, 'spot-park', `${word}.json`), old = (): void => utimesSync(file, new Date(now - 60 * MIN), new Date(now - 60 * MIN)); mkdirSync(join(root, 'spot-park'), { recursive: true });
    acceptSpotSignal(root, word, 'interrupt', at, now - 60 * MIN, none, none, true); acceptSpotSignal(root, word, 'interrupt', at, now - 60 * MIN, none, none); old();
    assert.equal(spotDrain(root, word)?.voluntary, undefined, 'its bodies are moved as before'); assert.equal(endStaleLeave(root, word, now, 90 * MIN), false); assert.equal(endStaleLeave(root, word, now, 30 * MIN), true); assert.equal(spotDrain(root, word), null);
    // The cloud's word has a time of its own. It replaces that of headquarters and never ends by itself.
    acceptSpotSignal(root, word, 'interrupt', at, now - 60 * MIN, none, none, true); acceptSpotSignal(root, word, 'interrupt', iso(now + MIN), now - 60 * MIN, none, none); old();
    assert.equal(endStaleLeave(root, word, now, 30 * MIN), false); assert.equal(spotDrain(root, word)?.time, iso(now + MIN));
    return { ok: true };
  } catch (error) { return { ok: false, reason: 'a server that stays keeps the rounds busy or never works again', diff: String((error as Error)?.stack ?? error).slice(0, 1200) }; }
} }];
