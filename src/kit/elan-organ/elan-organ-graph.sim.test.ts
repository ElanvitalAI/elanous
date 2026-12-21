// ELAN-ORGANS slice 2 sims — the organ's work runs on the graph runner v2 (대표 12-03 21:11 «그래프 러너 내장 · 외부 감독 · 런닥터·부검
// ARG»). Real runGraph · real verb units (graphs/units/verbs via the catalog) · real autopsy@1 with the real classify-failure kit
// handler · shell steps answered by a scripted runBash · the units' handlers scripted. Every expectation is a literal (rule 11).
//   ORG-GRAPH-HAPPY         collect → research → make → verify → remember → done · no edit
//   ORG-GRAPH-ARG-REPAIR    research fails (transient) → autopsy@1 = recover → run-doctor (external supervisor) inserts a
//                           recovery node (appendGraph · reason in the run ledger) → research again → … → done
//   ORG-GRAPH-EDIT-BUDGET   research keeps failing → 2 edits (the bound) → the third supervise = blocked · missing-organ row
//   ORG-GRAPH-SUP-DOWN      run-doctor down → the captain supervises (fallback recorded · graph supervisors ref = the captain)
//   ORG-GRAPH-NEEDS-HUMAN   a failure the autopsy cannot classify → needs-human (no edit)
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createClassifyFailureHandler } from '../../graph-runner/classify-failure-handler.js';
import { shippedVerbCatalog } from '../../graph-runner/verb-catalog.js';
import { compileOrganGraph, loadWorkFrame, runOrganWork } from './graph.js';
import { organTick, emptyBoard } from './tick.js';
import { parseOrganSpec, withVerbCalls, type OrganSpec } from './spec.js';

const CATALOG = shippedVerbCatalog().catalog;
const FRAME = loadWorkFrame().frame!;
const YAML = (edits: number) => `
apiVersion: elanous/elan-organ@1
id: land-repair
title: t
goal: g
level: shadow
priority: $policies.priority
members:
  - { role: convener, kind: resident, agent: dsp, duty: d }
  - { role: doctor, kind: resident, agent: run-doctor, duty: d }
  - { role: repairer, kind: task, template: land-repair-task, isolation: worktree, max: $policies.max, duty: d }
form: { source: land-ledger-refused, units_at_least: $policies.surge, window_min: $policies.window }
dissolve: { when_all_done: true, on_budget_exhausted: true, idle_min: $policies.idle }
budget: { elan_runs_max: $policies.runs, wall_min: $policies.wall }
members_fresh_min: $policies.fresh
captain: { order: [convener, repairer, doctor] }
verbs:
  - { verb: collect }
  - { verb: research }
  - { verb: make, variant: make-code@1 }
  - { verb: verify }
  - { verb: remember }
signals: { topics: [organ.formed], subscribers: [convener, repairer] }
supervisor: { ref: run-doctor, arg: { max_edits: $policies.edits, allowed_kinds: [agent], authority: [repair, add-node] } }
contract:
  kpis: [{ name: organ_backlog, at_most: $policies.zero }, { name: organ_members_down, at_most: $policies.zero }]
  organs: { organ_backlog: [split, resplit, claim-hand], organ_members_down: [reap, rebind] }
policies: { priority: 2, max: 3, runs: 6, surge: 1, window: 120, idle: 60, wall: 600, fresh: 30, zero: 0, edits: ${edits} }
`;
const spec = (edits = 2): OrganSpec => { const r = parseOrganSpec(YAML(edits)); if (!r.spec) throw new Error(r.errors.join(' · ')); return withVerbCalls(r.spec, CATALOG); };

let root = '';
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'organ-graph-')); });
afterEach(() => { rmSync(root, { recursive: true, force: true }); });

