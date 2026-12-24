import { join } from 'node:path';
import { evaluateRelayLoad40, simWorldScenarios as relayScenes, type RelayLoad40Result } from './atelier-relay-load-40.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GREEN-RELAY-RUN-P95-MUST-AGREE',
  title: 'Relay run p95 must agree across all three representations',
  async run(ctx) {
    const failures: string[] = [];
    const entrance = relayScenes.find((scene) => scene.id === 'ATELIER-RELAY-LOAD-40');
    let baseline: RelayLoad40Result | undefined;
    try {
      if (!entrance) throw new Error('shipped relay scene missing');
      const outcome = await entrance.run({ ...ctx, universeRoot: join(ctx.universeRoot, 'baseline'), recorder: {
        ...ctx.recorder,
        event(kind, data) {
          if (kind === 'grant.relay.load40' && data) baseline = structuredClone(data) as unknown as RelayLoad40Result;
          ctx.recorder.event(kind, data);
        },
      } });
      const values = baseline && [baseline.runP95Ms, baseline.runLatencyMs.p95, baseline.latencyByKindMs.run.p95];
      const evaluated = baseline && evaluateRelayLoad40(baseline);
      if (!values || values[0] !== values[1] || values[0] !== values[2] || !outcome.ok || !evaluated?.ok) {
        failures.push(`E1: expected three equal run p95 values accepted by the shipped scene and evaluator, observed values=${JSON.stringify(values)} scene=${JSON.stringify(outcome)} evaluator=${JSON.stringify(evaluated)}`);
      }
    } catch (error) {
      failures.push(`E1: expected three equal run p95 values accepted, observed error=${String(error)}`);
    }
    try {
      if (!baseline) throw new Error('passing result not recorded');
      const changed: RelayLoad40Result = { ...baseline, latencyByKindMs: { ...baseline.latencyByKindMs, run: { ...baseline.latencyByKindMs.run, p95: baseline.runP95Ms + 1 } } };
      const values = [changed.runP95Ms, changed.runLatencyMs.p95, changed.latencyByKindMs.run.p95];
      const outcome = evaluateRelayLoad40(changed);
      if (values[0] !== values[1] || values[2] !== values[0]! + 1 || outcome.ok || outcome.reason !== 'relay-load-40' || !outcome.diff.includes('run-latency=')) {
        failures.push(`C1: expected only by-kind run p95 increased by 1 and refused as run-latency, observed values=${JSON.stringify(values)} outcome=${JSON.stringify(outcome)}`);
      }
    } catch (error) {
      failures.push(`C1: expected only by-kind run p95 increased by 1 and refused, observed error=${String(error)}`);
    }
    try {
      if (!entrance) throw new Error('shipped relay scene missing');
      let values: number[] | undefined;
      const outcome = await entrance.run({ ...ctx, universeRoot: join(ctx.universeRoot, 'altered'), recorder: {
        ...ctx.recorder,
        event(kind, data) {
          if (kind === 'grant.relay.load40' && data) {
            const result = data as unknown as RelayLoad40Result;
            result.latencyByKindMs.run = { ...result.latencyByKindMs.run, p95: result.runP95Ms + 1 };
            values = [result.runP95Ms, result.runLatencyMs.p95, result.latencyByKindMs.run.p95];
          }
          ctx.recorder.event(kind, data);
        },
      } });
      if (!values || values[0] !== values[1] || values[2] !== values[0]! + 1 || outcome.ok || outcome.reason !== 'relay-load-40' || !outcome.diff.includes('run-latency=')) {
        failures.push(`U1: expected shipped relay scene to refuse only by-kind run p95 increased by 1, observed values=${JSON.stringify(values)} outcome=${JSON.stringify(outcome)}`);
      }
    } catch (error) {
      failures.push(`U1: expected shipped relay scene to refuse only by-kind run p95 increased by 1, observed error=${String(error)}`);
    }
    return failures.length ? { ok: false, diff: failures.join('\u2028') } : { ok: true };
  },
}];
