import { registerSubagentCellFanout } from './subagent-cell-fanout.js';
// SUBAGENT-SCALE-OUT graph fan-out (대표 12-04 01:09) — `subagent.fan-out@1`: one graph node fans N items out as N subagents
// through the SAME scheduler the Agent tool's overflow uses (src/worker/subagent-scale-out.ts): local while this host's ceiling
// has room, a worker host (child harness) or a Pod past it, the local queue when no host is free. The node answers once every
// child answered — one row per item, addressed by task id — and the next node fans in over `result.items` (aggregate@1 when it
// lands · any node that reads `$<node>.result.items`).
// outcome: done = every child ok · partial = some failed (their rows say why) · failed = none ok or bad input.
import { rightsOf, type MemberRights } from '../../worker/local-member.js';
import type { OrganPart } from '../../kit/elan-organ/aggregate.js';
import {
  emptyGraphCapabilityRegistry, registerGraphCapabilityContract, registerGraphCapabilityProviderDeclaration,
  type GraphCapabilityContract, type GraphCapabilityProvider, type GraphCapabilityRegistry,
} from '../capabilities.js';
import {
  createSubagentScaleOut, liveSubagentCeiling, loadSubagentScaleOutPolicy, type ChildResult, type OverflowHost,
  type LaunchAnswer, type OverflowTarget, type SubagentEnvelope, type SubagentNotification, type SubagentScaleOutPolicy,
} from '../../worker/subagent-scale-out.js';

export const SUBAGENT_FAN_OUT_CONTRACT: GraphCapabilityContract = Object.freeze({
  id: 'subagent.fan-out@1',
  input: {
    type: 'object',
    required: ['items', 'prompt'],
    properties: {
      items: { type: 'array' },
      prompt: { type: 'string' },
      description: { type: 'string' },
      subagentType: { type: 'string' },
      budgetMinutes: { type: 'number' },
    },
  },
  output: {
    type: 'object',
    required: ['items', 'delivered', 'failed'],
    properties: {
      items: { type: 'array' },
      delivered: { type: 'number' },
      failed: { type: 'number' },
      byHost: { type: 'object' },
      peakConcurrent: { type: 'number' },
    },
  },
});

export interface SubagentFanOutPorts {
  readonly runLocal: (env: SubagentEnvelope) => Promise<ChildResult>;
  readonly runRemote: (env: SubagentEnvelope, host: string, target: OverflowTarget) => Promise<ChildResult>;
  readonly hosts: () => readonly OverflowHost[] | Promise<readonly OverflowHost[]>;
  readonly localCeiling: number;
  readonly policy?: SubagentScaleOutPolicy;
  readonly now?: () => number;
  readonly onAdmission?: (envelope: SubagentEnvelope, answer: LaunchAnswer) => void;
  readonly onCompletion?: (notification: SubagentNotification) => void;
}

const itemText = (item: unknown): string => (typeof item === 'string' ? item : JSON.stringify(item));

/** Pure-ish: fan the items out and wait for every child. Hosts are read once per call (the scheduler re-reads its snapshot). */
export async function runSubagentFanOut(input: {
  readonly items: readonly unknown[];
  readonly prompt: string;
  readonly description?: string;
  readonly subagentType?: string;
  readonly budgetMinutes?: number;
  readonly runId: string;
}, ports: SubagentFanOutPorts) {
  let hostSnapshot: readonly OverflowHost[] = await ports.hosts();
  const live: Record<string, number> = {};
  const rows = new Map<string, { item: unknown; ok: boolean; output: string; ranOn: string }>();
  const so = createSubagentScaleOut({
    policy: ports.policy ?? loadSubagentScaleOutPolicy(),
    localCeiling: ports.localCeiling,
    ports: {
      runLocal: ports.runLocal,
      runRemote: async (env, host, target) => {
        live[host] = (live[host] ?? 0) + 1;
        try { return await ports.runRemote(env, host, target); } finally { live[host] = (live[host] ?? 1) - 1; }
      },
      // free slots net of this fan-out's own live children on each host
      hosts: () => hostSnapshot.map((h) => ({ ...h, freeSlots: Math.max(0, h.freeSlots - (live[h.name] ?? 0)) })),
      deliver: (n) => {
        const idx = Number(n.taskId.split(':').at(-1));
        rows.set(n.taskId, { item: input.items[idx], ok: n.ok, output: n.output, ranOn: n.ranOn });
        ports.onCompletion?.(n);
      },
      now: ports.now ?? Date.now,
    },
  });
  input.items.forEach((item, i) => {
    const envelope: SubagentEnvelope = {
      taskId: `${input.runId}:${i}`,
      description: input.description ? `${input.description} · ${i + 1}/${input.items.length}` : `fan-out ${i + 1}/${input.items.length}`,
      prompt: input.prompt.includes('{item}') ? input.prompt.split('{item}').join(itemText(item)) : `${input.prompt}\n\n${itemText(item)}`,
      subagentType: input.subagentType ?? 'general-purpose',
      depth: 0,
      ...(input.budgetMinutes !== undefined ? { budgetMinutes: input.budgetMinutes } : {}),
    };
    const answer = so.launch(envelope);
    ports.onAdmission?.(envelope, answer);
  });
  await so.idle();
  hostSnapshot = [];
  const s = so.snapshot();
  const items = input.items.map((_, i) => ({ taskId: `${input.runId}:${i}`, ...rows.get(`${input.runId}:${i}`)! }));
  return { items, delivered: s.delivered, failed: s.failed, byHost: s.byHost, peakConcurrent: s.peakConcurrent };
}

