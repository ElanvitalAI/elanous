import { join } from 'node:path';
import { readHandStallPolicy, type HandView } from '../../kit/hand-stall/index.js';
import { createBody, type DiagnosisRow, type RunDoctorDeps } from '../../loop-agent/bodies/run-doctor.js';
import type { AgentCard } from '../../loop-agent/card.js';
import type { WorkerWatchDeps } from '../../loop-agent/v3/worker-watch-kind.js';
import { workerKpi } from '../../worker/census.js';
import type { ElanSimEvent } from './binder.js';

export function bindRunDoctor(
  card: AgentCard, stateRoot: string, repoRoot: string,
  world: { measures: Record<string, number | null>; context: Record<string, string> },
  emit: (event: Omit<ElanSimEvent, 'tick'>) => void,
) {
  const diagnoses: DiagnosisRow[] = [];
  const policy = readHandStallPolicy(join(repoRoot, 'graphs/policies/hand-stall.yaml'));
  let mailId = 0;
  const hands = (): readonly HandView[] | null => {
    const fixture = world.context.hands;
    if (fixture === undefined) return null;
    const views = JSON.parse(fixture) as readonly HandView[] | null;
    if (views !== null && !Array.isArray(views)) throw new Error('context.hands must be a list or null');
    return views;
  };
  const recorded = (line: string) => ({ ok: true, line });
  const workerWatch: WorkerWatchDeps = {
    census: async () => ({ profiles: [], unobserved: [], assignable: [], sourceErrors: [], policy: null, kpi: workerKpi([], 0, null) }),
    doors: {
      restart: async id => { emit({ kind: 'acted', row: 'restart-worker', detail: id }); },
      stop: async id => { emit({ kind: 'acted', row: 'stop-worker', detail: id }); },
      card: async id => { emit({ kind: 'card', detail: id }); },
    },
  };
  const deps: RunDoctorDeps = {
    pipeline(now) {
      return { at: now.toISOString(), measures: world.measures };
    },
    redGates: () => [],
    greens: () => new Map(),
    failedRuns: () => [],
    hosts: () => [],
    inflight: () => false,
    diagnoses: () => diagnoses,
    writeDiagnosis(row) {
      diagnoses.push(row);
      emit({ kind: 'diagnosis', row: row.cls, detail: row.subject });
    },
    recordRunVisit: () => {},
    retries: () => [],
    retry: () => recorded('simulated pregate retry'),
    recordRetry: () => {},
    continueHand: async () => recorded('simulated hand continuation'),
    handStall: {
      policy: () => policy,
      views: async () => hands(),
      recheck: async () => ({ ok: true, why: 'synthetic pending approval' }),
      approve: async () => recorded('simulated delegated approval'),
      post: (_key, to, body) => { emit({ kind: 'card', to, detail: body }); return ++mailId; },
      record: () => {},
    },
    elan: {
      restart: async () => recorded('simulated hand restart'),
      release: () => recorded('simulated lease release'),
    },
  };
  return {
    body: createBody({ stateRoot, card }, deps),
    worldKpi: () => null,
    workerWatch,
    behaviorFacts: () => ({
      ...world.measures,
      approval_pending: hands()?.filter(view => view.status?.state === 'WAITING_APPROVAL').length ?? null,
    }),
  };
}
