// Real completion and harvest boundaries; the batch and board are stand-ins.
import assert from 'node:assert/strict';
import { endAfterShip } from '../../../worker/capsule-ship-to-hq.js';
import { childHarnessIncompleteSummary, withImplementAbort } from '../../../worker/fleet-child-harness.js';
import { NO_CHANGE_DIAGNOSIS, repairAsk } from '../../../worker/repair-end.js';
import { nodeHarvest, nodeAutopsy, nodeCards, readLedger, type ConductorPorts, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { alreadyOnMain, harvestAnswerFinding } from '../../../kit/fleet-conductor/harvest-outcomes.js';
import { goal, batchRow, world } from './fleet-place-in-two-minutes.js';
import { simWorldScenarios as repairScenarios } from './scene-answer-product-becomes-a-repair.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'NO-CHANGE-KEEPS-ITS-ANSWER', title: 'A no-change body keeps its answer and HQ reads it',
  async run(ctx) {
    const base = 'a'.repeat(40);
    const ids = ['GREEN-SCENE-AGENT', 'GREEN-SCENE-GRAPH', 'CLAIM', 'SILENT', 'UNKNOWN', 'SPLIT', 'DECIDE'];
    const make = (id: string, reply: string) => endAfterShip({ state: 'blocked', reason: 'implement-abort=no-diff', turns: 1, sessionId: null, reply }, { branch: null, head: null, line: 'nothing to ship', noChange: { goal: id, base } });
    const agent = make(ids[0]!, 'PRODUCT: the agent found a defect');
    const graph = endAfterShip(withImplementAbort({ state: 'blocked', reason: 'terminal aborted', turns: 1, sessionId: null, reply: 'graph aborted' }, 'implement-abort=no-diff · aborted: inspected\nPRODUCT: the graph found a defect', ids[1]!), { branch: null, head: null, line: 'nothing to ship', noChange: { goal: ids[1]!, base } });
    const claim = make('CLAIM', 'CHILD_RESULT CLAIM pr=none already-on-main fleet/CLAIM');
    const silent = make('SILENT', '');
    const ends = [agent, graph, claim, silent, make('UNKNOWN', 'I could not determine the cause.'), make('SPLIT', 'needs-decompose: two independent pieces'), make('DECIDE', 'CHILD_RESULT DECIDE pr=none needs-decision choose a name')];
    const envelopes = ends.map((end, i) => ({ id: ids[i]!, state: 'failed', summary: childHarnessIncompleteSummary(end), reply: end.reply }));
    assert.match(envelopes[0]!.summary, /last reply: PRODUCT: the agent found a defect\nCAPSULE_NO_CHANGE/);
    assert.match(envelopes[1]!.summary, /last reply: PRODUCT: the graph found a defect\nCAPSULE_NO_CHANGE/);
    // C1: a fleet fault cannot be left as an unexplained no-change; the real repair question names both valid explanations.
    const diagnosis = repairAsk('CHILD_RESULT FLEET-FAULT pr=none implement-abort=no-diff') ?? '';
    assert.ok(diagnosis.includes(NO_CHANGE_DIAGNOSIS));
    assert.match(diagnosis, /already true on main/);
    assert.match(diagnosis, /not possible/);
    assert.match(envelopes[3]!.summary, /no body answer\nCAPSULE_NO_CHANGE/);
    assert.doesNotMatch(envelopes[3]!.summary, /last reply: CAPSULE_NO_CHANGE/);
    assert.equal(alreadyOnMain(envelopes[2]!, 'CLAIM'), 'fleet/CLAIM');
    assert.equal(harvestAnswerFinding({ ...goal(ids[0]!, 'placed'), kind: 'sim-scene' } as GoalRow, { ...envelopes[0]!, reply: undefined })?.text, 'PRODUCT: the agent found a defect');
    const past = make('PROMISE-KEPT-X', 'PAST: the older promise is ambiguous');
    assert.equal(harvestAnswerFinding(goal('PROMISE-KEPT-X', 'placed') as GoalRow, { id: 'PROMISE-KEPT-X', state: 'failed', summary: childHarnessIncompleteSummary(past) })?.cls, 'past-promise');
    const emptyGraph = endAfterShip(withImplementAbort({ ...silent, reply: 'graph aborted · engine graph' }, 'implement-abort=no-diff · aborted: no changes', 'EMPTY-GRAPH'), { branch: null, head: null, line: 'nothing to ship', noChange: { goal: 'EMPTY-GRAPH', base } });
    assert.match(childHarnessIncompleteSummary(emptyGraph), /no body answer\nCAPSULE_NO_CHANGE/);
    const budget = endAfterShip(withImplementAbort({ state: 'blocked', reason: 'terminal aborted', turns: 1, sessionId: 'run-budget', reply: '' }, 'implement-abort=tool-budget-no-change · distinctive graph diagnostic sk-abcdefghijklmnopqrstuvwxyz1234567890', 'BUDGET'), { branch: null, head: null, line: 'nothing to ship', noChange: { goal: 'BUDGET', base } });
    const budgetSummary = childHarnessIncompleteSummary(budget);
    assert.match(budgetSummary, /distinctive graph diagnostic/);
    assert.match(budgetSummary, /implement-abort=tool-budget-no-change/);
    assert.ok(budgetSummary.includes(`CAPSULE_NO_CHANGE BUDGET base=${base}`));
    assert.ok(!budgetSummary.includes('sk-abcdefghijklmnopqrstuvwxyz1234567890'));
    const budgetSilent = endAfterShip(withImplementAbort({ state: 'blocked', reason: 'terminal aborted', turns: 1, sessionId: null, reply: '' }, 'implement-abort=tool-budget-no-change', 'BUDGET'), { branch: null, head: null, line: 'nothing to ship', noChange: { goal: 'BUDGET', base } });
    assert.match(childHarnessIncompleteSummary(budgetSilent), /no body answer\nCAPSULE_NO_CHANGE/);
    const secret = withImplementAbort({ ...agent, reply: '' }, `implement-abort=no-diff\nPRODUCT: key sk-abcdefghijklmnopqrstuvwxyz1234567890\n${'x'.repeat(5000)}`, 'X');
    assert.ok(!secret.reply.includes('sk-abcdefghijklmnopqrstuvwxyz1234567890'));
    assert.ok(secret.reply.length < 4200);
    const goals = ids.map((id, i) => ({ ...goal(id, 'placed', 'b'), ...(i < 2 ? { kind: 'sim-scene' } : {}) })) as GoalRow[];
    const w = world(ctx.universeRoot, `answers-${ctx.seed}-${ctx.engine}`, { goals, batches: [batchRow('b', ids)] });
    const d = w.d('harvest', 1);
    const ports = { ...d.ports, readBatch: () => JSON.stringify({ envelopes }), prView: () => null, crossStatus: () => new Map(), mainSubjectsRead: () => [], boardList: () => [], mainScenes: () => null, brainReport: () => {}, brainWorked: () => {} } as unknown as ConductorPorts;
    nodeHarvest({ ...d, ports });
    let ledger = readLedger({ dir: w.dir });
    const rows = ledger.batches.b!.outcomes!;
    assert.equal(rows.find(r => r.goal === ids[0])?.bodyLastLine, 'PRODUCT: the agent found a defect');
    assert.equal(rows.find(r => r.goal === ids[1])?.bodyLastLine, 'PRODUCT: the graph found a defect');
    assert.equal(rows.find(r => r.goal === 'SILENT')?.bodyLastLine, '(silent)');
    assert.equal(rows.find(r => r.goal === ids[0])?.class, 'product-finding');
    assert.equal(rows.find(r => r.goal === ids[1])?.class, 'product-finding');
    assert.equal(ledger.goals.CLAIM?.status, 'verified', 'an unmeasured claim stays open for HQ measurement');
    assert.equal(ledger.goals[ids[0]!]!.status, 'done');
    nodeAutopsy({ ...d, ports });
    ledger = readLedger({ dir: w.dir });
    assert.notEqual(ledger.goals.SPLIT?.cls, 'no-diff');
    assert.equal(ledger.goals.DECIDE?.cls, 'child-needs-decision');
    assert.notEqual(ledger.goals.CLAIM?.status, 'done');
    assert.equal(ledger.goals.UNKNOWN?.status, 'card');
    assert.match(ledger.goals.UNKNOWN?.summary ?? '', /could not determine the cause/);
    const cards: string[] = [];
    nodeCards({ ...d, ports: { ...ports, mail: (_key: string, _from: string, _to: string, body: string) => { cards.push(body); return true; } } });
    assert.ok(cards.some(body => body.includes('UNKNOWN') && body.includes('Body\'s last answer: I could not determine the cause.')));
    assert.ok(cards.some(body => body.includes('SILENT') && body.includes("Body's last answer: (silent)")));
    // Exercise the existing repair road, including its sensitive-cell guards and the creation of the repair goal.
    const repair = await repairScenarios[0]!.run(ctx);
    assert.deepEqual(repair, { ok: true });
    return { ok: true };
  },
}];