/** Shell steps of the verb units, answered by script: research fails `researchFails` times with the given class. */
function world(researchFails: number, cls: string | null) {
  const calls: string[] = []; let research = 0;
  const out = (o: unknown) => ({ exitCode: 0, stdout: `${JSON.stringify(o)}\n`, stderr: '' });
  const runBash = async (command: string) => {
    if (command.includes('verbs/watch.ts')) { calls.push('watch'); return out({ outcome: 'done', result: { met: true }, evidence: { method: 'sim' } }); }
    if (command.includes('verbs/research.ts')) {
      calls.push('research'); research += 1;
      return research <= researchFails
        ? out({ outcome: 'failed', result: { error: 'search unavailable' }, evidence: cls ? { failureClass: cls } : {} })
        : out({ outcome: 'done', result: { facts: ['f'], sources: ['https://example.invalid/a'] }, evidence: { method: 'sim' } });
    }
    if (command.includes('verify-envelope')) { calls.push('verify-envelope'); return out({ outcome: 'gate', worktree: '/tmp/sim', 'changed-files': ['a.ts'], diff: '+a', 'review-intent': 'sim', 'must-fix': [], 'gate-log': '' }); }
    if (command.includes('verify-stage.ts" gate')) { calls.push('gate'); return out({ outcome: 'pass', passed: true, 'gate-log': 'ok' }); }
    if (command.includes('verify-stage.ts" review')) { calls.push('review'); return out({ outcome: 'pass', verdict: 'pass', 'must-fix': [], review_summary: 'ok' }); }
    if (command.includes('verify-output')) { calls.push('verify-output'); return out({ result: { verified: true }, evidence: { method: 'sim' } }); }
    calls.push(`unexpected:${command.slice(0, 80)}`);
    return { exitCode: 1, stdout: '', stderr: 'unexpected command' };
  };
  const recovered: string[] = [];
  return {
    calls, recovered, runBash,
    handlers: {
      'make-code-harness-say': async () => { calls.push('make-code'); return { ok: true, outcome: 'launched', result: { childRunId: 'sim-1' }, evidence: { method: 'sim' } }; },
      'ta-remember': async () => { calls.push('remember'); return { ok: true, outcome: 'done', result: { remembered: true }, evidence: { method: 'sim' } }; },
    },
    recover: async (ctx: { nodeId: string }) => { recovered.push(ctx.nodeId); return { ok: true, outcome: 'ok', result: { recovered: ctx.nodeId } }; },
  };
}
const run = (s: OrganSpec, w: ReturnType<typeof world>, supervisorUp: boolean, runId: string) => runOrganWork({
  spec: s, catalog: CATALOG, root, runId, input: { ask: 'repair PR 101', context: { pr: 101 } }, supervisorUp,
  handlers: w.handlers, recover: w.recover as never, classify: createClassifyFailureHandler(), runBash: w.runBash as never,
  now: () => new Date('2026-12-03T12:00:00.000Z'),
});

test('ORG-GRAPH-HAPPY: the work graph runs the five verbs through the verb units and ends done', async () => {
  const w = world(0, null);
  const r = await run(spec(), w, true, 'happy-1');
  expect(r.outcome).toBe('done');
  expect(r.verbsDone).toEqual(['collect', 'research', 'make', 'verify', 'remember']);
  expect(w.calls).toEqual(['watch', 'research', 'make-code', 'verify-envelope', 'gate', 'review', 'verify-output', 'remember']);
  expect(r.edits).toEqual([]);
  expect(r.supervisor).toEqual({ declared: 'run-doctor', acting: 'run-doctor', fallback: null });
}, 60_000); // not-policy: test timeout of a real runGraph run

test('ORG-GRAPH-ARG-REPAIR: a failed step → autopsy@1 recover → run-doctor inserts a recovery node → the step runs again → done', async () => {
  const w = world(1, 'transient-net');
  const r = await run(spec(), w, true, 'arg-1');
  expect(r.outcome).toBe('done');
  // the supervisor's recovery node runs on research-resume's wake, then research runs again (twice in all)
  expect(r.path).toEqual(['collect', 'research', 'research-note', 'research-autopsy', 'research-supervise', 'research-resume', 'research-recover-1', 'research', 'make', 'verify', 'remember', 'done']);
  expect(w.calls.filter(c => c === 'research')).toEqual(['research', 'research']);
  expect(r.edits).toEqual([{ at: '2026-12-03T12:00:00.000Z', node: 'research', recoveryNode: 'research-recover-1', route: 'recover', by: 'run-doctor',
    reason: 'run-doctor: autopsy route recover on research → insert research-recover-1 then re-run research', disposition: 'appended' }]);
  expect(w.recovered).toEqual(['research-recover-1']);
  const ledger = JSON.parse(readFileSync(join(root, 'graph-runs', 'organ-land-repair', 'arg-1.json'), 'utf8')) as { subscriptionGraphAppends?: { proposal: { reason: string; entryNodeId: string; returnTo: string } }[] };
  expect(ledger.subscriptionGraphAppends?.map(a => [a.proposal.entryNodeId, a.proposal.returnTo, a.proposal.reason])).toEqual([['research-recover-1', 'research', 'run-doctor: autopsy route recover on research → insert research-recover-1 then re-run research']]);
}, 60_000); // not-policy: test timeout of a real runGraph run

