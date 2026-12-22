// Process lifecycle N/A: setsid, double-fork, sync-busy, reaper, Windows, inherited fd.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { reportTests } from '../../../land-graph/train/known-tests.js';
import { knownTestTick } from '../../../land-graph/train/known-test-repair.js';
import { repairCap, type Repair } from '../../../land-graph/train/repair-pr.js';
import { readLedger, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { opsNumber } from '../../../kit/ops-values/reader.js';
import { loadPipelineCheckPolicy } from '../../../kit/pipeline-check/index.js';
import { placeRepair } from './GOAL-MAIN-RED-AUTO-RECOVER-PROOF.js';
import type { SimWorldScenario } from '../types.js';

/** 12-22: 84 red tests waited as ordinary cells, and 8 of about 50 ticks dropped every main repair because GitHub was not read. */
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MAIN-REPAIR-KIND-AND-UNREAD',
  title: 'A red test read back as ordinary work is a main repair again, and an unread GitHub uses the last list of repair PRs',
  async run(ctx) {
    const root = ctx.universeRoot, now = new Date('2026-12-22T11:01:00Z');
    const dir = loadPipelineCheckPolicy().sources.paths.conductor_dir!.replace('{stateRoot}', root);
    reportTests(root, 'pregate', now, ['src/a.test.ts > one', 'src/b.test.ts > two']);
    await knownTestTick(root, now);
    const file = join(dir, 'ledger.json');
    const read = () => JSON.parse(readFileSync(file, 'utf8')) as { goals: Record<string, GoalRow> };
    const seeded = read(), [a, b] = Object.keys(seeded.goals), model = seeded.goals[a!]!;
    const cell = 'FU-MAIN-0123456789ABCDEF0123';
    // As the board read it back: ordinary work, no key, and the test named only by the failure record.
    seeded.goals[cell] = { ...model, id: cell, kind: 'implement', repairKey: undefined, goal: `${cell} — implement board cell ${cell}\n\nTask: The RECOVERY test failure must be reproduced.` } as GoalRow;
    const save = (goals: Record<string, GoalRow>) => writeFileSync(file, JSON.stringify({ ...seeded, goals, batches: {} }));
    save(seeded.goals);
    const full = Array.from({ length: repairCap(root) }, (_, i): Repair => ({ number: 100 + i, branch: `fleet/main-red-${i}`, head: 'a'.repeat(40), draft: true, body: '' }));
    const failureFacts = () => new Map([[cell.slice('FU-MAIN-'.length), { status: 'new', line: 'src/c.test.ts > three', evidence: 'Expected 1, received 2' }]]);
    const hosts = () => ['x', 'y', 'z', 'w'].map(h => 'fixture-' + h);
    const tick = (at: Date, openRepairs: (() => Repair[]) | undefined, change: (goals: Record<string, GoalRow>) => void = () => {}, from = seeded.goals) => {
      const goals = structuredClone(from); change(goals); save(goals);
      const { launches } = placeRepair(dir, 'fixture-' + ctx.seed, at, { openRepairs, failureFacts, hosts, mail: () => true });
      const holds = readFileSync(join(dir, 'events.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l) as { kind: string; holds?: { code: string; goals: number }[] }).filter(e => e.kind === 'place-tick').at(-1)?.holds ?? [];
      return { launches: launches.length, holds: Object.fromEntries(holds.map(h => [h.code, h.goals])) };
    };
    const unread = (): never => { throw Error('gh: API rate limit exceeded'); };
    const minutes = (n: number) => new Date(+now + n * 60_000);
    const never = tick(now, unread);                       // no list was ever read
    const portless = tick(now, undefined);                 // no reader is not an empty list
    const free = tick(minutes(1), () => []);
    const row = readLedger({ dir }).goals[cell]!;
    const kept = tick(minutes(11), unread);                // the list of 10 minutes ago: all slots free
    tick(minutes(12), () => full);
    const capped = tick(minutes(22), unread);              // unread is not «none open»
    // One slot is left on the list; a repair opened its PR after the list was read, so the slot is gone.
    tick(minutes(23), () => full.slice(1));
    const opened = tick(minutes(24), unread, goals => Object.assign(goals[a!]!, { status: 'done', pr: 900, progressAt: minutes(23.5).toISOString() }));
    // Two slots, two repairs start on the kept list and open their PRs: the next unread ticks start nothing, from the ledger as it stands.
    tick(minutes(24.2), () => full.slice(2));
    const chain = [tick(minutes(24.4), unread)];
    const publish = (goals: Record<string, GoalRow>) => Object.values(goals).filter(g => g.status === 'placed')
      .forEach((g, i) => Object.assign(g, { status: 'done', pr: 910 + i, progressAt: minutes(24.5).toISOString() }));
    chain.push(tick(minutes(24.6), unread, publish, read().goals));
    chain.push(tick(minutes(24.8), unread, undefined, read().goals));
    // The first repair of a file is being published: the file's second red test waits.
    const shipping = tick(minutes(25), () => [], goals => {
      Object.assign(goals[b!]!, { status: 'ship' });
      Object.assign(goals[a!]!, { goal: goals[a!]!.goal!.replaceAll('src/a.test.ts', 'src/b.test.ts') });
    });
    tick(minutes(12), () => full);
    const old = tick(minutes(13 + opsNumber('main-red.yaml#open_repairs_keep_min', root)), unread);
    const seen = { never, portless, opened, chain, shipping, free, kind: row.kind, key: !!row.repairKey, names: row.goal?.includes('src/c.test.ts > three') && row.goal.startsWith(`${cell} — a test fails on main itself`), kept, capped, old, reds: [a, b] };
    ctx.recorder.event('main-repair.kind-unread', seen);
    const ok = free.launches === 3 && seen.kind === 'main-red' && seen.key && seen.names && kept.launches === 3
      && capped.launches === 0 && capped.holds['repair-cap'] === 3
      && chain.map(t => t.launches).join() === '2,0,0' && chain.every(t => t.holds['repair-cap'] === 1)
      && opened.launches === 0 && opened.holds['repair-cap'] === 2 && shipping.launches === 1 && shipping.holds['same-failure'] === 1
      && [never, portless, old].every(t => t.launches === 0 && t.holds['repairs-unread'] === 3);
    return ok ? { ok: true } : { ok: false, reason: 'a red test stayed ordinary work, or an unread GitHub dropped the repairs or ignored the cap', diff: JSON.stringify(seen) };
  },
}];
