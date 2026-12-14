import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runArgSupervisorTick, type ArgMutationState } from '../../../graph-runner/arg-supervisor.js';
import { advanceWeaveBreaker, loadWeaveBreakerPolicy } from '../../../graph-runner/runner/organ-unit.js';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import type { SimWorldScenario } from '../types.js';

const LOOP = resolve(import.meta.dir, '../../../../graphs/release/rla/loop.yaml');
const GRAPH = 'release-loop';
const ok = () => ({ outcome: 'ok' as const, evidence: 'synthetic gate observation' });

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WEAVE-BREAKER',
  title: 'A real ARG supervisor falls back to R0 after three failures and recovers with one probe',
  async run(ctx) {
    const root = join(ctx.universeRoot, `weave-breaker-${ctx.seed}`);
    const start = Date.parse('2026-12-12T00:00:00Z');
    let observations = 0;
    let retrySucceeds = false;
    const tick = (id: string, at: number) => {
      const mutableState: ArgMutationState = { graphRevision: 1, adaptiveGraphEdges: [], adaptiveGraphVocabulary: [] };
      return runArgSupervisorTick({ loopPath: LOOP, root, targetGraphId: GRAPH,
        targetRunId: `${ctx.seed}-${id}`, gateEventId: `${ctx.seed}-gate-${id}`,
        graphRevision: 1, operation: 'reroute', mutableState, breakerNow: () => new Date(at),
        ports: {
          observe: () => { observations++; return ok(); },
          propose: () => ({ ...ok(), effect: { kind: 'retry-edge', from: 'gate-triage', to: 'gate',
            triggerEvent: 'release.gate.failed', rationale: 'synthetic gate retry' } }),
          validate: ok,
          verify: () => retrySucceeds ? ok() : { outcome: 'fail', evidence: 'retry failed' },
        } });
    };
    const first = await tick('first', start);
    const second = await tick('second', start);
    const edge = advanceWeaveBreaker({ root, graphId: GRAPH, outcome: 'before', now: new Date(start) });
    const third = await tick('third', start);
    const opened = advanceWeaveBreaker({ root, graphId: GRAPH, outcome: 'before', now: new Date(start) });
    const before = observations;
    const fallback = await tick('fallback', start);
    const noAdaptation = observations === before;
    const probeAt = start + loadWeaveBreakerPolicy().halfOpenAfterMs;
    retrySucceeds = true;
    const probe = await tick('probe', probeAt);
    const restored = advanceWeaveBreaker({ root, graphId: GRAPH, outcome: 'before', now: new Date(probeAt) });
    const file = readdirSync(join(root, 'graph-breakers')).find(name => name.endsWith('.jsonl'));
    const events = file ? readFileSync(join(root, 'graph-breakers', file), 'utf8').trim().split('\n').map(line => JSON.parse(line) as { event: string; card?: unknown }) : [];
    const pass = first.graphRun.path.at(-1) === 'failed' && second.graphRun.path.at(-1) === 'failed'
      && edge.authority === 'adaptive' && edge.cards === 0
      && third.graphRun.path.at(-1) === 'failed' && opened.phase === 'open' && opened.cards === 1
      && fallback.graphRun.path.join(',') === 'R0' && noAdaptation
      && probe.graphRun.path.at(-1) === 'done' && restored.phase === 'closed' && restored.authority === 'adaptive'
      && events.filter(event => event.card).length === 1
      && new DecisionLedger({ stateDir: root }).list({ status: 'all' }).filter(entry => entry.refs?.some(ref => ref.startsWith('weave-breaker:'))).length === 1;
    ctx.recorder.event('graph.breaker', { opened, fallback: fallback.graphRun.path, restored,
      cardCount: events.filter(event => event.card).length });
    return pass ? { ok: true } : { ok: false, reason: 'weave breaker sequence differs',
      diff: JSON.stringify({ first: first.graphRun.path, second: second.graphRun.path, edge, third: third.graphRun.path,
        opened, fallback: fallback.graphRun.path, noAdaptation, probe: probe.graphRun.path, restored, events }) };
  },
}];