test('ORG-GRAPH-EDIT-BUDGET: the step keeps failing → two edits (the bound) → blocked, and the organ tick names the missing organ', async () => {
  const w = world(9, 'transient-net');
  const r = await run(spec(2), w, true, 'budget-1');
  expect(r.outcome).toBe('blocked');
  expect(r.edits.map(e => e.recoveryNode)).toEqual(['research-recover-1', 'research-recover-2']);
  expect(r.blockedWhy).toBe('supervisor edit budget exhausted (2/2 edits this run)');
  expect(w.calls.filter(c => c === 'research')).toEqual(['research', 'research', 'research']);
}, 60_000); // not-policy: test timeout of a real runGraph run

test('ORG-GRAPH-SUP-DOWN: run-doctor down → the captain supervises · the fallback is recorded · the graph names the captain', async () => {
  const w = world(1, 'transient-net');
  const r = await run(spec(), w, false, 'down-1');
  expect(r.outcome).toBe('done');
  expect(r.supervisor).toEqual({ declared: 'run-doctor', acting: 'captain', fallback: 'supervisor run-doctor down → captain' });
  expect(r.edits.map(e => e.reason)).toEqual(['captain: autopsy route recover on research → insert research-recover-1 then re-run research (supervisor run-doctor down → captain)']);
  expect(compileOrganGraph(spec(), CATALOG, FRAME, 'captain').yaml).toContain('ref: loop:land-repair-captain@1');
  expect(compileOrganGraph(spec(), CATALOG, FRAME).yaml).toContain('ref: loop:run-doctor@1');
}, 60_000); // not-policy: test timeout of a real runGraph run

test('ORG-GRAPH-NEEDS-HUMAN: a failure with no class → autopsy says needs-human → no edit', async () => {
  const w = world(1, null);
  const r = await run(spec(), w, true, 'hitl-1');
  expect(r.outcome).toBe('needs-human');
  expect(r.edits).toEqual([]);
  expect(r.path).toEqual(['collect', 'research', 'research-note', 'research-autopsy', 'needs-human']);
}, 60_000); // not-policy: test timeout of a real runGraph run

test('ORG-GRAPH-ORGAN: the organ tick reconciles each task graph — repaired · blocked → re-split → done → dissolve', async () => {
  const s = spec();
  const worlds: Record<string, ReturnType<typeof world>> = { 'slot-1': world(0, null), 'slot-2': world(1, 'transient-net'), 'slot-3': world(9, 'transient-net'), 'slot-4': world(0, null) };
  const results = async (...slots: string[]) => Object.fromEntries(await Promise.all(slots.map(async id =>
    [id, await run(s, worlds[id]!, true, `organ-${id}`)] as const)));
  const at = (m: number) => new Date(Date.parse('2026-12-03T12:00:00.000Z') + m * 60_000);
  const pending = [{ id: '101', since: '2026-12-03T11:55:00.000Z' }, { id: '102', since: '2026-12-03T11:55:00.000Z' }, { id: '103', since: '2026-12-03T11:55:00.000Z' }];
  const members = { convener: 'up', doctor: 'up' } as const;
  const kinds = (r: { moves: readonly { kind: string; slot?: string }[] }) => r.moves.map(m => `${m.kind}${m.slot ? `:${m.slot}` : ''}`);
  const t0 = await organTick(s, null, { pending, members, hands: null }, emptyBoard(), at(0));
  expect(kinds(t0)).toEqual(['convene', 'open-channel', 'elect', 'split:slot-1', 'split:slot-2', 'split:slot-3']);
  const t1 = await organTick(s, t0.state, { pending, members, hands: null, workResults: await results('slot-1', 'slot-2', 'slot-3') }, t0.board, at(1));
  expect(kinds(t1)).toEqual(['run:slot-1', 'arg-edit:slot-2', 'run:slot-2', 'arg-edit:slot-3', 'arg-edit:slot-3', 'run:slot-3', 'resplit:slot-4']);
  expect(t1.missing).toEqual([{ kpi: 'organ_backlog', organ: 'arg-edit', why: 'supervisor edit budget exhausted (2/2 edits this run)' }]);
  expect(t1.moves[5]!.why).toBe('graph run organ-slot-3 → blocked · verbs collect · edits 2');
  const t2 = await organTick(s, t1.state, { pending: [pending[2]!], members, hands: null, workResults: await results('slot-4') }, t1.board, at(2));
  expect(kinds(t2)).toEqual(['run:slot-4', 'dissolve', 'close-channel']);
  expect(t2.note!.verbsRun).toEqual({ collect: 4, research: 3, make: 3, verify: 3, remember: 3 });
  expect(t2.note!.unitsDone).toEqual(['101', '102', '103']);
}, 60_000); // not-policy: test timeout of a real runGraph run
