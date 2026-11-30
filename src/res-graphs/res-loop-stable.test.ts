// RES-LOOP-STABLE — standalone policy + 24h closed loop + fault + edge verification suite.
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadResLoopPolicy, parseResLoopPolicy } from './res-loop-stable.js';
import { vmActuatorPolicyPath } from './vm-actuator-one.js';
import { resLoopStableScenarios } from '../ux-sim/sim-world/guardian/res-loop-stable-scenes.js';
import type { SimWorldScenarioContext } from '../ux-sim/sim-world/types.js';

const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });

function makeCtx(seed: number, engine: 'legacy' | 'graph') {
  const universeRoot = mkdtempSync(join(tmpdir(), 'res-loop-stable-'));
  roots.push(universeRoot);
  const events: Array<{ kind: string; data: unknown }> = [];
  return {
    ctx: {
      world: 'guardian', scenarioId: 'res-loop-stable', seed, engine, universeRoot,
      recorder: { event: (kind: string, data: unknown) => { events.push({ kind, data }); } },
      device: () => { throw new Error('no device needed'); },
      random: () => 0.5,
    } as unknown as SimWorldScenarioContext,
    events,
  };
}

describe('RES-LOOP-STABLE policy (graphs/policies/vm-actuator.yaml res_loop)', () => {
  test('shipped res_loop policy parses and rejects missing knobs', () => {
    const p = loadResLoopPolicy();
    expect(p.resLoop).toEqual({
      tickIntervalMin: 15,
      // 출처: 내부 문서 `AGENT-PLUGIN-GRAPH-WORKFLOW` — graphs/policies/vm-actuator.yaml res_loop 기대값
      maxConcurrentVms: 2,
      // 출처: 내부 문서 `AGENT-PLUGIN-GRAPH-WORKFLOW` — graphs/policies/vm-actuator.yaml res_loop 기대값
      maxHostSlots: 4,
      newHostVerifyRequired: true,
      idleStopGraceMin: 30,
      horizonHours: 24,
    });
    const raw = readFileSync(vmActuatorPolicyPath(), 'utf8');
    expect(() => parseResLoopPolicy(raw.replace('max_concurrent_vms: 2', 'max_concurrent_vms: 0'))).toThrow('invalid res_loop.max_concurrent_vms');
  });
});

describe('RES-LOOP-STABLE scenarios across seeds 1-5 and both engines', () => {
  for (const scenario of resLoopStableScenarios) {
    test(`${scenario.id} passes on seeds 1-5 across legacy & graph with replay equality`, async () => {
      for (const seed of [1, 2, 3, 4, 5]) {
        const leg = makeCtx(seed, 'legacy');
        const gr = makeCtx(seed, 'graph');
        expect(await scenario.run(leg.ctx)).toEqual({ ok: true });
        expect(await scenario.run(gr.ctx)).toEqual({ ok: true });
        expect(leg.events.length).toBe(1);
        expect(gr.events).toEqual(leg.events);
      }
    }, 60_000); // 출처: 내부 문서 `AGENT-PLUGIN-GRAPH-WORKFLOW` — 10회(seed 1~5 × 양 엔진) 24h 가상 시계 시뮬 상한
  }
});
