// FLEET-PR-REGISTERS-ITSELF — a pull request of a fleet body that no conductor goal made was a draft nobody checked, reviewed or readied: on 12-23
// sixteen of them were open and none had landed. The scene runs the real harvest and pass nodes; only GitHub and the review desk are synthetic.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ledgerPath, loadFleetConductorPolicy, nodeHarvest, nodePass, readLedger, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import type { SimWorldScenario } from '../types.js';

const CELL = 'FLEET-PR-REGISTERS-ITSELF';
const head = 'b'.repeat(40), now = new Date('2026-12-23T08:00:00Z'), today = '2026-12-23T07:50:00Z';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: CELL, title: 'A new pull request of a fleet body leaves draft, gets its review request and its check in one tick',
  async run(ctx) {
    const dir = join(ctx.universeRoot, 'loop-agents', 'fleet-conductor'), policy = loadFleetConductorPolicy();
    mkdirSync(dir, { recursive: true });
    writeFileSync(ledgerPath({ dir }), JSON.stringify({ goals: { G: { id: 'G', pr: 208, status: 'done' } }, batches: {}, pregates: { 209: { pr: 209, state: 'red', tried: ['h'], requeues: 0, head, at: today } } }));
    // 201 new · 202 already ready · 203 held · 204 left by a body that stopped · 205 an old one · 206 another seat's branch · 207 the review desk is
    // down for one tick · 208 a goal of the conductor has it · 209 was checked · 210 GitHub does not answer for one tick · 211 too many files · 212 not on main
    // 213 leaves draft only on the second try · 214 moved to another base after the list was read · 215 gets a new commit while its review is asked
    // 216 does not say how many files it changes for one tick · 217 a fleet body's work on a seat's branch · 218 the same, held
    type Pr = { branch: string; draft: boolean; at?: string; body?: string; files?: number; base?: string };
    const prs = new Map<number, Pr>([[201, { branch: 'fleet/a', draft: true }], [202, { branch: 'capsule/b', draft: false }], [203, { branch: 'fleet/c', draft: true }],
      [204, { branch: 'capsule/d', draft: true, body: 'Capsule d ended blocked; its unfinished work was preserved on `capsule/d`.' }], [205, { branch: 'fleet/e', draft: true, at: '2026-12-21T07:50:00Z' }],
      [206, { branch: 'OP/f', draft: true }], [207, { branch: 'fleet/g', draft: true }], [208, { branch: 'fleet/h', draft: true }], [209, { branch: 'fleet/i', draft: true }], [210, { branch: 'fleet/j', draft: true }],
      [211, { branch: 'fleet/k', draft: true, files: 900 }], [212, { branch: 'fleet/l', draft: true, base: 'OP/other' }],
      [213, { branch: 'fleet/m', draft: true }], [214, { branch: 'fleet/n', draft: true }], [215, { branch: 'fleet/o', draft: true }], [216, { branch: 'fleet/p', draft: true }],
      [217, { branch: 'OP/q', draft: true, body: 'What changed.\n\nWritten on 12-23 by a fleet subagent on one brain from goal Q.' }], [218, { branch: 'OP/r', draft: true, body: 'Written on 12-23 by a fleet subagent on one brain from goal R.' }]]);
    let moved = head;
    const readied: number[] = [], reviews: [number, string][] = []; let down = true; const asked: number[] = [];
    const ports = {
      proposalSnapshot: () => [...prs].map(([number, p]) => ({ number, state: 'OPEN', title: 'work', headRefName: p.branch, baseRefName: p.base ?? 'main', headRefOid: head, isDraft: p.draft, isCrossRepository: false,
        createdAt: p.at ?? today, changedFiles: p.files ?? 3, body: p.body ?? 'What changed.' })),
      prView: (n: number) => { asked.push(n); const p = prs.get(n)!; return n === 210 && down ? null : { state: 'OPEN', isDraft: p.draft, head: n === 215 ? moved : head, branch: p.branch, base: n === 214 ? 'OP/other' : 'main', title: 'work', body: p.body ?? 'What changed.', labels: [], changedFiles: n === 216 && down ? undefined : p.files ?? 3 }; },
      held: (n: number) => n === 203 || n === 218 ? 'land hold: wait for a person' : null,
      deltaReview: (n: number, at: string) => { if (n === 207 && down) return false; reviews.push([n, at]); if (n === 215) moved = 'c'.repeat(40); return true; },
      prReady: (n: number) => { if (n === 213 && down) return false; prs.get(n)!.draft = false; readied.push(n); return true; },
      mergedOnMain: () => false, boardList: async () => [], mail: () => true, notify: () => true,
    } as unknown as ConductorPorts;
    const d = { dir, policy, runId: 'sim', now, ports };
    const queued = () => Object.values(readLedger(d).pregates).filter(r => r.state === 'queued').map(r => r.pr);

    await nodeHarvest(d);
    assert.deepEqual(queued(), [201, 202, 217]);
    assert.deepEqual(readied, [201, 217]);
    // the list and the hold file already say that these three stay as they are: GitHub is not asked about them
    assert.deepEqual(asked.filter(n => [203, 204, 218].includes(n)), []);
    assert.deepEqual(reviews, [[201, head], [202, head], [213, head], [215, head], [217, head]]);
    const all = readFileSync(join(dir, 'events.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l) as { kind: string; pr: number; skip?: string; waitedMin?: number }).filter(e => e.kind === 'fleet-pr-registered');
    assert.equal(all.find(e => e.pr === 217)?.waitedMin, 10);
    const said = all.filter(e => e.skip);
    assert.deepEqual(said.map(e => [e.pr, e.skip]), [[203, 'held: land hold: wait for a person'], [204, 'unfinished: the body ended blocked'], [207, 'review not requested'], [210, 'unread'], [213, 'not readied'], [214, 'changed since the list'], [215, 'moved'], [216, 'file count unread'], [218, 'held: land hold: wait for a person']]);

    // The desk and GitHub answer again: the rest follows. Nobody is asked twice at one head, and the moved one is asked at its new head.
    down = false;
    await nodeHarvest(d);
    await nodeHarvest(d);
    assert.deepEqual(queued(), [201, 202, 207, 210, 213, 215, 216, 217]);
    assert.deepEqual(readied, [201, 217, 207, 210, 213, 215, 216]);
    assert.deepEqual(reviews.slice(5), [[207, head], [210, head], [215, 'c'.repeat(40)], [216, head]]);
    assert.equal(readLedger(d).pregates['209']!.state, 'red');

    // The check at that head passes: the row ends like the row of any goal, without a second «ready».
    const l = readLedger(d);
    l.pregates['201'] = { ...l.pregates['201']!, state: 'pass', head, host: 'h' };
    writeFileSync(ledgerPath({ dir }), JSON.stringify(l));
    const out = await nodePass(d);
    assert.deepEqual([(out as { ready?: number[] }).ready, readied.filter(n => n === 201).length], [[201], 1]);
    return { ok: true };
  },
}];
