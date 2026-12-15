import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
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
}

export async function runStudioWeave({ yaml, input, root, ctxFor, signal, extraProviders, onCard }: StudioRun) {
  const cards: Record<string, StudioCard> = Object.create(null);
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
