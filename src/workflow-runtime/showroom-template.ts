// SHOWROOM-AS-TEMPLATE (0.4.9 P2) — Multi-model showroom consensus lowered to the declarative
// template plugin (`plugins/showroom-template/template.yaml`):
//   gate(fanout) -> branches(model prompt lanes) -> join -> cap:llm-judge / vote
// Zero new graph or workflow kinds; zero runtime execution path through nodes/showroom.ts.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import type { GraphEdgeSpec, GraphNodeSpec, GraphTemplateSpec } from '../self-implement/graph-yaml.js';
import type {
  NodeExecContext,
  NodeOutput,
  ShowroomAggregator,
  ShowroomLaneSpecNode,
  ShowroomNode,
  WorkflowDeps,
} from './types.js';
import { interpolate } from './variables.js';

export const SHOWROOM_TEMPLATE_YAML_PATH = join(import.meta.dir, '../../plugins/showroom-template/template.yaml');

/** Only pre-existing core graph kinds are used by the lowered showroom template (0 new kinds). */
export const SHOWROOM_TEMPLATE_ALLOWED_NODE_KINDS = ['gate', 'agent'] as const;

export interface ShowroomLaneRun {
  role: ShowroomLaneSpecNode['role'];
  model: string;
  text: string;
}

export type ShowroomConsensus =
  | 'unanimous'
  | 'majority'
  | 'split'
  | 'first'
  | 'escalate';

export interface ShowroomNodeOutput {
  aggregator: ShowroomAggregator;
  result: string;
  consensus: ShowroomConsensus;
  lanes: ShowroomLaneRun[];
  /** Free-form aggregator notes (e.g. vote tally · escalate reason). */
  notes?: string;
}

export interface ShowroomTemplateManifest {
  readonly schema: 1;
  readonly id: string;
  readonly name: string;
  readonly version: string;
  readonly entry: string;
  readonly coreKindsOnly: readonly string[];
  readonly aggregators: readonly ShowroomAggregator[];
  readonly nodes: readonly GraphNodeSpec[];
  readonly edges: readonly GraphEdgeSpec[];
}

export interface LoweredShowroomTemplate {
  readonly templateId: string;
  readonly mode: 'parallel' | 'sequential';
  readonly aggregator: ShowroomAggregator;
  readonly laneNodeIds: readonly string[];
  readonly joinNodeId: string;
  readonly judgeNodeId: string;
  readonly judgeRecipe: 'cap:llm-judge';
  readonly graph: GraphTemplateSpec;
}

export interface ShowroomJudgeInput {
  readonly aggregator: ShowroomAggregator;
  readonly lanes: readonly ShowroomLaneRun[];
  readonly voteProposal: { readonly result: string; readonly consensus: ShowroomConsensus; readonly notes?: string };
}

export interface ShowroomTemplateExecOptions {
  /** Optional `cap:llm-judge` hook invoked after the join barrier to adjudicate or confirm the vote proposal. */
  readonly llmJudge?: (input: ShowroomJudgeInput) => Promise<{ readonly result: string; readonly consensus: ShowroomConsensus; readonly notes?: string }>;
}

/** Load and validate the canonical showroom consensus template YAML plugin. */
export function loadShowroomTemplateManifest(path = SHOWROOM_TEMPLATE_YAML_PATH): ShowroomTemplateManifest {
  const parsed = parseYaml(readFileSync(path, 'utf8')) as Partial<ShowroomTemplateManifest> | null;
  if (!parsed || parsed.schema !== 1 || parsed.id !== 'showroom-consensus'
    || !Array.isArray(parsed.nodes) || !Array.isArray(parsed.edges)) {
    throw new Error(`invalid showroom template manifest: ${path}`);
  }
  return parsed as ShowroomTemplateManifest;
}

/**
 * Lower a ShowroomNode into a core GraphTemplateSpec:
 *   - parallel:   gate(fanout) --branches--> [prompt lane agents] --join--> gate(join) --> agent(cap:llm-judge) --> done
 *   - sequential: lane_0 --> lane_1 --> ... --> gate(join) --> agent(cap:llm-judge) --> done
 * Uses ONLY pre-existing GraphNodeSpec kinds (`gate`, `agent`) and `cap:llm-judge` — 0 new kinds.
 */
export function lowerShowroomToTemplateGraph(node: ShowroomNode): LoweredShowroomTemplate {
  const mode = node.showroom.mode ?? 'parallel';
  const fanoutId = `${node.id}__fanout`;
  const joinId = `${node.id}__join`;
  const judgeId = `${node.id}__judge`;
  const laneNodeIds = node.showroom.lanes.map((lane, idx) => `${node.id}__lane_${idx}_${lane.role}`);

  const nodes: GraphNodeSpec[] = [];
  const edges: GraphEdgeSpec[] = [];

  if (mode === 'parallel') {
    nodes.push({ nodeId: fanoutId, kind: 'gate', recipe: 'none', maxVisits: 1 });
  }

  for (let i = 0; i < node.showroom.lanes.length; i++) {
    nodes.push({
      nodeId: laneNodeIds[i]!,
      kind: 'agent',
      recipe: 'prompt:model-lane',
      maxVisits: 1,
    });
  }

  nodes.push({ nodeId: joinId, kind: 'gate', recipe: 'none', maxVisits: 1 });
  nodes.push({ nodeId: judgeId, kind: 'agent', recipe: 'cap:llm-judge', maxVisits: 1 });

  if (mode === 'parallel') {
    edges.push({
      from: fanoutId,
      on: 'outcome',
      branches: { ok: [...laneNodeIds] },
      join: joinId,
    });
  } else {
    for (let i = 0; i < laneNodeIds.length; i++) {
      const nextId = i + 1 < laneNodeIds.length ? laneNodeIds[i + 1]! : joinId;
      edges.push({
        from: laneNodeIds[i]!,
        on: 'outcome',
        map: { ok: nextId, fail: 'failed' },
      });
    }
  }

  edges.push({
    from: joinId,
    on: 'outcome',
    map: { ok: judgeId, fail: 'failed' },
  });
  edges.push({
    from: judgeId,
    on: 'outcome',
    map: { ok: 'done', fail: 'failed' },
  });

  const entryNode = mode === 'parallel' ? fanoutId : (laneNodeIds[0] ?? joinId);
  const graph: GraphTemplateSpec = {
    graphId: `showroom-template:${node.id}`,
    version: 1,
    entryNode,
    terminalNodes: ['done', 'failed'],
    nodes,
    edges,
  };

  return {
    templateId: 'showroom-consensus',
    mode,
    aggregator: node.showroom.aggregator,
    laneNodeIds,
    joinNodeId: joinId,
    judgeNodeId: judgeId,
    judgeRecipe: 'cap:llm-judge',
    graph,
  };
}

