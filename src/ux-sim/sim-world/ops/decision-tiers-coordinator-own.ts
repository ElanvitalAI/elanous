// DECISION-TIERS-COORDINATOR-OWN — literal evidence for routing, ownerless lint, and fed KPI.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { foldSignal, loadDecisionRouting, routeDecision } from '../../../kit/decision-routing/index.js';
import { LIAISON_MAP_PATH, lintLiaisonMap, parseLiaisonMap } from '../../../kit/liaison/index.js';
import { computeFedKpi, formatFedKpi } from '../../../fed-state/kpi.js';
import { readFacts, recordFact } from '../../../fed-state/ledger.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DECISION-TIERS-COORDINATOR-OWN',
  title: 'Coordinator decisions reach owners; ownerless signals and decision latency are visible',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'decision-tiers');
    mkdirSync(root, { recursive: true });
    const routing = loadDecisionRouting();
    const signals = [foldSignal('LLM API 401'), 'claim-for-failed:fixture', 'pregate-stuck', 'loop-exception:fixture'];
    const routes = signals.map(signal => routeDecision(routing, { signal, from: 'FIXTURE', fallback: 'OP' }).to);
    const routingOk = JSON.stringify(routes) === JSON.stringify(['GUARDIAN', 'DSP', 'TRAIN-MANAGER', 'TC']);
    ctx.recorder.event('decision-tiers.routing', { signals, routes, ok: routingOk });

    // An incident signal with no accountable actor must be an error, not a warning.
    const parsed = parseLiaisonMap(readFileSync(LIAISON_MAP_PATH, 'utf8'));
    if (!parsed.map) return { ok: false, reason: 'liaison map unreadable', diff: parsed.errors.join('; ') };
    const map = { ...parsed.map, events: [...parsed.map.events, {
      kind: 'fixture-ownerless', match: /^fixture-ownerless/, owner: '', subscribers: [], also: [], ownerDeclared: null, declaredSubscribers: null,
    }] };
    const findings = lintLiaisonMap({ map, deadOrForwarded: new Map(), orgSeats: [], loopAgents: [], targetKeys: [] });
    const ownerless = findings.filter(f => f.level === 'error' && f.message.includes('events.fixture-ownerless'));
    const lintOk = ownerless.length === 1;
    ctx.recorder.event('decision-tiers.ownerless-lint', { findings: ownerless, ok: lintOk });

    // The same fed ledger and renderer used by `eln fed kpi`, isolated under the universe root.
    const path = join(root, 'facts.jsonl');
    const facts = [
      { ts: '2026-12-02T10:00:00.000Z', type: 'decision' as const, state: 'raise', kind: 'first_class', ref: 'fixture-1', source: 'sim' },
      { ts: '2026-12-02T10:20:00.000Z', type: 'decision' as const, state: 'done', kind: 'first_class', ref: 'fixture-1', source: 'sim' },
      { ts: '2026-12-02T10:21:00.000Z', type: 'decision' as const, state: 'raise', kind: 'ownerless', ref: 'fixture-2', source: 'sim' },
    ];
    for (const fact of facts) if (!recordFact(fact, path)) return { ok: false, reason: 'fixture ledger write failed', diff: 'fixture ledger write failed' };
    writeFileSync(join(root, 'fixture.txt'), 'one first-class decision: 20 min; one ownerless signal\n');
    const measured = computeFedKpi(readFacts({ path }).facts, new Date('2026-12-02T10:00:00Z'), new Date('2026-12-02T11:00:00Z'));
    const line = formatFedKpi(measured);
    const kpiOk = /first.class.*(?:latency|delay).*p95.*20/i.test(line) && /ownerless.*(?:signal)?.*1/i.test(line);
    ctx.recorder.event('decision-tiers.fed-kpi', { output: line, expected: 'first-class latency p95 20; ownerless signals 1', ok: kpiOk });

    if (!routingOk) return { ok: false, reason: 'coordinator decisions do not reach their owners', diff: `routes: ${JSON.stringify(routes)}; expected GUARDIAN,DSP,TRAIN-MANAGER,TC` };
    if (!lintOk) return { ok: false, reason: 'liaison lint does not count an ownerless signal as an error', diff: `ownerless errors: ${ownerless.length}; expected 1` };
    if (!kpiOk) return { ok: false, reason: 'fed kpi does not report first-class latency p95 and ownerless signals', diff: `fed kpi missing first-class latency p95 20 and ownerless signals 1: ${line.replaceAll('\n', ' | ')}` };
    return { ok: true };
  },
}];
