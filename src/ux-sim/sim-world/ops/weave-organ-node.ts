// WEAVE-ORGAN-NODE — real weave, organ ticks and captain aggregation over synthetic workers.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runGraph } from '../../../graph-runner/runner.js';
import { createOrganUnitHandler } from '../../../graph-runner/runner/organ-unit.js';
import { runAggregate } from '../../../kit/elan-organ/aggregate-package.js';
import { emptyBoard, organTick, type OrganState } from '../../../kit/elan-organ/tick.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const weave = `graph_id: weave-research
version: 1
entry_node: collect
terminal_nodes: [done, needs-human, failed]
nodes:
  - node_id: collect
    kind: subgraph
    call: organ:research@^1
    recipe: none
    max_visits: 1
    budget: { inner_steps: 4 }
    contract: { inputs: [ask, context, prior], tools: none, outputs: [result, evidence] }
  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }
  - { node_id: needs-human, kind: gate, recipe: none, max_visits: 1 }
  - { node_id: failed, kind: gate, recipe: none, max_visits: 1 }
edges:
  - { from: collect, on: outcome, map: { done: done, needs-human: needs-human, failed: failed } }
`;

// Synthetic organ policy and boundary from WEAVE-DYNAMIC-ELAN §5a.
const research = `
apiVersion: elanous/elan-organ@1
id: research
title: research
goal: weave organ research
level: live
priority: $policies.priority
members:
  - { role: convener, kind: resident, agent: dsp, duty: convene }
  - { role: doctor, kind: resident, agent: run-doctor, duty: reap }
  - { role: collector, kind: task, template: mission, isolation: none, max: $policies.per_role_max, label: "Collect", duty: collector }
  - { role: writer, kind: task, template: mice-analyst, isolation: none, max: $policies.per_role_max, label: "Write", duty: writer }
form: { source: weave-boundary, units_at_least: $policies.units_min, window_min: $policies.window_min }
dissolve: { when_all_done: true, on_budget_exhausted: true, idle_min: $policies.idle_min }
budget: { elan_runs_max: $policies.runs_max, wall_min: $policies.wall_min }
members_fresh_min: $policies.fresh_min
captain: { order: [convener, collector, writer, doctor] }
verbs:
  - { verb: collect }
  - { verb: research }
signals: { topics: [organ.formed, organ.dissolved], subscribers: [convener, doctor] }
package:
  package:
    id: research-package
    title: "Research package"
    parts:
      - { role: collector, artifact: collector.part, required: false }
      - { role: writer, artifact: writer.part, required: false }
  checks: []
  conflict: { site: elan.organ.aggregate-conflict, max_reassign: $policies.max_reassign }
supervisor: { ref: run-doctor, arg: { max_edits: $policies.max_edits, allowed_kinds: [agent], authority: [repair] } }
contract:
  kpis: [{ name: organ_backlog, at_most: $policies.zero }, { name: organ_members_down, at_most: $policies.zero }]
  organs: { organ_backlog: [split, resplit], organ_members_down: [reap, rebind] }
policies: { priority: 3, per_role_max: 2, units_min: 1, window_min: 240, idle_min: 30, wall_min: 600, fresh_min: 30, max_edits: 2, zero: 0, runs_max: 12, max_reassign: 1 }
boundary:
  inputs: { units_from: "$input.topics", role_by: "$item.kind" }
  outputs: { package: aggregate@1 }
  exits:
    done: "unitsLeft == 0"
    needs-human: "unitsLeft > 0 && unitsDone > 0"
    failed: "unitsDone == 0"
  kpis: [organ_backlog, organ_members_down]
  slots: [collector, writer]
