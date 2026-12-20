// Run the live desk planner and guardian budget decision with an in-memory ledger and effect ports.
import { decideCapacity, planScale, type CapRow, type ScaleState } from '../../kit/gate-desk/capacity.js';
import type { Job } from '../../kit/gate-desk/index.js';
import { jobKindsPath, loadCapacityPolicy, loadJobKinds, raiseGuardianBudgetCard } from '../../kit/gate-desk/live.js';
import type { KindRunner } from '../../loop-agent/v3/kind-runners.js';
import type { ElanSimEvent } from './binder.js';

export const GATE_DESK_SCALE = 'gate-desk.scale';
const MIN_MS = 60_000; // Unit conversion.

function nonnegative(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new Error(`gate-desk world requires a nonnegative ${field}`);
  }
  return value;
}

export function bindGateDeskScale(
  repoRoot: string,
  address: string,
  facts: Readonly<Record<string, unknown>> | null,
  emit: (event: Omit<ElanSimEvent, 'tick'>) => void,
): { runners: Record<string, KindRunner>; worldKpi: () => number | null } {
  const path = jobKindsPath(repoRoot);
  const kinds = loadJobKinds(path);
  const policy = loadCapacityPolicy(path);
  const kind = typeof facts?.job_kind === 'string' ? kinds.kinds.get(facts.job_kind) : undefined;
  if (!kind?.wired || kind.room === 'requester') throw new Error('gate-desk world requires a wired job_kind with desk room');
  const queued = nonnegative(facts?.queued, 'queued');
  if (!Number.isSafeInteger(queued)) throw new Error('gate-desk world queued must be an integer');
  const room = { [kind.lane]: nonnegative(facts?.room, 'room') };
  const waitMin = facts?.completed_wait_min === undefined ? null : nonnegative(facts.completed_wait_min, 'completed_wait_min');
  const budget = facts?.guardian;
  if (budget !== undefined && (!budget || typeof budget !== 'object' || Array.isArray(budget))) {
    throw new Error('gate-desk world guardian must be a mapping');
  }
  const guardian = budget as Record<string, unknown> | undefined;
  const bindGuardian = () => {
    if (!guardian) return null;
    const host = guardian.host;
    if (typeof host !== 'string' || !host) {
      throw new Error('gate-desk world guardian requires host');
    }
    return {
      candidates: [{ host, lanes: [kind.lane], ratePerHourUsd: nonnegative(guardian.rate_usd, 'rate_usd') }],
      planCapSlots: nonnegative(guardian.plan_cap_slots, 'plan_cap_slots'),
      spend: {
        estKrw: nonnegative(guardian.spend_krw, 'spend_krw'),
        capKrw: nonnegative(guardian.cap_krw, 'cap_krw'),
        usdKrw: nonnegative(guardian.usd_krw, 'usd_krw'),
      },
    };
  };
  const guardianFacts = bindGuardian();
  let jobs: Job[] | undefined;
  let state: ScaleState = { lanes: {} };
  const rows: CapRow[] = [];
  let kpi: number | null = null;
  const scale: KindRunner = async ({ stateRoot, nowMs }) => {
    if (nowMs === undefined) throw new Error('gate-desk simulation requires a clock');
    const at = new Date(nowMs).toISOString();
    if (!jobs) {
      const base = { schema: 1, kind: kind.id, by: address, params: {}, attempt: 0, updatedAt: at };
      jobs = Array.from({ length: queued }, (_, index) => ({
        ...base, key: String(index), status: 'queued', submittedAt: at, queuedAt: at,
      }));
      if (waitMin !== null) {
        const ended = nowMs - policy.runningWindowMin * MIN_MS;
        const started = ended - policy.estDefaultMin[kind.id]! * MIN_MS;
        const submitted = new Date(started - waitMin * MIN_MS).toISOString();
        jobs.push({ ...base, key: 'history', status: 'done', submittedAt: submitted, queuedAt: submitted,
          startedAt: new Date(started).toISOString(), endedAt: new Date(ended).toISOString() });
      }
    }
    const plan = planScale({ jobs, kinds, policy, room, rows, state, nowMs, by: address });
    state = plan.state;
    rows.push(...plan.requests);
    const refusedIds = new Set<string>();
    if (guardianFacts) {
      const cards = new Map<string, Array<{ from: string; to: string; body: string }>>();
      const decision = decideCapacity({ ...guardianFacts, rows, policy, nowMs, leases: [], failures: [] }, {
        requestLease: host => {
          emit({ kind: 'acted', row: 'request-lease', detail: host });
          return host;
        },
        releaseLease: lease => emit({ kind: 'acted', row: 'release-lease', detail: lease }),
        card: (key, detail) => {
          const sent: Array<{ from: string; to: string; body: string }> = [];
          const outcome = raiseGuardianBudgetCard(stateRoot, key, detail, nowMs, (from, _mailKey, to, body) => {
            sent.push({ from, to, body });
            return 1;
          });
          if (sent.length) cards.set(outcome, sent);
          return outcome;
        },
      });
      for (const response of decision.responses) {
        if (response.decision !== 'refused') continue;
        refusedIds.add(response.requestId);
        emit({ kind: 'refused', row: response.requestKind, detail: response.why });
        const mails = response.card ? cards.get(response.card) : undefined;
        if (mails) {
          cards.delete(response.card!);
          for (const mail of mails) {
            emit({ kind: 'card', row: response.requestKind, from: mail.from, to: mail.to, detail: mail.body });
          }
        }
      }
      rows.push(...decision.rows);
    }
    for (const request of plan.requests) {
      if (refusedIds.has(request.id)) continue;
      emit({ kind: 'acted', row: request.kind, detail: `${request.lane} · 줄 ${request.reason.queued} · room ${request.reason.room} · 슬롯 ${request.slots}` });
    }
    kpi = plan.lanes.filter(lane => lane.over).length;
    return { summary: plan.lanes, text: plan.lanes.map(lane => `${lane.lane}: ${lane.action}`).join(' · ') };
  };
  return { runners: { [GATE_DESK_SCALE]: scale }, worldKpi: () => kpi };
}
