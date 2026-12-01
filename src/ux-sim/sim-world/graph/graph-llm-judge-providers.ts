// JEV-AS-LLM-JUDGE-PROVIDER — sim scene: one name (cap:llm-judge), two providers (Jev · Solar), selected per node by `provider`.
//   engine graph  = the real runGraph on a YAML graph in this scenario's test universe (cap:llm-judge node → judged/handoff edges)
//   engine legacy = the same provider through dispatchGraphCapability (no runner)
// Each seed runs the SAME judgment scene through provider=jev and provider=solar, once answering and once failing. The fake
// transports stand in for the two services (test universe · no network · no key); the expected verdicts are the literal oracle
// table below, not product code. A failing provider hands off and never silently calls the other one.
//   eln --test sim world run graph --seed 1 --engine both --only GRAPH-LLM-JUDGE-PROVIDERS
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { dispatchGraphCapability } from '../../../graph-runner/capabilities.js';
import { createLlmJudgeProvider } from '../../../graph-runner/capability-providers/llm-judge.js';
import { runGraph } from '../../../graph-runner/runner.js';
import type { DecideWireContract, SharedUpstageTransport } from '../../../../plugins/upstage-solar-decide/plugin.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const SEEDS = [1, 2, 3, 4, 5] as const;
const PROVIDERS = ['jev', 'solar'] as const;
type Provider = typeof PROVIDERS[number];
const CHOICES = ['review', 'continue'] as const;

/** What each fake service answers for a seed (the stub's script — Jev gives probabilities, Solar gives choice + probability). */
const JEV_REVIEW_P: Record<number, number> = { 1: 0.9, 2: 0.2, 3: 0.7, 4: 0.35, 5: 0.6 };
const SOLAR_ANSWER: Record<number, { choice: string; probability: number }> = {
  1: { choice: 'continue', probability: 0.8 }, 2: { choice: 'review', probability: 0.65 }, 3: { choice: 'review', probability: 0.9 },
  4: { choice: 'continue', probability: 0.55 }, 5: { choice: 'continue', probability: 0.7 },
};
/** Independent oracle: the verdict each provider must surface per seed (hand-written, not computed by product code). */
const EXPECTED: Record<Provider, Record<number, { choice: string; probability: number }>> = {
  jev: { 1: { choice: 'review', probability: 0.9 }, 2: { choice: 'continue', probability: 0.8 }, 3: { choice: 'review', probability: 0.7 },
    4: { choice: 'continue', probability: 0.65 }, 5: { choice: 'review', probability: 0.6 } },
  solar: { 1: { choice: 'continue', probability: 0.8 }, 2: { choice: 'review', probability: 0.65 }, 3: { choice: 'review', probability: 0.9 },
    4: { choice: 'continue', probability: 0.55 }, 5: { choice: 'continue', probability: 0.7 } },
};

const scene = (seed: number) => ({
  state: { approval: 'pending', seed }, question: 'Next branch for this change?', choices: [...CHOICES], enableBeta: true, consentToSend: true,
});

const GRAPH_YAML = (input: unknown) => [
  'graph_id: llm-judge-providers', 'version: 1', 'entry_node: judge', 'terminal_nodes: [done, failed]', 'nodes:',
  `  - { node_id: judge, kind: capability, recipe: "cap:llm-judge", max_visits: 1, input: ${JSON.stringify(input)} }`,
  '  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }',
  '  - { node_id: failed, kind: gate, recipe: none, max_visits: 1 }',
  'edges:',
  '  - { from: judge, on: outcome, map: { judged: done, handoff: failed } }', '',
].join('\n');

interface Call { provider: Provider; question: string; choices: readonly string[] }

/** The two fake services for one run: records every call (provider-call evidence), fails on demand. */
function rig(seed: number, failing: Provider | null) {
  const calls: Call[] = [];
  const wire: DecideWireContract = { kind: 'fixture', evidence: 'sim-world fixture (test universe only)', encode: v => v, decode: v => v };
  const transport: SharedUpstageTransport = {
    universe: 'test',
    hasCredential: async () => true,
    postJson: async (_path, body) => {
      const b = body as { question: string; choices: string[] };
      calls.push({ provider: 'solar', question: b.question, choices: b.choices });
      if (failing === 'solar') throw new Error('sim: solar down');
      return SOLAR_ANSWER[seed];
    },
  };
  const provider = createLlmJudgeProvider({
    jevSite: 'llm-judge',
    jev: {
      log: () => {}, logUsage: () => {},
      transport: async request => {
        const q = (request as unknown as { questions: { judgment: { instructions: string; criteria: Record<string, unknown> } } }).questions.judgment;
        calls.push({ provider: 'jev', question: q.instructions, choices: Object.keys(q.criteria) });
        if (failing === 'jev') throw new Error('sim: jev down');
        const p = JEV_REVIEW_P[seed]!;
        return { model: 'sim-jev', answers: { judgment: { type: 'choice', probabilities: { review: p, continue: Math.round((1 - p) * 100) / 100 } } } } as never;
      },
    },
    solar: { transport, wire },
  });
  return { calls, provider };
}