`;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WEAVE-ORGAN-NODE',
  title: 'Weave resolves organ:research@^1 and routes the captain package or unfinished units',
  async run(ctx) {
    const root = ctx.universeRoot;
    const graph = join(root, 'weave.yaml');
    const dir = join(root, 'organs', 'research');
    mkdirSync(dir, { recursive: true });
    writeFileSync(graph, weave);
    writeFileSync(join(root, 'recipes.yaml'), '{}');
    let starts = 0;
    let cards = 0;

    async function drive(runId: string, blocked: string[], budget?: { elan_runs_max: number; wall_min: number }) {
      const stateRoot = join(root, runId);
      let state: OrganState | null = null;
      let board = emptyBoard();
      let time = Date.parse('2026-12-11T15:00:00Z');
      const handler = createOrganUnitHandler({
        tickEveryMs: 60_000,
        deps: spec => ({
          door: {
            async open(_need, _brain, start) {
              const h = await start();
              return 'refused' in h ? h : { body: h.elan, handle: h };
            },
            release() {},
          },
          brainOf: () => ({ declared: null, grade: null, route: 'fake', family: 'fake', channel: 'native', model: 'fake:brain', skipped: [] }),
          async start(req) {
            starts++;
            const elan = req.lease;
            if (req.units.some(u => blocked.includes(u.id))) {
              return { elan, done: Promise.resolve({ verdict: 'failed' as const, reason: 'blocked', artifacts: [] }) };
            }
            const path = join(root, elan + '.md');
            writeFileSync(path, req.goal);
            return { elan, done: Promise.resolve({ verdict: 'done' as const, reason: 'written', artifacts: [{
              apiVersion: 'elanous/elan-artifact@1' as const, id: req.role + '.part', kind: 'doc' as const,
              title: req.role, path, producedBy: { elan, template: req.template, role: req.role }, version: 1, facts: {},
            }] }) };
          },
          async tick(facts, now, deps) {
            const next = await organTick(spec, state, facts, board, now, deps);
            state = next.state;
            board = next.board;
            return next;
          },
          emit() {},
          human: {
            ask(q) { cards++; return { id: 'card-' + q.node, options: q.choices.map(({ key, label }) => ({ key, label })) }; },
            answer: () => null,
          },
          markBlockedNotified(_gen, unit, decision) {
            const retry = state?.units[unit]?.retry;
            if (retry) retry.notification = decision;
          },
          aggregate: input => runAggregate({ ...input, root: stateRoot }),
          now: () => new Date(time),
          async sleep(ms) { time += ms; },
        }),
      });
      const topics = ['soil', { id: 'rain', goal: 'rainfall', kind: 'writer' }, 'sun'];
      const parent = await runGraph(graph, {
        runId, quiet: true, input: { ask: 'Research crops', context: { topics, budget } },
        deps: { root: stateRoot, inProcessHandlers: { 'organ-unit': handler } },
      });
      const call = parent.unitCalls?.[0];
      assert.equal(call?.node, 'collect');
      const output = parent.nodes.find(n => n.nodeId === call?.node)?.output;
      assert.equal(typeof output, 'string', parent.reason);
      const { outcome, result, evidence } = JSON.parse(String(output));
      ctx.recorder.event('organ.exit', { runId, outcome, path: parent.path, call, evidence });
      assert.equal(call?.unit, 'organ-unit-research');
      assert.equal(call?.childRunId, 'organ:research#g1');
      assert.equal(evidence.dissolved, true);
      return { outcome, result, evidence, exit: call?.exit, path: parent.path };
    }

    try {
      const file = join(dir, 'organ.yaml');
      await assert.rejects(drive('missing', []), /organ unit refused: organ:research@\^1 — no organ/);
      writeFileSync(file, research.split('boundary:')[0]!);
      await assert.rejects(drive('bare', []), /no boundary: block/);
      assert.equal(starts, 0);
      writeFileSync(file, research);
      const done = await drive('complete', [], { elan_runs_max: 20, wall_min: 90 });
      assert.deepEqual([done.outcome, done.exit, done.path], ['done', 'done', ['collect', 'done']]);
      assert.deepEqual(done.evidence.budget, { elanRunsMax: 12, wallMin: 90 });
      assert.deepEqual(done.evidence.unitsDone.sort(), ['rain', 'unit-1', 'unit-3']);
      assert.deepEqual(done.result.remaining, []);
      assert.equal(done.result.package.id, 'research-package');
      assert.deepEqual(done.result.package.parts.map((p: { id: string }) => p.id).sort(), ['collector.part', 'writer.part']);
      assert.equal(cards, 0);
      const partial = await drive('partial', ['rain']);
      assert.ok(cards > 0);
      assert.deepEqual([partial.outcome, partial.exit, partial.path], ['needs-human', 'needs-human', ['collect', 'needs-human']]);
      assert.deepEqual(partial.evidence.unitsLeft, ['rain']);
      assert.deepEqual(partial.result.remaining, [{ id: 'rain', goal: 'rainfall', role: 'writer' }]);
      const failed = await drive('refused', ['unit-1', 'rain', 'unit-3']);
      assert.deepEqual([failed.outcome, failed.exit, failed.path], ['failed', 'failed', ['collect', 'failed']]);
      assert.deepEqual(failed.evidence.unitsDone, []);
      const capped = await drive('capped', [], { elan_runs_max: 2, wall_min: 900 });
      assert.deepEqual(capped.evidence.budget, { elanRunsMax: 2, wallMin: 600 });
      assert.ok(capped.evidence.taskElans <= 2);
      return { ok: true };
    } catch (error) {
      return simWorldFailure(String(error));
    }
  },
}];