/** Fan-in through aggregate@1 (graphs/units/aggregate.yaml · kit/elan-organ/aggregate.ts): each fan-out row is one part —
 *  part = task id · units = [the item] · outcome done/failed · evidence = the child's answer — so a captain graph runs the same
 *  merge ⊕ checks (all-parts-done · units-covered) over a subagent fan-out as over an organ's Elans. */
export function fanOutRowsAsOrganParts(rows: readonly { readonly taskId: string; readonly item: unknown; readonly ok: boolean; readonly output: string }[]): OrganPart[] {
  return rows.map((r) => ({ part: r.taskId, units: [itemText(r.item)], outcome: r.ok ? 'done' : 'failed', files: [], base: null, evidence: [r.output] }));
}

export function createSubagentFanOutProvider(ports: (rights: MemberRights) => SubagentFanOutPorts | Promise<SubagentFanOutPorts>): GraphCapabilityProvider {
  return async (context) => {
    const raw = (context.nodeInput ?? context.input ?? {}) as Record<string, unknown>;
    const items = Array.isArray(raw.items) ? raw.items : null;
    const prompt = typeof raw.prompt === 'string' ? raw.prompt.trim() : '';
    if (!items || items.length === 0 || !prompt) return { ok: false, outcome: 'failed', error: 'subagent.fan-out@1 needs a non-empty items array and a prompt' };
    const result = await runSubagentFanOut({
      items, prompt, runId: `${context.runId}:${context.nodeId}`,
      ...(typeof raw.description === 'string' ? { description: raw.description } : {}),
      ...(typeof raw.subagentType === 'string' ? { subagentType: raw.subagentType } : {}),
      ...(typeof raw.budgetMinutes === 'number' ? { budgetMinutes: raw.budgetMinutes } : {}),
    }, await ports(rightsOf(context.ourRun)));
    const outcome = result.failed === 0 ? 'done' : result.delivered > 0 ? 'partial' : 'failed';
    return { ok: outcome !== 'failed', outcome, result, evidence: { delivered: result.delivered, failed: result.failed, byHost: result.byHost } };
  };
}

/** The live ports: an in-process awaited subagent locally (the Agent tool's own path) · the bound overflow port remotely. */
export async function liveSubagentFanOutPorts(rights: MemberRights = 'look'): Promise<SubagentFanOutPorts> {
  const { runLocalMember } = await import('../../worker/local-member.js');
  const { activeSubagentOverflow } = await import('../../worker/subagent-overflow.js');
  const port = rights === 'ours' ? activeSubagentOverflow() : null;   // the work of a graph that is not ours stays here
  return {
    localCeiling: liveSubagentCeiling().ceiling,
    runLocal: async (env) => {
      return runLocalMember(env, rights);
    },
    runRemote: (env, host, target) => (port ? port.runRemote(env, host, target) : Promise.reject(new Error('no overflow port bound'))),
    hosts: () => (port ? port.hosts() : []),
  };
}

export function createSubagentFanOutRegistry(ports: (rights: MemberRights) => SubagentFanOutPorts | Promise<SubagentFanOutPorts> = liveSubagentFanOutPorts): GraphCapabilityRegistry {
  let registry = registerSubagentCellFanout(emptyGraphCapabilityRegistry());
  registry = registerGraphCapabilityContract(registry, SUBAGENT_FAN_OUT_CONTRACT);
  return registerGraphCapabilityProviderDeclaration(registry, {
    id: 'subagent-fan-out',
    provides: [SUBAGENT_FAN_OUT_CONTRACT.id],
    tier: 'free',
    invoke: createSubagentFanOutProvider(ports),
  });
}
