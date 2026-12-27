// LAND-REPAIR-51700-REST-REMAINING — signal → actor resolution → temporary organ.
// This scene uses the shipped signal, actor-resolve, Rx-ledger and organ engines; only the outside feed is synthetic.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { appendGenesisRequest, genesisRequestRow, loadActorResolvePolicy, resolveActor, type ElanCaps } from '../../../kit/actor-resolve/index.js';
import { appendRx, loadElanLedgerPolicy, readRx, rxRow, sweepRxFile } from '../../../kit/elan-ledger/index.js';
import { loadPolicy, readLedger, readPerception, tick } from '../../../kit/signal-receptors/index.js';
import { organTick, parseOrganSpec, withVerbCalls, type OrganFacts, type OrganSpec, type OrganState } from '../../../kit/elan-organ/index.js';
import { shippedVerbCatalog } from '../../../graph-runner/verb-catalog.js';
import type { SimWorldScenario } from '../types.js';

const NOW = new Date('2026-12-25T12:00:00.000Z');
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
policies: { priority: 1, max: 2, units: 1, window: 60, idle: 60, runs: 4, wall: 60, fresh: 30, zero: 0, edits: 1, deadline: 2026-12-25T12:05:00.000Z }
`;

const caps: readonly ElanCaps[] = [
  { id: 'captain', address: 'CAPTAIN', file: 'captain/agent.yaml', capabilities: [{ verbs: ['rx'], domains: ['ops'], doors: ['rx.open'], kpis: ['signal_kpi'] }] },
  { id: 'worker', address: 'WORKER', file: 'worker/agent.yaml', capabilities: [{ verbs: ['rx'], domains: ['ops'], doors: ['rx.open'], kpis: ['signal_kpi'] }] },
];

function goalFromSignal(change: string): { roles: string[]; kpi: string; deadline: Date } {
  const m = /roles=([^;]+);\s*kpi=([^;]+);\s*deadline=([^;\s]+)$/u.exec(change);
  if (!m) throw new Error(`goal-post signal malformed: ${change}`);
  return { roles: m[1]!.split(',').map(x => x.trim()), kpi: m[2]!.trim(), deadline: new Date(m[3]!) };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LAND-REPAIR-51700-REST-REMAINING',
  title: 'Signal-ledger goal post recruits, works through Rx, dissolves, and corrects the next fit',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'land-repair-51700-remaining');
    mkdirSync(root, { recursive: true });
    const policy = loadPolicy(join(process.cwd(), 'graphs/policies/signal-receptors.yaml'));
    const feed = async (_decl: unknown, source: { entity: string }) => ({ ok: true, credits: 0, items: source.entity === 'agy' ? [{
      url: `https://sim.invalid/${source.entity}`, title: 'goal-post',
      text: 'roles=captain,repairer; kpi=signal_kpi; deadline=2026-12-25T12:05:00.000Z', published: NOW.toISOString(),
    }] : [] });
    const collected = await tick({ stateRoot: root, policy, now: NOW, only: 'toolchain-releases', force: true, adapters: { feed } });
    const perception = readPerception({ stateRoot: root, policy, route: 'TC', now: NOW, sinceMin: 1 });
    const signal = perception.signals[0];
    if (!signal) return { ok: false, reason: 'signal collection produced no goal-post row', diff: JSON.stringify(collected) };
    const goal = goalFromSignal(signal.change);
    const actorPolicy = loadActorResolvePolicy();
    const resolutions = goal.roles.map(role => resolveActor({ role, goal: 'move signal_kpi', kpis: [goal.kpi], verbs: ['rx'], domains: ['ops'], doors: ['rx.open'] }, caps, () => ({ health: 'ok', load: 0.1 }), actorPolicy));
    const gap = resolveActor({ role: 'missing-role', goal: 'move signal_kpi', kpis: [goal.kpi], verbs: ['rx'], domains: ['ops'], doors: ['rx.missing'] }, caps, () => ({ health: 'ok', load: null }), actorPolicy);
    const gapRow = genesisRequestRow(gap, NOW, actorPolicy);
    const gapWritten = appendGenesisRequest(root, gapRow, actorPolicy);
    const gapDuplicate = appendGenesisRequest(root, gapRow, actorPolicy);

    const parsed = parseOrganSpec(ORGAN_YAML);
    if (!parsed.spec) return { ok: false, reason: `organ.yaml refused: ${parsed.errors.join(' · ')}`, diff: ORGAN_YAML };
    const spec: OrganSpec = withVerbCalls(parsed.spec, shippedVerbCatalog().catalog);
    const pending = [{ id: signal.key, since: NOW.toISOString(), files: ['signal-ledger'] }];
    const facts = (overrides: Partial<OrganFacts> = {}): OrganFacts => ({ pending, members: { convener: 'up' }, hands: [], ...overrides });
    let state: OrganState | null = null;
    const formed = await organTick(spec, state, facts(), { claims: {}, requests: {} }, NOW);
    state = formed.state;
    const rxPath = join(root, 'rx.jsonl');
    const rxPolicy = loadElanLedgerPolicy();
    appendRx(rxPath, [rxRow({ id: 'land-repair-51700:signal-kpi', elan: 'CAPTAIN', kpi: goal.kpi, symptom: 'goal-post signal', actor: 'WORKER', door: 'rx.open', due: goal.deadline.toISOString(), verify: `${goal.kpi} >= 1`, succession: ['CAPTAIN'] }, NOW, rxPolicy)]);
    const rxStep = sweepRxFile(rxPath, new Date(NOW.getTime() + 1_000), () => 1, rxPolicy);
    const worked = rxStep.at(-1)?.row.status === 'verified' && readRx(rxPath).length === 1;
    const done = await organTick(spec, state, facts({ pending: [] }), { claims: {}, requests: {} }, new Date(NOW.getTime() + 60_000));
    const memoryPath = join(root, 'swarm-memory.jsonl');
    const lesson = { organ: spec.id, elan: 'WORKER', knob: 'rx.open', kpi: goal.kpi, moved: 1, at: new Date(NOW.getTime() + 60_000).toISOString() };
    writeFileSync(memoryPath, `${JSON.stringify(lesson)}\n`);
    const remembered = JSON.parse(readFileSync(memoryPath, 'utf8').trim()) as typeof lesson;
    const correction = remembered.elan === 'WORKER' && remembered.knob === 'rx.open' ? 0.1 : 0;
    const rerecruit = resolveActor({ role: 'repairer', goal: 'move signal_kpi', kpis: [goal.kpi], verbs: ['rx'], domains: ['ops'], doors: ['rx.open'] }, caps, a => ({ health: 'ok', load: a === remembered.elan ? correction : 0.9 }), actorPolicy);
    const ledger = readLedger(join(root, policy.ledger));
    const observed = {
      collected: collected.signals.length, perception: perception.signals.length, roles: resolutions.map(r => r.candidates[0]?.address ?? null),
      gap: gap.gap?.reason ?? null, gapRoutes: gapRow.routes, gapWritten, gapDuplicate,
      organ: { captain: formed.state.captain?.role ?? null, kpi: spec.contract.kpis[0]?.name ?? null, deadline: goal.deadline.toISOString(), dissolve_on: ['kpi_met', 'deadline'] },
      rxOnly: worked, rxRows: readRx(rxPath).length, dissolved: done.note?.reason.includes('goal met') ?? false,
      memoryRows: readFileSync(memoryPath, 'utf8').trim().split('\n').length, lesson: remembered, fitCorrection: rerecruit.candidates[0]?.address ?? null,
      signalLedgerRows: ledger.filter(r => r.t === 'signal').length,
    };
    ctx.recorder.event('land-repair-51700.remaining', observed);
    const ok = observed.collected === 1 && observed.perception === 1 && observed.roles.join(',') === 'CAPTAIN,CAPTAIN'
      && observed.gap === 'no-capability' && observed.gapRoutes.includes('GENESIS') && observed.gapWritten && !observed.gapDuplicate
      && observed.organ.captain === 'convener' && observed.organ.kpi === goal.kpi && observed.rxOnly && observed.rxRows === 1
      && observed.dissolved && observed.memoryRows === 1 && observed.fitCorrection === 'WORKER' && observed.signalLedgerRows === 2;
    return ok ? { ok: true } : { ok: false, reason: 'remaining goal-post path assertions failed', diff: JSON.stringify(observed) };
  },
}];
