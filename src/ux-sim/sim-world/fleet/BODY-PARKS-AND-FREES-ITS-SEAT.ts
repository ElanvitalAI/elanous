// Done-when: One command stops the bodies of a fixed server, each says in its last copy that it stopped, and its goal goes on once on another server from there; no attempt is counted.
// Done-when: A file copy from HQ at the same moment does not keep a stopped body there.
// Done-when: A tool of a body that still works: the goal stays where it is, and no second body starts · no free server: the goal waits first in line with its copy.
// Done-when: A server that does not take the word: nothing is stopped · a second command at the same moment is refused · the server gets no new work after it, and the word does not stay on it.
// Done-when: The cloud's own word replaces HQ's and is never taken back by it · an order whose HQ died ends by itself.
//
// The world is the one of SPOT-RECLAIM-SIGNAL-MOVES-WORK-NOW: the ledger, the placement, the copy scripts, the notice file, git and the capsule are real.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { acceptSpotSignal, endPark, parkedServer, parkServerFrom, spotDrain } from '../../../worker/spot-park.js';
import type { SimWorldScenario } from '../types.js';
import { run, type Case } from './SPOT-RECLAIM-SIGNAL-MOVES-WORK-NOW.js';

const CELL = 'WORK-CELL', files = ['minute-1', 'minute-2'];
const MOVED = { to: ['spot-two'], files, doubles: 0, stopped: 1, parked: { outcome: 'parked', placed: [CELL], waiting: [], stay: [] } };
const CASES: Record<string, readonly [Case, object]> = {
  'a mission': [{ parks: 'now' }, MOVED],
  'a capsule batch': [{ parks: 'now', capsule: true }, MOVED],
  'the command a second time': [{ parks: 'again' }, MOVED],
  'a round has the ledger all the time': [{ parks: 'now', round: true, capsule: true }, MOVED],
  'a tool of the body still works': [{ parks: 'now', tool: true }, { to: [], files: [], doubles: 0, stopped: 1, parked: { outcome: 'some-stay', why: 'Work has not been saved on HQ for every body', placed: [], waiting: [], stay: [CELL] } }],
  'no free server': [{ parks: 'now', full: true }, { ...MOVED, to: ['hand-three'], parked: { ...MOVED.parked, placed: [], waiting: [CELL] } }],
  'the server does not take the word': [{ parks: 'silent' }, { to: [], files: [], doubles: 0, stopped: 0, parked: { outcome: 'unreachable', why: 'the server did not take the word: nothing was stopped, and it gets no new work', placed: [], waiting: [], stay: [] } }],
};

/** Whose word closes the server. */
function words(root: string): string[] {
  mkdirSync(root, { recursive: true });
  const at = Date.now(), gone = new Date(at + 60_000).toISOString(), said = () => spotDrain(root, 'one', at)?.signal ?? 'open', out: string[] = [];
  parkServerFrom(root, 'one', gone, at, at + 1000); out.push(said(), spotDrain(root, 'one', at + 2000)?.signal ?? 'open');
  parkedServer(root, 'one', at); out.push(said()); endPark(root, 'one'); out.push(said());
  parkServerFrom(root, 'one', gone, at, at + 1000); acceptSpotSignal(root, 'one', 'interrupt', gone, at, () => {}, () => {});
  parkedServer(root, 'one', at); endPark(root, 'one'); out.push(said(), String(parkServerFrom(root, 'one', gone, at, at + 1000)));
  return out;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BODY-PARKS-AND-FREES-ITS-SEAT', title: 'One command empties a server, and each goal goes on once elsewhere from where it stopped',
  async run(ctx) {
    const wrong: unknown[] = [];
    for (const [i, [name, [c, want]]] of Object.entries(CASES).entries()) {
      const got = await run(join(ctx.universeRoot, `park-${i}`), c).then(({ to, files: f, doubles, stopped, parked, attempts }) => ({ seen: { to, files: f, doubles, stopped, parked }, attempts }), e => ({ seen: { error: String(e) }, attempts: 0 }));
      if (JSON.stringify(got.seen) !== JSON.stringify(want) || got.attempts !== 0) wrong.push({ name, got, want });
    }
    const said = words(join(ctx.universeRoot, 'words')).join();
    if (said !== 'interrupt,open,park,open,interrupt,false') wrong.push({ name: 'whose word closes the server', said });
    return wrong.length ? { ok: false as const, reason: 'the bodies of a parked server', diff: JSON.stringify(wrong) } : { ok: true as const };
  },
}];