// Graph and node ids passed as identifiers, not object-literal properties (PLUGIN-ONLY-RATCHET identity-field rule · same as graph-when-if-else.ts).
const GRAPH_ID = 'llm-judge-providers';
const JUDGE_NODE = 'judge';

const fail = (diff: string, reason: string): SimWorldScenarioOutcome => ({ ok: false, diff, reason });

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GRAPH-LLM-JUDGE-PROVIDERS',
    title: 'cap:llm-judge — provider=jev and provider=solar each judge the same scene; a failing provider hands off alone (seeds 1–5 · both engines)',
    async run(ctx) {
      const rows: unknown[] = [];
      for (const seed of SEEDS) for (const selected of PROVIDERS) for (const failing of [false, true]) {
        const input = { ...scene(seed), provider: selected };
        const f = rig(seed, failing ? selected : null);
        let outcome: string | undefined;
        let output: string;
        let terminal: string | undefined;
        if (ctx.engine === 'graph') {
          const root = join(ctx.universeRoot, `seed-${seed}-${selected}-${failing ? 'fail' : 'ok'}`);
          mkdirSync(root, { recursive: true });
          writeFileSync(join(root, 'recipes.yaml'), '{}\n');
          const graphPath = join(root, 'graph.yaml');
          writeFileSync(graphPath, GRAPH_YAML(input));
          const run = await runGraph(graphPath, { input: {}, quiet: true, deps: { root: join(root, 'state'), capabilityProviders: { 'llm-judge': f.provider } } });
          const judge = run.nodes.find(node => node.nodeId === JUDGE_NODE);
          output = String(judge?.output ?? '');
          terminal = run.path[run.path.length - 1];
          outcome = terminal === 'done' ? 'judged' : terminal === 'failed' ? 'handoff' : undefined;
        } else {
          const res = await dispatchGraphCapability('llm-judge', { graphId: GRAPH_ID, runId: `sim-${seed}`, nodeId: JUDGE_NODE, outputs: {}, input },
            { 'llm-judge': f.provider });
          outcome = res.outcome;
          output = JSON.stringify(res);
        }
        const tag = `seed ${seed} provider=${selected}${failing ? ' failing' : ''}`;
        // Provider-call evidence: exactly the selected service was called, once, with the scene's question and choices.
        if (f.calls.length !== 1 || f.calls[0]!.provider !== selected) return fail('wrong-provider-called', `${tag}: calls ${JSON.stringify(f.calls.map(c => c.provider))}`);
        if (f.calls[0]!.question !== input.question || JSON.stringify(f.calls[0]!.choices) !== JSON.stringify(CHOICES)) return fail('scene-not-forwarded', `${tag}: ${JSON.stringify(f.calls[0])}`);
        if (failing) {
          if (outcome !== 'handoff' || !output.includes('request-failed')) return fail('failure-not-handed-off', `${tag}: ${outcome} · ${output}`);
          if (ctx.engine === 'graph' && terminal !== 'failed') return fail('wrong-terminal', `${tag}: ${terminal}`);
          rows.push({ seed, provider: selected, failing, outcome, calls: f.calls.map(c => c.provider) });
          continue;
        }
        const want = EXPECTED[selected][seed]!;
        if (outcome !== 'judged') return fail('not-judged', `${tag}: ${outcome} · ${output}`);
        if (!new RegExp(`"provider"\\s*:\\s*"${selected}"`).test(output)) return fail('provider-not-reported', `${tag}: ${output}`);
        if (!output.includes(want.choice) || !output.includes(String(want.probability))) return fail('wrong-verdict', `${tag}: ${output} ≠ ${JSON.stringify(want)}`);
        if (ctx.engine === 'graph' && terminal !== 'done') return fail('wrong-terminal', `${tag}: ${terminal}`);
        rows.push({ seed, provider: selected, failing, outcome, choice: want.choice, probability: want.probability, calls: f.calls.map(c => c.provider) });
      }
      // Default door (no injected provider): explicit Solar without the host-owned transport fails closed — no network, no Jev.
      const closed = await dispatchGraphCapability('llm-judge', { graphId: GRAPH_ID, runId: 'sim-default', nodeId: JUDGE_NODE, outputs: {},
        input: { ...scene(1), provider: 'solar' } }, {});
      if (closed.outcome !== 'handoff' || closed.error !== 'shared-transport-pending') return fail('default-solar-not-closed', JSON.stringify(closed));
      rows.push({ default: 'solar', outcome: closed.outcome, error: closed.error });
      ctx.recorder.event('graph-llm-judge:providers', { engine: ctx.engine, rows });
      return { ok: true };
    },
  },
];
