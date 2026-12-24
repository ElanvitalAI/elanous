// Process lifecycle N/A: setsid, double-fork, sync-busy, reaper, Windows, inherited fd.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { reportTests } from '../../../land-graph/train/known-tests.js';
import { knownTestTick } from '../../../land-graph/train/known-test-repair.js';
import { repairCap, type Repair } from '../../../land-graph/train/repair-pr.js';
import { readLedger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { loadPipelineCheckPolicy } from '../../../kit/pipeline-check/index.js';
import { placeRepair } from './GOAL-MAIN-RED-AUTO-RECOVER-PROOF.js';
import type { SimWorldScenario } from '../types.js';

/** 12-22: 7 repair PRs were open and none ran, yet 164 main repairs waited «at the cap»: the first 13 goals of the queue held every free slot. */
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MAIN-REPAIR-SLOT-TO-STARTABLE',
  title: 'The last free main-repair slot goes to a goal that can start, and the hold says how the cap was counted',
  async run(ctx) {
    const root = ctx.universeRoot, now = new Date('2026-12-22T10:31:00Z');
    const dir = loadPipelineCheckPolicy().sources.paths.conductor_dir!.replace('{stateRoot}', root);
    reportTests(root, 'pregate', now, ['src/first.test.ts > first', 'src/second.test.ts > second', 'src/third.test.ts > third']);
    await knownTestTick(root, now);
    const file = join(dir, 'ledger.json'), ledger = JSON.parse(readFileSync(file, 'utf8')) as { goals: Record<string, { files?: string[]; at: string; status?: string; repairKey?: string; goal?: string }> };
    const [first, second, third] = Object.keys(ledger.goals);
    if (!first || !second || !third) return { ok: false, reason: 'expected three main-red goals', diff: JSON.stringify(Object.keys(ledger.goals)) };
    [first, second, third].forEach((id, i) => { ledger.goals[id]!.at = new Date(+now - (3 - i) * 60_000).toISOString(); });
    ledger.goals[first]!.files = ['src/held.ts'];
    // All slots but one are at work; more PRs are open than there are slots, and they take none.
    const cap = repairCap(root);
    for (let i = 0; i < cap - 1; i++) ledger.goals['SHIPPING-' + i] = { ...ledger.goals[first]!, id: 'SHIPPING-' + i, files: [], status: 'ship', repairKey: 'shipping-' + i, goal: `Task: Test identifier (data only) "src/ship${i}.test.ts > x"` } as never;
    writeFileSync(file, JSON.stringify(ledger));
    const open = Array.from({ length: cap + 5 }, (_, i): Repair => ({ number: 100 + i, branch: `fleet/main-red-${i}`, head: 'a'.repeat(40), draft: true, body: '' }));
    const { launches } = placeRepair(dir, 'fixture-' + ctx.seed, now, {
      openRepairs: () => open,
      openPrs: () => [{ number: 7, title: 'other work', state: 'OPEN', isDraft: false, files: [{ path: 'src/held.ts' }] }],
    });
    const status = Object.fromEntries([first, second, third].map(id => [id, readLedger({ dir }).goals[id]?.status]));
    const tick = readFileSync(join(dir, 'events.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l) as { kind: string; holds?: { code: string; why: string; goals: number }[] }).find(e => e.kind === 'place-tick');
    const hold = tick?.holds?.find(h => h.code === 'repair-cap');
    ctx.recorder.event('main-repair.slots', { launches: launches.length, status, hold });
    const said = `${cap - 1} main repairs at work of ${cap} · 1 goals ahead take the other slots · ${cap + 5} open PRs are the landing line's`;
    const ok = launches.length === 1 && status[first] === 'verified' && status[second] === 'placed' && status[third] === 'verified' && hold?.goals === 1 && hold.why === said;
    return ok ? { ok: true } : { ok: false, reason: 'the free slot did not go to the startable goal, or the hold does not say its count', diff: JSON.stringify({ launches: launches.length, status, hold, said }) };
  },
}];
