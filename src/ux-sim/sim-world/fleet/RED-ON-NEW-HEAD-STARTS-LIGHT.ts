// RED-ON-NEW-HEAD-STARTS-LIGHT — a repair pushed a new head and its check is red again: the light body takes it in the next round. A mark from the
// old head, a goal without its reason, and a branch its owner handed over no longer send it to a server with a login or to the back of the board.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { nodePregate, readLedger, runConductorNode } from '../../../kit/fleet-conductor/graph-nodes.js';
import { git, world } from './repair-goals-go-to-subagents.js';
import type { SimWorldScenario } from '../types.js';

const OLD = '1'.repeat(40);

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RED-ON-NEW-HEAD-STARTS-LIGHT',
  title: 'A red check of a new head is repaired by a light body in the next round, whatever the old head needed',
  async run(ctx) {
    const id = (n: number) => `LAND-REPAIR-${n}`, hosts = Array.from({ length: 6 }, (_, i) => `worker-${i + 1}`);
    const w = await world(join(ctx.universeRoot, 'w'), {
      1: { branch: 'fleet/p1' }, 2: { branch: 'capsule/p2' }, 3: { branch: 'OP/p3', labels: ['delegates:fleet'] }, 4: { branch: 'OP/p4' },
      5: { branch: 'fleet/p5', file: 'src/auth/session.py' }, 6: { branch: 'fleet/p6' },
    }, [1, 2, 5, 6].map(id), 0), d = w.d(), read: number[] = [], board: string[] = [], facts = d.ports.repairFacts!;
    const head = (n: number) => d.ports.prView(n)!.head, receipt = (n: number) => JSON.stringify({ pr: n, head: head(n), status: 'RED', failure: 'changed-tsc_RED', steps: [{ name: 'frozen-install', exit: 0 }, { name: 'changed-tsc', exit: 1 }] });
    Object.assign(d.ports, {
      hosts: () => hosts, repairWhy: () => null, repairFacts: (t: Parameters<typeof facts>[0]) => { read.push(t.pr); return facts(t); },
      pregatePoll: (n: number) => ({ rc: 1, lastLine: JSON.stringify({ status: 'RED', head: head(n), receipt: `/r/${n}/receipt.json`, receiptSha256: createHash('sha256').update(receipt(n)).digest('hex') }) }),
      pregateRedEvidence: (n: number) => ({ receipt: receipt(n), focused: '' }), addPregateRepair: (_v: string, x: { id: string }) => { board.push(x.id); },
    });
    const path = join(d.dir, 'ledger.json'), l = JSON.parse(readFileSync(path, 'utf8')) as { goals: Record<string, Record<string, unknown>>; pregates: Record<string, unknown> };
    // 1 and 5: the last repair pushed the head that is red now, and the head before it needed a heavier body. 2: another step wrote the goal, no reason.
    // 6: the red is of the head this goal was made for, and a light body could not finish it there.
    for (const n of [1, 5]) Object.assign(l.goals[id(n)]!, { status: 'done', pr: n, repairHead: OLD, isolationLevel: 'L3', attempts: 1, ownPrRefused: 'its pregate is red' });
    Object.assign(l.goals[id(2)]!, { isolationLevel: 'L3', repairHead: head(2) });
    Object.assign(l.goals[id(6)]!, { isolationLevel: 'L3', attempts: 1, repairHead: head(6), ownPrRefused: 'its pregate is red' });
    for (const n of [1, 2, 3, 4, 5, 6]) l.pregates[n] = { pr: n, head: head(n), state: 'red', cell: null, world: null, version: '0.4.25', host: 'gate-a', tried: ['gate-a'], requeues: 0, at: d.now.toISOString() };
    writeFileSync(path, JSON.stringify(l));

    nodePregate(d);
    const goals = readLedger(d).goals;
    assert.deepEqual([board, goals[id(3)]?.route, goals[id(4)] ?? null], [[id(4)], 'goal', null], w.log().slice(-1200));
    for (const node of ['write', 'verify'] as const) await runConductorNode(node, d);
    await runConductorNode('place', { ...d, deferLaunch: false });
    const light = w.launches.filter(x => x.kind === 'subagent').flatMap(x => x.goals.map(g => g.id)).sort(), after = readLedger(d).goals;
    // C1 the new head, the goal without a reason and the handed-over branch start light. E1 the new head still changes a sign-in file: it was read
    // again and needs a heavier body. E2 the same head keeps what was found in it (stays L3, not in light; #60842's childFit reads heavy repairs for non-login child harnesses).
    assert.deepEqual(light, [1, 2, 3].map(id), w.log().slice(-2500));
    assert.deepEqual([read.includes(5), after[id(5)]?.isolationLevel, read.includes(6), after[id(6)]?.isolationLevel], [true, 'L3', true, 'L3'], w.log().slice(-1500));
    // E3 a handed-over branch keeps the rule of the fleet's own: a repair that takes a test away is not pushed.
    const mine = w.launches.find(x => x.goals[0]!.id === id(3))!, was = w.tip('OP/p3');
    w.answer(mine, dir => { rmSync(join(dir, 'src/both.test.ts')); execFileSync('git', ['-C', dir, 'add', '-A']); git(dir, ['commit', '-qm', 'repair']); }); await w.harvest();
    assert.deepEqual([w.tip('OP/p3') === was, w.row(id(3)).isolationLevel], [true, 'L3'], w.log().slice(-1500));
    // E4 seven reds went to the board before the label came, one of them is held and one has no label: five become goals, then none is left.
    const many = await world(join(ctx.universeRoot, 'many'), Object.fromEntries([1, 2, 3, 4, 5, 6, 7, 8].map(n => [n, { branch: `OP/m${n}`, labels: n === 8 ? [] : ['delegates:fleet'] }])), [], 0), m = many.d();
    let lists = 0;
    Object.assign(m.ports, { pregateRedEvidence: () => null, landHold: (n: number) => n === 7 ? 'landing hold' : null, addPregateRepair: () => { throw Error('to the board again'); },
      openPrs: () => { lists++; return [1, 2, 3, 4, 5, 6, 7, 8].map(n => ({ number: n, labels: m.ports.prView(n)!.labels!.map(name => ({ name })) })); } });
    const mp = join(m.dir, 'ledger.json'), ml = JSON.parse(readFileSync(mp, 'utf8')) as typeof l;
    for (let n = 1; n <= 8; n++) ml.pregates[n] = { pr: n, head: m.ports.prView(n)!.head, state: 'red', cell: null, world: null, version: '0.4.25', host: 'gate-a', tried: ['gate-a'], requeues: 0, at: m.now.toISOString(), repairCell: id(n), boardRepair: true };
    writeFileSync(mp, JSON.stringify(ml));
    const goalsNow = () => Object.keys(readLedger(m).goals).sort();
    nodePregate(m); assert.deepEqual([goalsNow(), lists], [[2, 3, 4, 5, 6].map(id), 1], many.log().slice(-1500));
    nodePregate(m); assert.deepEqual(goalsNow(), [1, 2, 3, 4, 5, 6].map(id));
    Object.assign(m.ports, { openPrs: () => { throw Error('no list'); } }); nodePregate(m); assert.deepEqual([goalsNow().length, many.log().includes('handed-reds-unread')], [6, true]);
    ctx.recorder.event('started', { light, board });
    return { ok: true };
  },
}];