function normalizeForVote(s: string): string {
  return s.trim().toLowerCase().replace(/\s+/gu, ' ');
}

/** Pure consensus voting step executed inside the template's `cap:llm-judge` / vote stage. */
export function aggregateShowroomVotes(
  aggregator: ShowroomAggregator,
  lanes: ShowroomLaneRun[],
): { result: string; consensus: ShowroomConsensus; notes?: string } {
  if (lanes.length === 0) {
    return { result: '', consensus: 'split', notes: 'no-lanes' };
  }
  const first = lanes[0]!;
  if (aggregator === 'first-finalize') {
    return { result: first.text, consensus: 'first' };
  }

  const tally = new Map<string, { count: number; canonical: string }>();
  for (const l of lanes) {
    const key = normalizeForVote(l.text);
    const entry = tally.get(key);
    if (entry) entry.count += 1;
    else tally.set(key, { count: 1, canonical: l.text });
  }
  const tallyEntries = Array.from(tally.values()).sort((a, b) => b.count - a.count);
  const top = tallyEntries[0]!;
  const unanimous = top.count === lanes.length;

  if (aggregator === 'unanimous-or-escalate') {
    return unanimous
      ? { result: top.canonical, consensus: 'unanimous' }
      : { result: '', consensus: 'escalate', notes: `split-${lanes.length}-way` };
  }

  if (aggregator === 'majority') {
    if (top.count * 2 > lanes.length) {
      return {
        result: top.canonical,
        consensus: unanimous ? 'unanimous' : 'majority',
        notes: `vote ${top.count}/${lanes.length}`,
      };
    }
    return { result: first.text, consensus: 'split', notes: 'no-majority-fallback-first' };
  }

  const reasoning = lanes.map((l) => `- ${l.role}/${l.model}: ${l.text}`).join('\n');
  if (top.count * 2 > lanes.length) {
    return {
      result: `${top.canonical}\n\n---\nReasoning:\n${reasoning}`,
      consensus: unanimous ? 'unanimous' : 'majority',
      notes: `vote ${top.count}/${lanes.length}`,
    };
  }
  return {
    result: `${first.text}\n\n---\nReasoning:\n${reasoning}`,
    consensus: 'split',
    notes: 'no-majority-fallback-first',
  };
}

/**
 * Execute a ShowroomNode through the declarative template (`branches(model prompt) -> join -> cap:llm-judge/vote`).
 * Replaces the hardcoded `nodes/showroom.ts` executor path.
 */
export async function executeShowroomTemplate(
  node: ShowroomNode,
  ctx: NodeExecContext,
  deps: WorkflowDeps,
  options: ShowroomTemplateExecOptions = {},
): Promise<NodeOutput> {
  const startedAt = Date.now();
  const lowered = lowerShowroomToTemplateGraph(node);
  const laneSpecs = node.showroom.lanes;

  const runBranch = async (lane: ShowroomLaneSpecNode): Promise<ShowroomLaneRun> => {
    const interpolated = interpolate(lane.prompt, {
      arguments: ctx.arguments,
      artifactsDir: ctx.artifactsDir,
      outputs: ctx.outputs,
    });
    const text = await deps.callLLM({
      prompt: interpolated.text,
      model: lane.model,
      ...(ctx.resolvedProvider !== undefined ? { provider: ctx.resolvedProvider } : {}),
      ...(ctx.signal !== undefined ? { signal: ctx.signal } : {}),
    });
    return { role: lane.role, model: lane.model, text };
  };

  try {
    // Stage 1: Execute lowered branches (parallel fan-out or sequential chain) up to join barrier.
    const joinedRuns: ShowroomLaneRun[] = [];
    if (lowered.mode === 'sequential') {
      for (const ls of laneSpecs) joinedRuns.push(await runBranch(ls));
    } else {
      const results = await Promise.all(laneSpecs.map(runBranch));
      joinedRuns.push(...results);
    }

    // Stage 2: Execute join -> cap:llm-judge / vote stage.
    const voteProposal = aggregateShowroomVotes(lowered.aggregator, joinedRuns);
    const judged = options.llmJudge
      ? await options.llmJudge({ aggregator: lowered.aggregator, lanes: joinedRuns, voteProposal })
      : voteProposal;

    const output: ShowroomNodeOutput = {
      aggregator: lowered.aggregator,
      result: judged.result,
      consensus: judged.consensus,
      lanes: joinedRuns,
      ...(judged.notes ? { notes: judged.notes } : {}),
    };
    return { ok: true, output, durationMs: Date.now() - startedAt };
  } catch (err) {
    return {
      ok: false,
      output: '',
      error: err instanceof Error ? err.message : String(err),
      durationMs: Date.now() - startedAt,
    };
  }
}
