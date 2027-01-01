// LAND-REPAIR-51700-REST-REMAINING product path: goal-post → recruitment → organ → Rx → swarm memory.
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { appendGenesisRequest, genesisRequestRow, loadActorResolvePolicy, resolveActor, type ElanCaps } from './index.js';
import { recruitGoalPosts } from './goal-post.js';
import type { SignalRow } from '../signal-receptors/index.js';
import { appendRx, loadElanLedgerPolicy, readRx, rxRow, sweepRxFile } from '../elan-ledger/index.js';
import { runOrganTick } from '../elan-organ/store.js';
import { parseOrganSpec, withVerbCalls, type OrganFacts, type OrganSpec } from '../elan-organ/index.js';
import { shippedVerbCatalog } from '../../graph-runner/verb-catalog.js';

const ORGAN_YAML = `
apiVersion: elanous/elan-organ@1
id: land-repair-51700-remaining
title: Signal-ledger goal-post repair
goal: move the goal-post KPI through Rx work
level: shadow
priority: $policies.priority
deadline: $policies.deadline
dissolve_on: [kpi_met, deadline]
members:
  - { role: convener, kind: resident, agent: captain, duty: captain }
  - { role: repairer, kind: task, template: land-repair-task, isolation: none, max: $policies.max, duty: move KPI through Rx }
form: { source: signal-ledger, units_at_least: $policies.units, window_min: $policies.window }
dissolve: { when_all_done: true, on_budget_exhausted: true, idle_min: $policies.idle }
budget: { elan_runs_max: $policies.runs, wall_min: $policies.wall }
members_fresh_min: $policies.fresh
captain: { order: [convener, repairer] }
verbs: [{ verb: verify }]
signals: { topics: [organ.formed, organ.dissolved], subscribers: [convener, repairer] }
supervisor: { ref: captain, arg: { max_edits: $policies.edits, allowed_kinds: [agent], authority: [repair] } }
contract:
  kpis: [{ name: signal_kpi, at_most: $policies.zero }]
  organs: { signal_kpi: [verify, remember] }
policies: { priority: 1, max: 2, units: 1, window: 60, idle: 60, runs: 4, wall: 60, fresh: 30, zero: 0, edits: 1 }
`;

function goalFromSignal(change: string): { roles: string[]; kpi: string; deadline: Date } {
  const m = /roles=([^;]+);\s*kpi=([^;]+);\s*deadline=([^;\s]+)$/u.exec(change);
  if (!m) throw new Error(`goal-post signal malformed: ${change}`);
  return { roles: m[1]!.split(',').map(x => x.trim()), kpi: m[2]!.trim(), deadline: new Date(m[3]!) };
}

export interface RemainingObserved {
  readonly roles: readonly (string | null)[];
  readonly gap: string | null;
  readonly gapRoutes: readonly string[];
  readonly gapWritten: boolean;
  readonly gapDuplicate: boolean;
  readonly organ: { readonly captain: string | null; readonly kpi: string; readonly deadline: string; readonly dissolve_on: readonly string[] };
  readonly rxOnly: boolean;
  readonly rxRows: number;
  readonly dissolved: boolean;
  readonly memoryRows: number;
  readonly lesson: Record<string, unknown>;
  readonly fitCorrection: string | null;
}

