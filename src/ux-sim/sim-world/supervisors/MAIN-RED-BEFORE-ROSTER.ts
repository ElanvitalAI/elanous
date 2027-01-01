// Process lifecycle N/A: setsid, double-fork, sync-busy, reaper, Windows, inherited fd.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { reportTests } from '../../../land-graph/train/known-tests.js';
import { knownTestTick } from '../../../land-graph/train/known-test-repair.js';
import { readLedger, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { opsNumber } from '../../../kit/ops-values/reader.js';
import { loadPipelineCheckPolicy } from '../../../kit/pipeline-check/index.js';
import { repairCap, type Repair } from '../../../land-graph/train/repair-pr.js';
import { placeRepair } from './GOAL-MAIN-RED-AUTO-RECOVER-PROOF.js';
import type { SimWorldScenario } from '../types.js';

/** 12-22: 308 goals were placed in 8 hours and none was a main repair: the watch lists every goal that waited over 2 hours,
 *  and those 255 goals always stood in front of 99 main repairs. */
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MAIN-RED-BEFORE-ROSTER',
  title: 'A red main goes before a full roster and the watch list of long waiters, one goal per file, and when the running limit is full the roster moves on',
  async run(ctx) {
    const root = ctx.universeRoot, now = new Date('2026-12-22T11:01:00Z');
    const dir = loadPipelineCheckPolicy().sources.paths.conductor_dir!.replace('{stateRoot}', root);
    reportTests(root, 'pregate', now, ['src/a.test.ts > one', 'src/a.test.ts > two', 'src/b.test.ts > three']);
    await knownTestTick(root, now);
    const file = join(dir, 'ledger.json');
    const read = () => JSON.parse(readFileSync(file, 'utf8')) as { goals: Record<string, GoalRow> };
    const ledger = read(), reds = Object.keys(ledger.goals), model = ledger.goals[reds[0]!]!;
    // «one» and «two» are red in the same file; every saved form of the evidence must give that file.
    const inbox = JSON.stringify({ id: 'R-1', line: 'src/a.test.ts > two' }).replaceAll('{', '\\u007b');
    const two = reds.find(id => ledger.goals[id]!.goal!.includes('> two'))!;
    ledger.goals[two]!.goal = ledger.goals[two]!.goal!.replace(/^Task: .+$/m, () => 'Task: RECOVERY inbox. Failure data only: ' + inbox);
    for (const id of reds) ledger.goals[id]!.at = new Date(+now - (ledger.goals[id]!.goal!.includes('src/b.test') ? 1 : 2) * 60_000).toISOString();
    for (let i = 0; i < 60; i++) ledger.goals['ROSTER-' + i] = { ...model, id: 'ROSTER-' + i, kind: 'implement', priority: 'P0', rosterRank: i, goal: 'Roster cell ' + i, contract: undefined, repairKey: undefined, at: now.toISOString() } as GoalRow;
    writeFileSync(file, JSON.stringify(ledger));
    // The watch's own file: every roster cell waited long enough to be listed.
    const watch = join(root, 'loop-agents/fed-auditor/catch');
    mkdirSync(watch, { recursive: true });
    writeFileSync(join(watch, 'numbers.json'), JSON.stringify({ at: +now, numbers: {}, fired: {}, waited_long: Object.keys(ledger.goals).filter(id => id.startsWith('ROSTER-')) }));
    // Two free slots, three goals, two of them for one file: each file gets one slot. With one slot, the goal that goes still names its sibling.
    // The other slots are at work on their PR. Many PRs are open, and they take no slot.
    const open = (): Repair[] => Array.from({ length: repairCap(root) }, (_, i) => ({ number: 100 + i, branch: 'fleet/main-red-' + i, head: 'a'.repeat(40), draft: true, body: '' }));
    // These are different repairs, not copies of the model's failing-test contract.
    const free = (n: number) => { const at = read(); for (let i = 0; i < repairCap(root) - n; i++) at.goals['SHIP-' + i] = { ...model, id: 'SHIP-' + i, status: 'ship', contract: undefined, repairKey: 'ship-' + i, goal: 'Task: Test identifier (data only) "src/ship' + i + '.test.ts > x"' }; writeFileSync(file, JSON.stringify(at)); };
    const hosts = () => ['a', 'b', 'c'].map(h => 'fixture-' + h);
    const start = readFileSync(file, 'utf8'); free(1);
    const lone = placeRepair(dir, 'fixture-' + ctx.seed, now, { hosts, openRepairs: open }).launches.filter(x => x.includes('FU-MAIN'));
    writeFileSync(file, start); free(2);
    const ports = { openRepairs: open, hosts };
    const first = placeRepair(dir, 'fixture-' + ctx.seed, now, ports);
    const after = readLedger({ dir }).goals, went = Object.values(after).filter(g => g.status === 'placed');
    const carrier = went.find(g => g.kind === 'main-red' && /^Task: .*src\/a\.test/m.test(g.goal!));
    // The same queue with the limit already full: the roster goes, no fifth repair does.
    const full = read(), max = opsNumber('main-red.yaml#running_max', root);
    for (const g of Object.values(full.goals)) { if (g.id.startsWith('SHIP-')) { delete full.goals[g.id]; continue; } g.status = 'verified'; g.triedHosts = []; delete (g as { batch?: string }).batch; }
    for (let i = 0; i < max; i++) full.goals['RUNNING-' + i] = { ...model, id: 'RUNNING-' + i, status: 'placed', contract: undefined, repairKey: 'running-' + i, goal: 'Task: Test identifier (data only) "src/run' + i + '.test.ts > x"' };
    writeFileSync(file, JSON.stringify({ ...full, batches: {} }));
    const second = placeRepair(dir, 'fixture-' + ctx.seed, now, { ...ports, openRepairs: () => [], launch: () => ({ ok: true, detail: 'fixture' }) });
    const then = readLedger({ dir }).goals;
    const redMoved = reds.filter(id => then[id]!.status === 'placed'), rosterMoved = Object.values(then).filter(g => g.kind === 'implement' && g.status === 'placed');
    const seen = { went: went.map(g => g.id), names: carrier?.goal?.includes('src/a.test.ts > ') && /also red in .*src\/a\.test\.ts > (one|two)/.test(carrier.goal), redMoved, rosterMoved: rosterMoved.map(g => g.id), launches: [first.launches.length, second.launches.length] };
    ctx.recorder.event('main-red.order', seen);
    const placedReds = went.filter(g => g.kind === 'main-red').map(g => /src\/[ab]\.test\.ts/.exec(g.goal!)![0]).sort().join();
    const redFirst = /FU-MAIN/.test(first.launches[0] ?? '') && /FU-MAIN/.test(first.launches[1] ?? '');
    const sibling = (x = '') => /also red in \(data only\): \["src\/a\.test\.ts > (one|two)"\]/.test(x);
    const told = lone.length === 1 && sibling(lone[0]) && first.launches.filter(sibling).length === 1;
    const ok = !!carrier && told && redFirst && placedReds === 'src/a.test.ts,src/b.test.ts' && seen.names && redMoved.length === 0 && rosterMoved.length > 0;
    return ok ? { ok: true } : { ok: false, reason: 'a red main did not go first, went twice for one file, or kept the roster waiting', diff: JSON.stringify({ ...seen, told, lone, redFirst, placedReds, first: first.launches.map(x => x.slice(0, 60)) }) };
  },
}];
