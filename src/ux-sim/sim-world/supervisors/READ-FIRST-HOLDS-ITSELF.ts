// READ-FIRST-HOLDS-ITSELF: the real ledger save and the real landing holds. Only the goal rows and the clock are made up.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { saveLedger, type ConductorDeps, type ConductorPorts, type GoalRow, type Ledger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { holdForReading } from '../../../kit/fleet-conductor/light-repair.js';
import { clearHold, holdsLastGoodPath, holdsPath, readHolds, setHold } from '../../../land-graph/land-graph.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const now = new Date('2026-12-25T06:00:00Z');

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'READ-FIRST-HOLDS-ITSELF', title: 'a goal that names its first reader gets its pull request held when it opens',
  async run(ctx) {
    const root = ctx.universeRoot, dir = join(root, 'loop-agents/fleet-conductor');
    mkdirSync(dir, { recursive: true });
    const d = { dir, now, runId: 'read-first', ports: { holdPr: (pr: number, why: string) => holdForReading(root, pr, why) } as unknown as ConductorPorts } as unknown as ConductorDeps;
    const goal = (id: string, pr: number | null, text: string, at = now): GoalRow => ({ id, version: '0.4.28', kind: 'implement', world: 'supervisors', priority: 'P0', title: id, done: 'It works.', goal: text,
      route: 'goal', why: '', status: 'done', attempts: 0, at: at.toISOString(), progressAt: at.toISOString(), triedHosts: [], pr } as unknown as GoalRow);
    const l = { goals: {
      A: goal('A', 901, 'Repair the payment check.\n\nRead first: DIRECTOR\n'),
      B: goal('B', 902, 'An ordinary repair. Somebody could read first the notes.'),
      C: goal('C', null, 'Not shipped yet.\nRead first: DIRECTOR'),
      D: goal('D', 904, 'Read first: DIRECTOR', new Date(+now - 86_400_000)),
      E: goal('E', 905, 'Read first: DIRECTOR'),
      F: goal('F', 906, 'Read first: DIRECTOR'),
    }, batches: {}, pregates: {} } as unknown as Ledger;
    setHold(root, 905, 'two scenes are missing', 'HAND-1', now);
    setHold(root, 906, 'money path', 'DIRECTOR', now);
    saveLedger(d, l);
    const seen = () => { const h = readHolds(root); return [901, 902, 904, 905, 906].map(pr => h[String(pr)]?.reason ?? '-'); };
    const first = seen();
    if (!first[0]!.startsWith('DIRECTOR reads first') || first[1] !== '-' || first[2] !== '-') return simWorldFailure(`only the marked, newly opened pull request is held: ${first}`);
    if (!first[3]!.includes('DIRECTOR reads first') || !first[3]!.includes('two scenes are missing')) return simWorldFailure(`somebody else's hold keeps its reason: ${first[3]}`);
    if (first[4] !== 'money path') return simWorldFailure(`DIRECTOR's own hold stays as it is: ${first[4]}`);
    // read and let go: it stays let go · the one that had no pull request is held when it opens
    clearHold(root, 901); l.goals.C!.pr = 903; saveLedger(d, l);
    const then = readHolds(root);
    if (then['901'] || !then['903']) return simWorldFailure(`held once, and at the opening: ${Object.keys(then)}`);
    // holds that cannot be read: the save goes on, nothing is marked as held, and the next save holds it
    const text = JSON.stringify(then);
    writeFileSync(holdsPath(root), '{broken'); writeFileSync(holdsLastGoodPath(root), '{broken');
    l.goals.G = goal('G', 907, 'Read first: DIRECTOR'); saveLedger(d, l);
    if (l.goals.G!.heldForReader) return simWorldFailure('an unreadable hold file was taken as held');
    writeFileSync(holdsPath(root), text); saveLedger(d, l);
    return readHolds(root)['907'] ? { ok: true } : simWorldFailure('the next save did not hold it');
  },
}];
