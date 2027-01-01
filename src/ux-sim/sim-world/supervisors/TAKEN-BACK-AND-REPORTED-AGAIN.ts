// TAKEN-BACK-AND-REPORTED-AGAIN — a person takes back what a sweep ended, because it was wrong. S: those records stay open and no sweep ends them for the
// same reason again. C: the walk left them alone for good. The same failure, reported again, was joined to the open record, and nobody ever repaired it.
// Q: how does the old reason stay blocked while the failure gets its hands? A: a report after the take-back makes the record new work: a repair goal, or,
// where nothing is left to repair in the pull request, a call to a coordinator. Real: intake, sweep, take-back and the goal ledger. Synthetic: the model's
// answer and what GitHub says.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { failures, reopenSweep, submitFailure, sweepFailures } from '../../../kit/failure-inbox/index.js';
import { readLedger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { opsNumber } from '../../../kit/ops-values/reader.js';
import { loadPipelineCheckPolicy } from '../../../kit/pipeline-check/index.js';
import { openMsgStore } from '../../../msg/msg-store.js';
import type { SimWorldScenario } from '../types.js';

const CELL = 'TAKEN-BACK-AND-REPORTED-AGAIN', MIN = 60_000, HOUR = 60 * MIN, START = Date.parse('2026-12-30T00:00:00Z');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: CELL,
  title: 'A record that was taken back from a sweep rests, and a new report of the same failure gets a repair or calls somebody',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'state'), dir = loadPipelineCheckPolicy().sources.paths.conductor_dir!.replace('{stateRoot}', root), iso = (t: number) => new Date(t).toISOString();
    mkdirSync(dir, { recursive: true });
    const test = (name: string) => `src/kit/${name}.test.ts > ${name} holds`;
    const report = (name: string, at: number) => name.startsWith('pr') ? submitFailure(`${name} exited 7`, { kind: 'pr', ref: name.slice(2), by: 'TRAIN', evidence: `Error: ${name} exited 7` }, root, at)
      : submitFailure(test(name), { kind: 'test', ref: test(name), by: 'OP', evidence: 'expected 1, received 2' }, root, at);
    const names = ['seen', 'rests', 'pr101', 'pr102'], id: Record<string, string> = {};
    for (const name of names) id[name] = (await report(name, START)).id;
    const row = (name: string) => failures(root).find(r => r.id === id[name])!, goal = (name: string) => readLedger({ dir }).goals[row(name).goalId ?? ''];
    const end = { state: 'MERGED', closedAt: iso(START + 5 * MIN) }, helpers = { clock: () => 0, brain: async () => 'P0 medium STRUCTURAL', register() {},
      openPrs: () => new Set([1]), prStates: () => new Map([[101, end], [102, end]]), prState: () => end };
    const mails = (name: string): string[] => { const store = openMsgStore(join(root, 'msg', 'messages.db')); try { return ['SLA-OWNER', 'Escalate-1'].filter(k => store.findByProvenanceKey(`failure:${id[name]}:${k}`)); } finally { store.close(); } };

    // Each repair measures its test green, both pull requests land, and one sweep ends all four. A person takes that sweep back.
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ batches: {}, pregates: {}, goals: Object.fromEntries(['seen', 'rests'].map(n => [`FU-MAIN-${id[n]}`, { id: `FU-MAIN-${id[n]}`, version: '0.0.0', kind: 'main-red', world: 'ops', priority: 'P0',
      title: n, done: 'green', route: 'goal', status: 'done', attempts: 0, triedHosts: [], why: `failure-inbox ${id[n]}`, at: iso(START), greenReceipt: 'test green r.jsonl', greenAt: iso(START + 5 * MIN), inboxLaunchedAt: iso(START) }])) }));
    writeFileSync(join(root, 'failure-inbox.jsonl'), failures(root).map(r => JSON.stringify(r.kind === 'test' ? { ...r, status: 'routed', routed: START, verdict: 'STRUCTURAL', priority: 'P0', owner: 'RECOVERY', goalId: `FU-MAIN-${r.id}`, cell: `FU-MAIN-${r.id}` } : r) + '\n').join(''));
    const swept = START + 10 * MIN;
    await sweepFailures(root, swept, helpers);
    assert.deepEqual(names.map(n => row(n).status), names.map(() => 'closed'));
    assert.deepEqual(reopenSweep(iso(swept), root).sort(), Object.values(id).sort());

    // Nobody reports them again: hours later they still rest. No goal, no call, no end.
    const resting = names.map(row), later = START + 5 * HOUR;
    await sweepFailures(root, later, helpers);
    assert.deepEqual(names.map(row), resting);
    assert.deepEqual(names.flatMap(mails), []);

    // The same failures come again for two of them, behind more old work than one sweep has places for.
    const places = opsNumber('failure-inbox.yaml#sweep_goals_max', root);
    for (let i = 0; i <= places; i++) for (let n = 0; n < 3; n++) await submitFailure(test(`old${i}`), { kind: 'test', ref: test(`old${i}`), by: 'OP', evidence: 'expected 1, received 2' }, root, START - HOUR + n);
    for (const name of ['seen', 'pr101']) assert.equal((await report(name, later + MIN)).id, id[name], 'the report joins the open record');
    await sweepFailures(root, later + 2 * MIN, helpers);
    ctx.recorder.event('reported-again', { rows: names.map(n => [n, row(n).status, row(n).closed ?? null, goal(n)?.status ?? null]) });
    assert.deepEqual([row('seen').closed, row('seen').status, goal('seen')?.status, goal('seen')?.greenReceipt], [undefined, 'routed', 'verified', undefined], 'a new repair, not the old green');
    assert.equal(row('pr101').closed, undefined);
    // Nothing is left to repair in a merged pull request: after the usual wait somebody is called.
    await sweepFailures(root, later + 2 * MIN + (opsNumber('failure-inbox.yaml#escalation_after_min', root) + 1) * MIN, helpers);
    assert.deepEqual([row('pr101').closed, mails('pr101')], [undefined, ['SLA-OWNER', 'Escalate-1']]);
    // The two that nobody reported again are as they were.
    assert.deepEqual(['rests', 'pr102'].map(row), [resting[1], resting[3]]);
    assert.deepEqual([...mails('rests'), ...mails('pr102')], []);
    return { ok: true };
  },
}];
