// GRAPH-NOTICES-IN-THE-NEW-FORM. Until 12-31 the notices of `graph tick` and `graph notify` read the old form only: a graph in the new form asked for a yes, or
// failed, and nobody was told. Here a customer's own graph, in a folder of the customer, runs through the real tick and the real notices.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import { collectGraphEvents, notifyGraphEvents, tellAboutGraph } from '../../../graph-runner/graph-notify.js';
import { graphTick } from '../../../graph-runner/graph-tick.js';
import type { SimWorldScenario } from '../types.js';

const head = (id: string, entry: string) => `apiVersion: elanous.dev/graph/v2
graph: { id: ${id}, version: 1.0.0, layer: flow, purpose: A letter every week }
entry: ${entry}
terminal: [done, failed]
nodes:
`;
const LETTER = `${head('weekly-letter', 'ask')}  - { id: ask, type: hitl, hitl: { options: [{ key: y, exit: approved }, { key: N, exit: rejected, default: true }] } }
edges:
  - { from: ask, on: outcome, map: { approved: done, rejected: failed } }
`;
/** The step fails: this computer has no store for letters. */
const DRAFT = `${head('letter-draft', 'draft')}  - { id: draft, type: store, with: { op: read, collection: letters }, notify: { on: fail } }
edges:
  - { from: draft, on: outcome, map: { ok: done, fail: failed, error: failed } }
`;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GRAPH-NOTICES-IN-THE-NEW-FORM',
  title: 'A customer\'s graph in the new form tells its person when it waits for a yes and when a step failed, once each',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'state'), mine = join(ctx.universeRoot, 'my graphs'), sent: string[] = [];
    for (const dir of [root, mine]) mkdirSync(dir, { recursive: true });
    const ledger = new DecisionLedger({ stateDir: root, resolveVersion: () => ({ released: null, dev: null, codename: null }) });
    const send = (message: string): void => { sent.push(message); ctx.recorder.event('notice', { message }); };
    const tick = (file: string, start = false, out: (message: string) => void = send) => graphTick(file, { startIfIdle: start, registryRoot: root, mineDir: mine,
      deps: { root, notify: () => tellAboutGraph(file, { root, send: out, approvalCard: { ledger } }) } });
    const file = (name: string, text: string): string => { const path = join(mine, name); writeFileSync(path, text); return path; };
    const letter = file('letter.yaml', LETTER), draft = file('draft.yaml', DRAFT);

    // It asks for a yes: the next tick tells the person how to answer and puts a card up. The one after says nothing new.
    const asked = await tick(letter, true); assert.equal(asked.status, 'awaiting-approval');
    // No way out first: the graph goes on all the same, and the notice is not counted as sent.
    assert.equal((await tick(letter, false, () => { throw new Error('offline'); })).action, 'waiting'); assert.ok(!sent.length, sent[0]);
    await tick(letter); await tick(letter);
    assert.equal(sent.length, 1, sent.join('\n')); assert.match(sent[0]!, /approval required at ask/u); assert.ok(sent[0]!.includes(`elanous graph approve weekly-letter ${asked.runId}`));
    assert.equal(ledger.list({ status: 'all' }).length, 1, 'no card for the approval');

    // A step fails: told once.
    const broken = await tick(draft, true); assert.equal(broken.status, 'failed');
    await tick(draft); await tick(draft);
    assert.equal(sent.length, 2, sent.join('\n')); assert.match(sent[1]!, /letter-draft .*draft #1: fail/u);

    // The same by `graph notify` over the folder, also with a graph beside them that somebody is still writing.
    file('half.yaml', 'apiVersion: elanous.dev/graph/v2\ngraph: { id: half }\n');
    assert.deepEqual(collectGraphEvents({ root, graphsDir: mine }).map(event => `${event.graphId} ${event.kind}`).sort(), ['letter-draft node', 'weekly-letter approval']);
    assert.deepEqual(await notifyGraphEvents({ root, graphsDir: mine, send, approvalCard: { ledger } }), []);

    // A look at one graph says nothing about another, and an ending of last week is no news. A question that is still open is.
    const old = new Date(Date.now() - 7 * 24 * 60 * 60_000);
    for (const [id, run] of [['letter-draft', broken.runId!], ['weekly-letter', asked.runId!]]) {
      const state = join(root, 'graph-runs', id!, `${run}.json`); assert.ok(readFileSync(state, 'utf8')); utimesSync(state, old, old);
    }
    assert.deepEqual(collectGraphEvents({ root, files: [draft] }), []);
    assert.deepEqual(collectGraphEvents({ root, files: [letter] }).map(event => event.kind), ['approval']);
    return { ok: true };
  },
}];