/** Shipped C1-C3 entry. The caller supplies only the collected signal and the capability inventory. */
export async function runRemainingGoalPost(stateRoot: string, signalKey: string, signalChange: string, elans: readonly ElanCaps[], now: Date): Promise<RemainingObserved> {
  const goal = goalFromSignal(signalChange);
  const actorPolicy = loadActorResolvePolicy();
  const ledgerPath = join(stateRoot, actorPolicy.ledger);
  mkdirSync(dirname(ledgerPath), { recursive: true });
  const postKey = `goal-post:${signalKey}`;
  const post: SignalRow = { t: 'signal', key: postKey, at: now.toISOString(), receptor: 'signal-receptors', topic: 'goal-post', entity: 'synthetic',
    change: signalChange, severity: 'info', confidence: 1, evidence_url: null, published: null, routes: ['TC'],
    goal: 'move signal_kpi', deadline: goal.deadline.toISOString(), kpi: { name: goal.kpi, target: 1 },
    roles: goal.roles.map(role => ({ role, verbs: ['rx'], domains: ['ops'], doors: ['rx.open'], kpis: [goal.kpi] })) };
  if (!readFileSync(ledgerPath, 'utf8').split('\n').some(line => line.includes(`"key":"${postKey}"`))) appendFileSync(ledgerPath, `${JSON.stringify(post)}\n`);

  const recruited = recruitGoalPosts(stateRoot, actorPolicy, elans, now, () => ({ health: 'ok', load: 0.1 }));
  const resolutions = goal.roles.map(role => resolveActor({ role, goal: 'move signal_kpi', kpis: [goal.kpi], verbs: ['rx'], domains: ['ops'], doors: ['rx.open'] }, elans, () => ({ health: 'ok', load: 0.1 }), actorPolicy));
  const gap = resolveActor({ role: 'missing-role', goal: 'move signal_kpi', kpis: [goal.kpi], verbs: ['rx'], domains: ['ops'], doors: ['rx.missing'] }, elans, () => ({ health: 'ok', load: null }), actorPolicy);
  const gapRow = genesisRequestRow(gap, now, actorPolicy);
  const gapWritten = appendGenesisRequest(stateRoot, gapRow, actorPolicy);
  const gapDuplicate = appendGenesisRequest(stateRoot, gapRow, actorPolicy);

  const parsed = parseOrganSpec(ORGAN_YAML);
  if (!parsed.spec) throw new Error(`organ.yaml refused: ${parsed.errors.join(' · ')}`);
  const spec: OrganSpec = withVerbCalls(parsed.spec, shippedVerbCatalog().catalog);
  const pending = [{ id: signalKey, since: now.toISOString(), files: ['signal-ledger'] }];
  const facts = (overrides: Partial<OrganFacts> = {}): OrganFacts => ({ pending, members: { convener: 'up' }, hands: [], ...overrides });
  const formed = await runOrganTick(spec, stateRoot, facts(), now);
  const rxPath = join(stateRoot, 'rx.jsonl');
  const rxPolicy = loadElanLedgerPolicy();
  appendRx(rxPath, [rxRow({ id: 'land-repair-51700:signal-kpi', elan: 'CAPTAIN', kpi: goal.kpi, symptom: 'goal-post signal', actor: 'WORKER', door: 'rx.open', due: goal.deadline.toISOString(), verify: `${goal.kpi} >= 1`, succession: ['CAPTAIN'] }, now, rxPolicy)]);
  const rxStep = sweepRxFile(rxPath, new Date(now.getTime() + 1_000), () => 1, rxPolicy);
  const worked = rxStep.at(-1)?.row.status === 'verified' && readRx(rxPath).length === 1;
  const done = await runOrganTick(spec, stateRoot, facts({ pending: [] }), new Date(now.getTime() + 60_000));

  const memoryPath = join(stateRoot, 'swarm-memory.jsonl');
  const lesson = { organ: spec.id, elan: 'WORKER', knob: 'rx.open', kpi: goal.kpi, moved: worked ? 1 : 0, at: new Date(now.getTime() + 60_000).toISOString() };
  appendFileSync(memoryPath, `${JSON.stringify(lesson)}\n`);
  const remembered = JSON.parse(readFileSync(memoryPath, 'utf8').trim()) as typeof lesson;
  const correction = remembered.moved > 0 ? 0.1 : 0;
  const rerecruit = resolveActor({ role: 'repairer', goal: 'move signal_kpi', kpis: [goal.kpi], verbs: ['rx'], domains: ['ops'], doors: ['rx.open'] }, elans, a => ({ health: 'ok', load: a === remembered.elan ? correction : 0.9 }), actorPolicy);
  return {
    roles: resolutions.map(r => r.candidates[0]?.address ?? null), gap: gap.gap?.reason ?? null, gapRoutes: gapRow.routes, gapWritten, gapDuplicate,
    organ: { captain: formed.state.captain?.role ?? null, kpi: spec.contract.kpis[0]!.name, deadline: goal.deadline.toISOString(), dissolve_on: ['kpi_met', 'deadline'] },
    rxOnly: worked, rxRows: readRx(rxPath).length, dissolved: done.note?.reason.includes('goal met') ?? false,
    memoryRows: readFileSync(memoryPath, 'utf8').trim().split('\n').length, lesson: remembered, fitCorrection: rerecruit.candidates[0]?.address ?? null,
  };
}
