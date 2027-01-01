// IDLE-CARRIER-HOLDS-NOBODY · OWN-FAILURE-HAS-NO-CARRIER (OP 12-30). 109 repair goals of red pull requests waited behind 23 «carriers»
// of the same named failure; 15 carriers were themselves refused, 4 waited for files, 1 for room, the oldest for 116 hours, and 37
// goals had waited longer than twelve hours. Most names were ratchets («no two tracked files have names that differ only in case»):
// each pull request had its own pair of files, and the carrier's repair repaired nobody else's. Red drafts stayed red and unopened.
// Real: the placement of the fleet conductor, its ledger and events on disk. Synthetic: the pull requests, the red names, the server.
//   C1 · a failure that the pull request's own files cause has no carrier and makes no shared repair goal: every repair is free;
//   C2 · a goal that something of its own held in the round before carries no name: the next free goal does, the rest wait behind it;
//   E1 · a goal that has waited the policy's hours for a named failure waits no longer;
//   U1 · a carrier at work still holds the others (the rule that one failure is repaired once stands).
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { getTestStateRoot, setTestStateRoot } from '../../../nexus/paths.js';
import { nodePlace, readLedger, saveLedger } from '../../../kit/fleet-conductor/graph-nodes.js';
import type { PrReds } from '../../../kit/fleet-conductor/tries.js';
import { world } from './repair-goals-go-to-subagents.js';
import type { SimWorldScenario } from '../types.js';

const PRS = { 41: { branch: 'fleet/forty-one', file: 'src/one.py' }, 42: { branch: 'fleet/forty-two', file: 'src/two.py' }, 43: { branch: 'fleet/forty-three', file: 'src/three.py' } } as const;
const NUMBERS = [41, 42, 43], IDS = NUMBERS.map(n => `LAND-REPAIR-${n}`);
const OWN = 'no two tracked files have names that differ only in case', SHARED = 'src/shared.test.ts > rejects empty input';
const HOUR = 3_600_000; // not-policy: unit conversion

type Wait = { cell: string; carrier?: string };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'IDLE-CARRIER-HOLDS-NOBODY',
  title: 'A repair waits only behind a goal that can work, and never for a failure of its own files',
  async run(ctx) {
    const previous = getTestStateRoot();
    setTestStateRoot(join(ctx.universeRoot, 'test-state'));
    try {
      /** One placement world: three red pull requests with one failing name each · `own` = their own files cause it. */
      const place = async (name: string, own: boolean, before: (ledger: ReturnType<typeof readLedger>, now: number, waitHours: number) => void = () => {}) => {
        const w = await world(join(ctx.universeRoot, name), PRS);
        const heads = Object.values(PRS).map(p => w.tip(p.branch)), d = w.deps();
        const failing = own ? OWN : SHARED;
        const redHeads = (): Map<number, PrReds> => new Map(NUMBERS.map((pr, i) => [pr, { present: true, reds: [{ head: heads[i]!, at: 1, names: [failing], ...(own ? { own: [failing] } : {}) }] }]));
        const run = () => nodePlace({ ...d, ports: { ...d.ports, redHeads } });
        const events = () => { let text = ''; try { text = w.log(); } catch { /* no round has written yet */ }
          return text.split('\n').filter(Boolean).map(line => JSON.parse(line) as { kind: string; goals?: Wait[]; changed?: Record<string, string> }); };
        if (!own) {
          // the shared repair goal is made in the first round and has done its work: what is left is the wait behind a named carrier
          run();
          const made = readLedger(d);
          for (const g of Object.values(made.goals)) if (!IDS.includes(g.id)) g.status = 'done';
          saveLedger(d, made);
        }
        const ledger = readLedger(d);
        before(ledger, +d.now, d.policy.placement.sameFailureWaitHours);
        saveLedger(d, ledger);
        const seen = events().length;
        run();
        const after = events().slice(seen), waits = after.filter(e => e.kind === 'same-named-failure-wait').flatMap(e => e.goals ?? []);
        return { waits, shared: events().filter(e => e.kind === 'shared-red-names').length, ledger: readLedger(d) };
      };

      // C1: the failure is of each pull request's own files
      const mine = await place('own', true);
      assert.deepEqual({ shared: mine.shared, waits: mine.waits, deps: IDS.map(id => mine.ledger.goals[id]?.sharedRepairDeps ?? null), sharedGoals: Object.keys(mine.ledger.goals).filter(id => !IDS.includes(id)) },
        { shared: 0, waits: [], deps: [null, null, null], sharedGoals: [] }, 'C1: a failure of its own files has no carrier and no shared repair goal');

      // U1: a named failure outside their files · nothing holds the first goal: it carries, the two others wait behind it
      const working = await place('working', false);
      assert.deepEqual(working.waits, [{ cell: IDS[1], carrier: IDS[0] }, { cell: IDS[2], carrier: IDS[0] }], `U1: a free goal carries the name and the others wait · observed ${JSON.stringify(working.waits)} · ${JSON.stringify(IDS.map(id => working.ledger.goals[id]?.wait?.code ?? null))}`);

      // C2: the first goal was refused in the round before · it holds nobody, the next free one carries
      const idle = await place('idle', false, (ledger, now) => {
        ledger.goals[IDS[0]!]!.wait = { since: new Date(now - HOUR).toISOString(), at: new Date(now).toISOString(), code: 'repair-refused', why: 'only a server with a GitHub login may repair it' };
      });
      assert.deepEqual(idle.waits, [{ cell: IDS[2], carrier: IDS[1] }], `C2: a refused goal carries nothing; the next free goal does · observed ${JSON.stringify(idle.waits)}`);

      // E1: the third goal has waited longer than the policy's hours for the named failure
      const long = await place('long', false, (ledger, now, waitHours) => {
        ledger.goals[IDS[2]!]!.wait = { since: new Date(now - (waitHours + 1) * HOUR).toISOString(), at: new Date(now).toISOString(), code: 'same-failure', why: 'another goal already repairs the same named failure' };
      });
      assert.deepEqual(long.waits, [{ cell: IDS[1], carrier: IDS[0] }], `E1: after the hours of the policy a goal waits no longer for a named failure · observed ${JSON.stringify(long.waits)}`);

      ctx.recorder.event('idle-carrier', { own: mine.waits.length, working: working.waits.length, idle: idle.waits, long: long.waits });
      return { ok: true };
    } finally { setTestStateRoot(previous ?? null); }
  },
}];
