import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parse, stringify } from 'yaml';
import canvas from "../../../graphs/policies/atelier-canvas.yaml";
import studio from '../../../graphs/policies/studio-mcp.yaml';
import type { GraphCapabilityRegistry } from '../../graph-runner/capabilities.js';
import { runGraph } from '../../graph-runner/runner.js';
import { appendWeaveProviders, studioWeaveRegistry, type StudioContextFor, type StudioReply } from './weave-capabilities.js';

export interface StudioCard {
  state: 'running' | 'done' | 'failed' | 'stopped';
  result?: Record<string, unknown>;
  reason?: string;
}

interface StudioRun {
  yaml: string;
  input: Record<string, unknown>;
  root: string;
  ctxFor: StudioContextFor;
  signal?: AbortSignal;
  extraProviders?: GraphCapabilityRegistry;
  onCard?: (id: string, card: StudioCard) => void;
  from?: string;
  previous?: Record<string, StudioCard>;
}

/** Restart a linear weave using only completed earlier results. Never rerun its side effects. */
export function restartStudioWeave(yaml: string, input: Record<string, unknown>, from: string,
  previous: Record<string, StudioCard>) {
  const graph = parse(yaml, { maxAliasCount: 0 });
  if (!graph || !Array.isArray(graph.nodes) || !Array.isArray(graph.edges)) throw new Error('Invalid weave');
  const nodes = new Map<string, any>(graph.nodes.map((node: any) => [node.id, node]));
  const seen = new Set<string>();
  const earlier: string[] = [];
  let current = graph.entry;
  while (current !== from) {
    if (typeof current !== 'string' || seen.has(current) || !nodes.has(current)) throw new Error('Restart step is not on the weave');
    seen.add(current);
    earlier.push(current);
    const edges = graph.edges.filter((edge: any) => edge.from === current);
    if (edges.length !== 1 || edges[0].on !== 'outcome' || typeof edges[0].map?.ok !== 'string') throw new Error('Restart requires a linear weave');
    current = edges[0].map.ok;
  }
  if (!nodes.has(from)) throw new Error('Restart step is not on the weave');
  const saved: Record<string, Record<string, unknown>> = Object.create(null);
  for (const id of earlier) {
    const card = previous[id];
    if (card?.state !== 'done' || !card.result) throw new Error('Earlier weave results are missing');
    saved[id] = card.result;
  }
  if (Object.hasOwn(input, '__weave_previous')) throw new Error('Reserved weave input');
  const rewrite = (value: unknown): unknown => {
    if (typeof value === 'string') {
      for (const id of earlier) {
        const prefix = `$${id}.result`;
        if (value === prefix || value.startsWith(prefix + '.')) return `$input.__weave_previous.${id}${value.slice(prefix.length)}`;
      }
      return value;
    }
    if (Array.isArray(value)) return value.map(rewrite);
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, rewrite(entry)]));
    return value;
  };
  graph.entry = from;
  graph.nodes = graph.nodes.filter((node: any) => !seen.has(node.id)).map(rewrite);
  graph.edges = graph.edges.filter((edge: any) => !seen.has(edge.from));
  return { yaml: stringify(graph), input: { ...input, __weave_previous: saved } };
}

export async function runStudioWeave({ yaml, input, root, ctxFor, signal, extraProviders, onCard, from, previous }: StudioRun) {
  const cards: Record<string, StudioCard> = Object.create(null);
  if (from) {
    const restart = restartStudioWeave(yaml, input, from, previous ?? {});
    yaml = restart.yaml;
    input = restart.input;
  }
  if (!yaml) return { status: 'done' as const, cards };
  const runId = randomUUID();
  const dir = join(root, studio.weave.run_folder, runId);
  await mkdir(dir, { recursive: true });
  const path = join(dir, 'graph.yaml');
  await writeFile(path, yaml, { flag: 'wx' });
  // Lifecycle carries the engine verdict, but omits results and can mask a refusal as contract exhaustion.
  const replies = new Map<string, StudioReply>();
  const observe = (id: string, reply: StudioReply) => replies.set(id, reply);
  const registry = studioWeaveRegistry(ctxFor, signal, observe);
  const capabilityProviders = extraProviders ? appendWeaveProviders(registry, extraProviders, observe) : registry;
  function publish(id: string, card: StudioCard) {
    cards[id] = card;
    onCard?.(id, card);
  }
  const { status } = await runGraph(path, {
    runId, quiet: true, routeGraphEvents: false, input, signal,
    deps: { root, capabilityProviders, nodeLifecycle({ nodeId, phase, outcome, reason }) {
      if (canvas.weave.terminal.includes(nodeId)) return;
      if (phase === 'start') {
        replies.delete(nodeId);
        publish(nodeId, { state: 'running' });
      } else if (phase === 'end' || (phase === 'leave' && cards[nodeId]?.state === 'running')) {
        const reply = replies.get(nodeId);
        if (signal?.aborted) publish(nodeId, { state: 'stopped' });
        else if (outcome === 'ok' && reply && 'result' in reply) publish(nodeId, { state: 'done', result: reply.result });
        else publish(nodeId, { state: 'failed', reason: (reply && 'error' in reply ? reply.error : reason ?? 'fail').split(/[\r\n]/)[0] });
      }
    } },
  });
  return { status, cards };
}
