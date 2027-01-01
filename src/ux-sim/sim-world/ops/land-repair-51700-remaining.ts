// LAND-REPAIR-51700-REST-REMAINING — signal → shipped goal-post / organ / Rx / swarm-memory entry.
// Only the outside feed and the synthetic elan inventory are supplied by this scene.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { loadActorResolvePolicy, type ElanCaps } from '../../../kit/actor-resolve/index.js';
import { runRemainingGoalPost } from '../../../kit/actor-resolve/remaining.js';
import { loadPolicy, readLedger, readPerception, tick, type SignalRow } from '../../../kit/signal-receptors/index.js';
import type { SimWorldScenario } from '../types.js';

const NOW = new Date('2026-12-25T12:00:00.000Z');
const CAPS: readonly ElanCaps[] = [
  { id: 'captain', address: 'CAPTAIN', file: 'captain/agent.yaml', capabilities: [{ verbs: ['rx'], domains: ['ops'], doors: ['rx.open'], kpis: ['signal_kpi'] }] },
  { id: 'worker', address: 'WORKER', file: 'worker/agent.yaml', capabilities: [{ verbs: ['rx'], domains: ['ops'], doors: ['rx.open'], kpis: ['signal_kpi'] }] },
];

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

    // Real signal entry point. Network/feed is the only outside boundary faked.
    const collected = await tick({ stateRoot: root, policy, now: NOW, only: 'toolchain-releases', force: true, adapters: { feed } });
    const perception = readPerception({ stateRoot: root, policy, route: 'TC', now: NOW, sinceMin: 1 });
    const signal = readLedger(join(root, policy.ledger)).find((row): row is SignalRow => row.t === 'signal' && row.topic === 'goal-post');
    if (!signal) return { ok: false, reason: 'goal-post signal collection produced no row', diff: JSON.stringify({ collected, perception }) };

    const observed = await runRemainingGoalPost(root, signal.key, signal.change, CAPS, NOW);
    const ledger = readLedger(join(root, policy.ledger));
    const signalLedgerRows = ledger.filter(row => row.t === 'signal').length;
    const report = { collected: collected.signals.length, perception: perception.signals.length, ...observed, signalLedgerRows };
    ctx.recorder.event('land-repair-51700.remaining', report);

    const actorPolicy = loadActorResolvePolicy();
    const ok = report.collected === 1 && report.perception === 1 && report.roles.join(',') === 'CAPTAIN,CAPTAIN'
      && report.gap === 'no-capability' && report.gapRoutes.includes('GENESIS') && report.gapWritten && !report.gapDuplicate
      && report.organ.captain === 'convener' && report.organ.kpi === 'signal_kpi' && report.rxOnly && report.rxRows === 1
      && report.dissolved && report.memoryRows === 1 && report.fitCorrection === 'WORKER' && report.signalLedgerRows === 7
      && actorPolicy.ledger === policy.ledger;
    return ok ? { ok: true } : { ok: false, reason: 'remaining goal-post path assertions failed', diff: JSON.stringify(report) };
  },
}];
