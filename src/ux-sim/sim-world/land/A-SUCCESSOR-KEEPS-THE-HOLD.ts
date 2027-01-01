// A-SUCCESSOR-KEEPS-THE-HOLD. S: DIRECTOR held #62531 until it was read. C (12-31): a fleet repair opened #65519 «Continues #62531», the first one was closed, and the second
// landed green and unread, because a hold on a closed number counted for nothing. Real git, the real merge door, the real land tick and the conductor's own node that keeps
// the books of its pull requests; only the checks, the receipts and the list on GitHub are made up.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fleetPrHeld, loadFleetConductorPolicy, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { nodePrBook } from '../../../kit/fleet-conductor/pr-book.js';
import { endedHoldsFile } from '../../../land-graph/carried-hold.js';
import { clearHold, readHolds, readLedger, setHold } from '../../../land-graph/land-graph.js';
import { LandWorld } from '../../land-graph-world.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { assert, fixture } from './BUNDLE-live-fixture.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'A-SUCCESSOR-KEEPS-THE-HOLD', title: 'What continues a held pull request does not land before the hold is lifted', async run(ctx) {
  try {
    // The merge door has only number and head of a car. The goal that made #5 for the held #900 is in the conductor's ledger; nothing in #5 itself says so.
    const f = fixture(join(ctx.universeRoot, `${ctx.engine}-successor`), 3), book = join(f.stateRoot, 'loop-agents', 'fleet-conductor');
    mkdirSync(book, { recursive: true }); mkdirSync(join(f.stateRoot, 'land-graph'), { recursive: true });
    writeFileSync(join(book, 'ledger.json'), JSON.stringify({ goals: { 'LAND-REPAIR-900': { id: 'LAND-REPAIR-900', status: 'done', attempts: 0, at: new Date().toISOString(), triedHosts: [], pr: 5 } }, batches: {} }));
    setHold(f.stateRoot, 900, 'a day of use at headquarters first', 'DIRECTOR', new Date());
    writeFileSync(endedHoldsFile(f.stateRoot), JSON.stringify({ 900: { state: 'CLOSED', until: Date.now() + 3_600_000 } }));
    f.git('update-ref', 'refs/pull/900/head', f.cars[8]!.head);   // its branch is still there, and #5 is new work on main: no commit of it comes along
    const ports = { hosts: () => [], proposalSnapshot: () => [], prView: () => null } as unknown as ConductorPorts;
    await nodePrBook({ dir: book, policy: loadFleetConductorPolicy(), runId: 'sim', now: new Date(), ports });
    const first = await f.run([f.cars[4]!, f.cars[5]!]);
    assert(f.merged().includes(6), `the one beside it lands: ${f.merged()} · ${JSON.stringify(first.sentBack)}`);
    assert(!f.merged().includes(5), 'the successor of a held one landed through the merge door');
    const back = first.sentBack.find(x => x.pr === 5)?.why ?? '';
    assert(back.includes('#900') && back.includes('DIRECTOR') && back.includes('a day of use'), `whose hold: ${back}`);
    clearHold(f.stateRoot, 900);
    const second = await f.run([f.cars[4]!]);
    assert(f.merged().includes(5), `lifted, it lands: ${JSON.stringify(second.sentBack)}`);

    // The land tick, which reads the text. 51 is held and closed; 52 and 53 say themselves what they continue, 54 stands two steps away, 55 only talks about it.
    const w = new LandWorld(ctx.seed);
    try {
      const why = (n: number) => readLedger(w.stateRoot).filter(r => r.pr === n && r.event === 'decision').at(-1)?.why ?? '';
      w.add({ number: 51, state: 'CLOSED' }); setHold(w.stateRoot, 51, 'read first', 'DIRECTOR', new Date(w.clock));
      w.add({ number: 52, headRef: 'fleet/proposal-51-0123456789ab', body: 'Continues #51.' }); w.add({ number: 53, body: 'Replaces #51 (closed).\nIt works again.' });
      w.add({ number: 54, body: 'Supersedes #53.' }); w.add({ number: 55, body: 'Found beside #51. It does not replace #51.\n> Continues #51.' });
      // 58 quotes the words; 59 said it itself, and its text was corrected before the hold was lifted.
      w.add({ number: 58, body: 'Another one said "Continues #51" and landed unread.\n"Continues #51"' }); w.add({ number: 59, body: 'Continues #51.' });
      assert(fleetPrHeld(w.stateRoot, 60, { title: 'a new draft', labels: [], body: 'Continues #51.', branch: 'fleet/new' })?.includes('#51') ?? false, 'a draft is made ready although its text names a held one');
      // A hold that ends by its own condition: 56 has another head than the one it was held at, and 57 continues it.
      w.add({ number: 56 }); setHold(w.stateRoot, 56, 'wrong text at this head', 'DIRECTOR', new Date(w.clock), [{ kind: 'new-head', head: 'abcdef0123456789abcdef0123456789abcdef01' }]);
      w.add({ number: 57, body: 'Continues #56.' });
      await w.tick(); await w.tick();
      const landed = () => [52, 53, 54, 55, 58, 59].filter(n => w.merges.get(n));
      assert(landed().join() === '55,58', `landed before the hold was lifted: ${landed()}`);
      assert(!readHolds(w.stateRoot)['56'] && !!w.merges.get(56) && !!w.merges.get(57), `the hold that ended by its condition: ${JSON.stringify(readHolds(w.stateRoot)['56'])} · ${why(56)} · ${why(57)}`);
      for (const n of [52, 53, 54]) assert(why(n).includes('#51') && why(n).includes('DIRECTOR'), `#${n} says whose hold it is: ${why(n)}`);
      Object.assign(w.prs.get(59)!, { body: 'Found beside #51.' });
      await w.tick(); await w.tick();
      assert(landed().join() === '55,58,59', `its text says it no more: ${landed()} · ${why(59)}`);
      const file = join(w.stateRoot, 'land-graph/holds.json'), kept = readFileSync(file, 'utf8');
      for (const p of [file, `${file}.last-good`]) writeFileSync(p, '{ broken');
      await w.tick(); assert(landed().join() === '55,58,59', `landed on holds that nobody can read: ${landed()}`);
      for (const p of [file, `${file}.last-good`]) writeFileSync(p, kept);
      clearHold(w.stateRoot, 51);
      for (let i = 0; i < 4; i++) await w.tick();
      assert(landed().join() === '52,53,54,55,58,59', `lifted, all land: ${landed()} · ${[52, 53, 54].map(why).join(' | ')}`);
    } finally { w.dispose(); }
    return { ok: true };
  } catch (e) { return simWorldFailure(String(e)); }
} }];
