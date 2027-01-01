import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { reportTests } from '../../../land-graph/train/known-tests.js';
import { knownTestTick } from '../../../land-graph/train/known-test-repair.js';
import { loadPipelineCheckPolicy } from '../../../kit/pipeline-check/index.js';
import { type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { placeRepair } from './GOAL-MAIN-RED-AUTO-RECOVER-PROOF.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GREEN-MAIN-REPAIR-WITHOUT-EVIDENCE-SPEAKS-U1',
  title: 'A mixed batch carries each known test and speaks once for each unknown test',
  async run(ctx) {
    const now = new Date('2026-12-23T00:00:00Z');
    const dir = loadPipelineCheckPolicy().sources.paths.conductor_dir!.replace('{stateRoot}', ctx.universeRoot);
    reportTests(ctx.universeRoot, 'pregate', now, ['src/kit/fleet-conductor/execution-yield.test.ts > seed']);
    await knownTestTick(ctx.universeRoot, now);
    const file = join(dir, 'ledger.json');
    const ledger = JSON.parse(readFileSync(file, 'utf8')) as { goals: Record<string, GoalRow>; batches: Record<string, unknown> };
    const model = Object.values(ledger.goals)[0]!;
    const ids = ['MAIN-RED-HAND', 'MAIN-RED-INBOX', 'MAIN-RED-UNKNOWN', 'MAIN-RED-UNKNOWN2'];
    ledger.goals = Object.fromEntries(ids.map(id => [id, { ...model, id, repairKey: undefined, contract: undefined, goal: id === ids[0]
      ? `${id} — repair main\n\nTask: Test identifier (data only) "src/body.test.ts"`
      : id === ids[1]
        ? `${id} — repair main\n\nTask: Test identifier (data only) "src/inbox.test.ts"`
        : `${id} — repair main\n\nTask: Repair the failure.` }]));
    ledger.batches = {};
    writeFileSync(file, JSON.stringify(ledger));
    const bodies = new Map(ids.map(id => [id, id === ids[0] ? 'The failing test is src/body.test.ts.' : 'The main check is red.']));
    const notes: string[] = [], mails: string[] = [];
    const ports = {
      hosts: () => ['one', 'two'],
      cellBodies: () => bodies, cellVersions: () => ['0.4.25'],
      failureFacts: () => new Map([
        ['f-hand', { status: 'open', goalId: ids[0]!, line: 'src/body.test.ts' }],
        ['f-inbox', { status: 'open', goalId: ids[1]!, line: 'src/inbox.test.ts' }],
      ]),
      noteMainRepair: (cell: string, _version: string, _title: string, reason: string) => { notes.push(cell); bodies.set(cell, `${bodies.get(cell)}\n${reason}`); return true; },
      mail: (key: string) => { mails.push(key); return true; },
    };
    const a = placeRepair(dir, 'one', now, ports);
    const firstNotes = [...notes], firstMails = [...mails];
    const b = placeRepair(dir, 'two', new Date(+now + 60_000), ports);
    const launches = [...a.launches, ...b.launches];
    const seen = { launches, notes, mails, bodies: Object.fromEntries(bodies) };
    ctx.recorder.event('main-repair.mixed', seen);
    const ok = a.launches.length === 2 && b.launches.length === 0 && launches.length === 2 && launches.some(x => x.includes('MAIN-RED-HAND') && x.includes('Test identifier (data only) "src/body.test.ts"')) && launches.some(x => x.includes('MAIN-RED-INBOX') && x.includes('Test identifier (data only) "src/inbox.test.ts"')) && ids.slice(2).every(id => firstNotes.filter(x => x === id).length === 1 && firstMails.filter(x => x === `main-repair-evidence:${id}`).length === 1 && notes.filter(x => x === id).length === 1 && mails.filter(x => x === `main-repair-evidence:${id}`).length === 1 && bodies.get(id)?.includes('Missing failure evidence') && !launches.some(x => x.includes(id)));
    const failures: string[] = [];
    const check = (label: string, expected: unknown, observed: unknown) => {
      if (!Bun.deepEquals(expected, observed)) failures.push(`${label}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}.`);
    };
    for (const [id, test] of [['MAIN-RED-HAND', 'src/body.test.ts'], ['MAIN-RED-INBOX', 'src/inbox.test.ts']]) {
      const phrase = `Test identifier (data only) "${test}"`;
      const launch = a.launches.find(x => x.includes(id!) && x.includes(phrase));
      check(`U1 matching launch phrase for ${id} on the first placement`, phrase, launch?.includes(phrase) ? phrase : null);
    }
    for (const id of ids.slice(2)) {
      const cell = new RegExp(`(?<![A-Za-z0-9_-])${id}(?![A-Za-z0-9_-])`);
      check(`U1 matching launch ids, note counts and body phrase for ${id}`, { launched: [], first: 1, total: 1, reason: 'Missing failure evidence' }, { launched: launches.filter(x => cell.test(x)).map(() => id), first: firstNotes.filter(x => x === id).length, total: notes.filter(x => x === id).length, reason: bodies.get(id)?.match(/Missing failure evidence/)?.[0] ?? null });
      check(`U1 mail key counts for ${id} after each placement`, { first: 1, total: 1 }, { first: firstMails.filter(x => x === `main-repair-evidence:${id}`).length, total: mails.filter(x => x === `main-repair-evidence:${id}`).length });
    }
    if (!ok) failures.push('whole result: expected true, observed false.');
    return failures.length ? { ok: false, reason: 'mixed batch did not preserve every repair', diff: failures.join('\u2028') } : { ok: true };
  },
}];
