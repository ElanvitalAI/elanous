// A split is a durable claim. Only its creator dispatches it, after runOrganTick releases
// the shared hand board. A concurrent trigger cannot adopt an already running slot.
import { defaultProductionInProcessHandlers } from '../../graph-runner/in-process-registry.js';
import { shippedVerbCatalog } from '../../graph-runner/verb-catalog.js';
import { runOrganWork, type OrganWorkInput, type OrganWorkResult } from './graph.js';
import { runOrganTick } from './store.js';
import type { OrganSpec } from './spec.js';
import type { OrganFacts, OrganTickResult } from './tick.js';

export async function triggerOrganWork(
  spec: OrganSpec, root: string, facts: Pick<OrganFacts, 'pending' | 'members' | 'hands' | 'unreadable'>,
  now: Date, ports: Pick<OrganWorkInput, 'runBash' | 'now'> = {},
): Promise<OrganTickResult> {
  if (spec.level !== 'live') throw new Error('Work requires a live organ');
  const { pending, members, hands, unreadable } = facts;
  const observation = { pending, members, hands, unreadable };
  let tick = await runOrganTick(spec, root, observation, now, { triggerWork: true });
  const catalog = shippedVerbCatalog().catalog;
  const handlers = defaultProductionInProcessHandlers();
  const supervisor = spec.members.find(m => m.kind === 'resident' && m.agent === spec.supervisor.ref);
  const supervisorUp = !!supervisor && members[supervisor.role] === 'up';
  const moves = [...tick.moves];
  while (tick.state.phase === 'active') {
    const claims = tick.moves.filter(m => m.kind === 'split' || m.kind === 'resplit');
    const workResults: Record<string, OrganWorkResult> = {};
    for (const claim of claims) {
      const slot = tick.state.slots.find(s => s.id === claim.slot && s.status === 'running');
      if (!slot) continue;
      const runId = `organ-${spec.id}-g${tick.state.generation}-${slot.id}`;
      try {
        workResults[slot.id] = await runOrganWork({
          spec, root, runId, catalog, handlers, supervisorUp, runBash: ports.runBash, now: ports.now,
          input: { ask: spec.goal, context: { organ: spec.id, slot: slot.id, units: slot.units, source: spec.form.source } },
          classify: handlers['classify-failure']!,
          // A retry is authorized only by the graph's bounded supervisor edit.
          recover: async ctx => ({ ok: true, outcome: 'ok', result: { retry: ctx.nodeId } }),
        });
      } catch {
        // An uncertain effect must not be retried as a fresh split.
        workResults[slot.id] = {
          runId, status: 'failed', outcome: 'needs-human', path: [], verbsDone: [], edits: [],
          supervisor: { declared: spec.supervisor.ref, acting: supervisorUp ? spec.supervisor.ref : 'captain', fallback: null },
          blockedWhy: `Inspect graph ledger ${runId} before retrying`,
        };
      }
    }
    if (!Object.keys(workResults).length) break;
    tick = await runOrganTick(spec, root, { ...observation, workResults }, ports.now?.() ?? new Date(), {}, tick.state.generation, 'active');
    moves.push(...tick.moves);
  }
  return { ...tick, moves };
}
