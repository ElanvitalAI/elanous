import type { Database } from 'bun:sqlite';
import { registerTrigger, setTriggerStage, type TriggerDecl } from '../loops/trigger-registry.js';
import { planScheduledGraph } from './scheduled-graph-plan.js';
import { claimScheduledGraphAction } from './scheduled-graph-claim.js';
import type { ReleaseClock } from './release-graph-exec.js';

export const RELEASE_SCHEDULED_GRAPH_TRIGGER_PREFIX = 'release-scheduled-graph';

/** SESSION-OWNED-TRIGGERS: register release scheduled-graph execution as a single-clock trigger row in `graph_trigger_registry`. */
export function registerReleaseScheduledTrigger(
  db: Database,
  input: { readonly version: string; readonly owner?: string; readonly cron?: string; readonly now?: Date },
): TriggerDecl {
  const safeVersion = input.version.trim().replace(/[^A-Za-z0-9._-]+/gu, '-');
  const graphId = `${RELEASE_SCHEDULED_GRAPH_TRIGGER_PREFIX}.${safeVersion}`;
  const decl: TriggerDecl = {
    graphId,
    file: `release-loop://scheduled-graph/${safeVersion}`,
    owner: input.owner ?? 'REL',
    cron: input.cron ?? '*/5 * * * *',
    goal: { kind: 'ledger-line', path: 'release-scheduled-graph', contains: safeVersion },
    goalDeadlineMin: 15,
    maxAttempts: 1,
    backoffSec: [0],
    cutoverAfter: 0,
    staleAfterMin: 60,
  };
  registerTrigger(db, decl, { ...(input.now ? { now: input.now } : {}), update: true });
  setTriggerStage(db, graphId, 'live', input.now ?? new Date());
  return decl;
}

/** Dependency-injected compatibility adapter. Standalone scheduled-graph timers are retired in favor of `registerReleaseScheduledTrigger`. */
export async function dispatchScheduledGraph(input: {
  mode: 'live' | 'shadow'; version?: string; now: Date; hasRun: boolean;
  schedule?: { version: string; rehearsalAt?: unknown; cutAt?: unknown; publishAt?: unknown } | null;
  claimPath: string;
  red: (version: string, reason: string) => Promise<void>;
  create: (version: string, clock: ReleaseClock) => Promise<void>;
}): Promise<'none' | 'red' | 'done' | 'already-claimed'> {
  const plan = planScheduledGraph(input);
  if (plan.kind === 'none') return 'none';
  if (plan.kind === 'red') { await input.red(plan.version, plan.reason); return 'red'; }
  return claimScheduledGraphAction({ path: input.claimPath, version: plan.version, cutAt: plan.clock.cutAt, phase: 'create', run: () => input.create(plan.version, plan.clock) });
}
