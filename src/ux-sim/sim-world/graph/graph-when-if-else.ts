// GRAPH-WHEN-IF-ELSE — sim scene for GRAPH-WHEN-EVAL: a node with `{when: score >= 50, to: yes}` ⊕ default `{to: no}`.
//   engine graph  = the real runGraph on a YAML graph in this scenario's test universe (cmd node output · declared contract)
//   engine legacy = the production edge selector through the graph-engine-sim device (no executor)
// Seeds 1–5 each derive one score; the expected branch is the literal threshold oracle below, not product code.
//   eln --test sim world run graph --seed 1 --engine both --only GRAPH-WHEN-IF-ELSE
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runGraph } from '../../../graph-runner/runner.js';
import { parseGraphTemplateYaml } from '../../../self-implement/graph-yaml.js';
import { simGraphEngineSelection } from '../../graph-engine-sim.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const SEEDS = [1, 2, 3, 4, 5] as const;
/** Deterministic per-seed score: seeds 1–5 → 37 · 74 · 11 · 48 · 85 (both branches covered). */
const scoreOf = (seed: number): number => (seed * 37) % 100;
/** Independent oracle: the literal threshold of the declared condition. */
const expectedBranch = (score: number): 'yes' | 'no' => (score >= 50 ? 'yes' : 'no');

const GRAPH_YAML = [
  'graph_id: when-if-else', 'version: 1', 'entry_node: decide', 'terminal_nodes: [done, failed]', 'nodes:',
  '  - { node_id: decide, kind: agent, recipe: "cmd:decide", max_visits: 1, contract: { inputs: [], tools: none, outputs: [score] } }',
  '  - { node_id: yes, kind: agent, recipe: "cmd:yes", max_visits: 1 }',
  '  - { node_id: no, kind: agent, recipe: "cmd:no", max_visits: 1 }',
  '  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }',
  '  - { node_id: failed, kind: gate, recipe: none, max_visits: 1 }',
  'edges:',
  '  - { from: decide, to: yes, when: "score >= 50" }',
  '  - { from: decide, to: no }',
  '  - { from: yes, to: done }',
  '  - { from: no, to: done }', '',
].join('\n');

// Node ids passed as identifiers, not object-literal properties (PLUGIN-ONLY-RATCHET identity-field rule · same as schedule-devices.ts).
const DECIDE_NODE = 'decide';

const fail = (diff: string, reason: string): SimWorldScenarioOutcome => ({ ok: false, diff, reason });

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GRAPH-WHEN-IF-ELSE',
    title: 'if/else by edge `when`: true → when edge, false → unconditional default (seeds 1–5 · runGraph and the selector device)',
    async run(ctx) {
      const rows: unknown[] = [];
      const parsed = parseGraphTemplateYaml(GRAPH_YAML, 'when-if-else.yaml');
      if (!parsed.template || parsed.errors.length) return fail('graph-unparsed', parsed.errors.map((issue) => issue.message).join(' · '));
      for (const seed of SEEDS) {
        const score = scoreOf(seed);
        const want = expectedBranch(score);
        let got: string | undefined;
        if (ctx.engine === 'graph') {
          const root = join(ctx.universeRoot, `seed-${seed}`);
          mkdirSync(root, { recursive: true });
          writeFileSync(join(root, 'recipes.yaml'), 'decide:\n  command: decide\nyes:\n  command: yes-branch\nno:\n  command: no-branch\n');
          const graphPath = join(root, 'graph.yaml');
          writeFileSync(graphPath, GRAPH_YAML);
          const calls: string[] = [];
          const run = await runGraph(graphPath, { quiet: true, deps: { root, runBash: async (command) => {
            calls.push(command);
            return { stdout: command === 'decide' ? JSON.stringify({ score }) : '', stderr: '', exitCode: 0 };
          } } });
          if (run.status !== 'done') return fail('run-not-done', `seed ${seed}: status ${run.status} · ${run.reason ?? ''}`);
          const wantPath = ['decide', want, 'done'];
          if (JSON.stringify(run.path) !== JSON.stringify(wantPath)) return fail('wrong-branch', `seed ${seed} score ${score}: path ${run.path.join('>')} ≠ ${wantPath.join('>')}`);
          if (calls.join(',') !== `decide,${want}-branch`) return fail('wrong-effects', `seed ${seed}: calls ${calls.join(',')}`);
          got = run.path[1];
        } else {
          const observation = simGraphEngineSelection({ graph: parsed.template, exit: { nodeId: DECIDE_NODE, outcome: 'success' }, state: { score } });
          got = observation.to;
          const wantVia = want === 'yes' ? 'when' : 'default';
          if (observation.via !== wantVia) return fail('wrong-via', `seed ${seed} score ${score}: via ${observation.via} ≠ ${wantVia}`);
        }
        if (got !== want) return fail('wrong-branch', `seed ${seed} score ${score}: ${got ?? '(none)'} ≠ ${want}`);
        rows.push({ seed, score, to: got });
      }
      ctx.recorder.event('graph-when:if-else', { engine: ctx.engine, rows });
      return { ok: true };
    },
  },
];
