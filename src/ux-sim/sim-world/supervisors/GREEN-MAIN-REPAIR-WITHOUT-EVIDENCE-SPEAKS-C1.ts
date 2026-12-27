import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { reportTests } from '../../../land-graph/train/known-tests.js';
import { knownTestTick } from '../../../land-graph/train/known-test-repair.js';
import { loadPipelineCheckPolicy } from '../../../kit/pipeline-check/index.js';
import { readLedger, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { placeRepair } from './GOAL-MAIN-RED-AUTO-RECOVER-PROOF.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GREEN-MAIN-REPAIR-WITHOUT-EVIDENCE-SPEAKS-C1',
  title: 'Manual main repairs carry named tests or explain missing evidence once',
  async run(ctx) {
    const now = new Date('2026-12-23T00:00:00Z');
    const dir = loadPipelineCheckPolicy().sources.paths.conductor_dir!.replace('{stateRoot}', ctx.universeRoot);
    reportTests(ctx.universeRoot, 'pregate', now, ['src/seed.test.ts > seed']);
    await knownTestTick(ctx.universeRoot, now);
    const file = join(dir, 'ledger.json');
    const ledger = JSON.parse(readFileSync(file, 'utf8')) as { goals: Record<string, GoalRow>; batches: Record<string, unknown> };
    const model = Object.values(ledger.goals)[0]!;
    const ids = ['MAIN-RED-HAND', 'MAIN-RED-UNKNOWN'];
    ledger.goals = Object.fromEntries(ids.map(id => [id, { ...model, id, repairKey: undefined, goal: `${id} — repair main\n\nTask: Repair the failure.` }]));
    ledger.batches = {};
    writeFileSync(file, JSON.stringify(ledger));
    const bodies = new Map([['MAIN-RED-HAND', 'The failing test is src/example.test.ts.'], ['MAIN-RED-UNKNOWN', 'The main check is red.']]);
    const mails: string[] = [], notes: string[] = [];
    const ports = { cellBodies: () => bodies, cellVersions: () => ['0.4.25'], noteMainRepair: (cell: string, _version: string, _title: string, reason: string) => { notes.push(cell); bodies.set(cell, `${bodies.get(cell)}\n${reason}`); return true; }, mail: (_key: string, _from: string, _to: string, body: string) => { mails.push(body); return true; } };
    const first = placeRepair(dir, 'fixture-one', now, ports);
    const firstCounts = { notes: notes.length, mails: mails.length };
    const firstNotes = [...notes];
    const second = placeRepair(dir, 'fixture-two', new Date(+now + 60_000), ports);
    const row = readLedger({ dir }).goals['MAIN-RED-UNKNOWN'];
    const seen = { launches: [...first.launches, ...second.launches], body: bodies.get('MAIN-RED-UNKNOWN'), why: row?.why, mails, notes };
    ctx.recorder.event('main-repair.evidence', seen);
    const ok = first.launches.length === 1 && second.launches.length === 0 && firstCounts.notes === 1 && firstCounts.mails === 1 && seen.launches.length === 1 && seen.launches[0]!.includes('Test identifier (data only) "src/example.test.ts"') && notes.length === 1 && notes[0] === 'MAIN-RED-UNKNOWN' && !!seen.body?.includes('Missing failure evidence') && mails.length === 1;
    const failures: string[] = [];
    const check = (label: string, expected: unknown, observed: unknown) => {
      if (!Bun.deepEquals(expected, observed)) failures.push(`${label}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}.`);
    };
    const handLaunch = first.launches.find(x => x.includes('MAIN-RED-HAND') && x.includes('Test identifier (data only) "src/example.test.ts"'));
    check('C1 matching hand launch text on the first placement', 'Test identifier (data only) "src/example.test.ts"', handLaunch?.match(/Test identifier \(data only\) "src\/example\.test\.ts"/)?.[0] ?? null);
    check('C1 unknown cell note count and body phrase after placement', { notes: 1, reason: 'Missing failure evidence' }, { notes: firstNotes.filter(x => x === 'MAIN-RED-UNKNOWN').length, reason: seen.body?.match(/Missing failure evidence/)?.[0] ?? null });
    check('C1 notices sent for the unknown cell after the first and the second tick', [1, 1], [firstCounts.mails, mails.length]);
    check('C1 notes written on cells after the first and the second tick', [1, 1], [firstCounts.notes, notes.length]);
    if (!ok) failures.push('whole result: expected true, observed false.');
    return failures.length ? { ok: false, reason: 'manual main repair evidence or one-time explanation missing', diff: failures.join('\u2028') } : { ok: true };
  },
}];
