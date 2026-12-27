// WALK-REPAIR-STANDS-FIRST — 12-25: the walk of #57040 (run c92ba30c) asked for its repair at 12:54Z. The fleet takes the newest red first, about
// 400 repairs waited, and at least 90 that were asked later got a body before this one was tried at 16:27Z. The walk waits 90 minutes for a new
// head: it wrote down two repairs that no body had begun, and the third one sends it to a person.
// Real: the round from the line to the launch, the claims of the walks on disk, the reading of the pull request, git. Synthetic: the pull
// requests, the clock, and which process lives.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runConductorNode, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { lightFirst, repairLine } from '../../../kit/fleet-conductor/light-repair.js';
import { takeRun, walkedPrs } from '../../../land-graph/goal-flow/starter.js';
import { world } from './repair-goals-go-to-subagents.js';
import type { SimWorldScenario } from '../types.js';

type Goals = Record<string, Record<string, unknown>>;
const WALK = 4242, DEAD = 4343, BORN = 'Fri Dec 25 12:40:00 2026';
/** Process 4242 lives and is the one that took its claim; 4343 took one and is gone. */
const born = (pid: number): string | null => (pid === WALK ? BORN : null);

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WALK-REPAIR-STANDS-FIRST',
  title: 'The repair that a living goal walk waits for is read and started before newer reds; a walk that ended gives its repair no place',
  async run({ universeRoot }) {
    const prs = Object.fromEntries([1, 2, 3, 4].map(n => [n, { branch: `fleet/p${n}` }]));
    /** One round with one server, so two pull requests are read and one repair starts. 1 is the oldest red, 4 the newest. */
    const round = async (name: string, walks: (state: string, tip: (branch: string) => string) => void, change?: (g: Goals) => void) => {
      const w = await world(join(universeRoot, name), prs, undefined, 0), read: number[] = [], path = join(w.d().dir, 'ledger.json'), now = new Date(Date.now() + 7 * 3_600_000);
      const l = JSON.parse(readFileSync(path, 'utf8')) as { goals: Goals };
      for (const n of [1, 2, 3, 4]) l.goals[`LAND-REPAIR-${n}`]!.at = `2026-12-25T12:5${n}:00.000Z`;
      change?.(l.goals); writeFileSync(path, JSON.stringify(l));
      mkdirSync(join(w.state, 'land-graph'), { recursive: true }); walks(w.state, w.tip);
      const d = () => { const x = w.d(), facts = x.ports.repairFacts!; return { ...x, now, deferLaunch: false, ports: { ...x.ports,
        hosts: () => ['worker-1'], githubLogin: () => false, repairFacts: t => { read.push(t.pr); return facts(t); },
        // The shipped reader of the walks' claims, with the sim's word on which process lives.
        walkedPrs: () => walkedPrs(w.state, born, pid => pid === WALK),
        openPrs: () => Object.keys(prs).map(Number).map(n => { const v = x.ports.prView(n)!; return { number: n, state: v.state, isDraft: true, headRefOid: v.head, headRefName: v.branch, baseRefName: v.base, title: v.title, body: '',
          labels: [], isCrossRepository: false, files: [] }; }) as never } satisfies ConductorPorts }; };
      await runConductorNode('place', d());
      return { w, d, read, sent: w.launches.map(x => x.goals[0]!.id), log: () => readFileSync(join(d().dir, 'events.jsonl'), 'utf8').slice(-1500) };
    };
    // Nobody walks: the newest red is read and started first, as before.
    const none = await round('none', () => {});
    assert.deepEqual([none.read.slice(0, 2), none.sent[0]], [[4, 3], 'LAND-REPAIR-4'], none.log());
    // A living walk takes #1 to main and waits for its repair: the oldest red is read first and gets the one body of this round.
    const walk = await round('walk', (state, tip) => { assert.equal(takeRun(state, 1, tip('fleet/p1'), born, WALK), null); });
    assert.deepEqual([[...walkedPrs(walk.w.state, born, pid => pid === WALK)], walk.read.slice(0, 2), walk.sent[0]], [[1], [1, 4], 'LAND-REPAIR-1'], walk.log());
    // The walk of #1 ended: its claim is still on disk, its process is not. Its repair waits like every other.
    const ended = await round('ended', (state, tip) => { takeRun(state, 1, tip('fleet/p1'), born, DEAD); });
    assert.deepEqual([[...walkedPrs(ended.w.state, born, pid => pid === WALK)], ended.read.slice(0, 2), ended.sent[0]], [[], [4, 3], 'LAND-REPAIR-4'], ended.log());
    // A repair that lost twice stays behind all others, also when a walk waits for it; and a light one of the others goes before it.
    const lost = await round('lost', (state, tip) => { takeRun(state, 1, tip('fleet/p1'), born, WALK); }, g => { g['LAND-REPAIR-1']!.previousRepairs = [{ status: 'failed' }, { status: 'carded' }]; });
    const rows = [1, 2, 3, 4].map(n => lost.w.row(`LAND-REPAIR-${n}`));
    assert.deepEqual([repairLine(lost.d(), rows).map(g => g.id.at(-1)).join(''), lightFirst(repairLine(lost.d(), rows), id => id.endsWith('-2')).map(g => g.id.at(-1)).join('')], ['4321', '2431'], lost.log());
    // The claims cannot be read: nobody stands first, and the round goes on.
    const unread = repairLine({ ...none.d(), ports: { ...none.d().ports, walkedPrs: () => { throw new Error('no folder'); } } }, [1, 2, 3, 4].map(n => none.w.row(`LAND-REPAIR-${n}`)));
    assert.equal(unread.map(g => g.id.at(-1)).join(''), '4321');
    return { ok: true };
  },
}];
