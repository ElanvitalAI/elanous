// OP-ELAN-ORG-SENSOR-1 — origin/main baseline (no production changes).
// The real processing path is liveFacts (`src/kit/op-mandate/live.ts`): it always
// hands ceoTick an empty `patterns` list and names the org sensor as not-landed.
// Completion (S3): a target-copy drift (canon 50 vs a reader copy of 20) becomes
// one op.pattern row. Out of condition: canon and copy agree → no pattern row,
// which is what origin/main already does.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ceoTick, loadMandate, type CeoFacts } from '../../../kit/op-mandate/index.js';
import { liveFacts, runCeoTick, type LiveFactsPorts } from '../../../kit/op-mandate/live.js';
import type { SimWorldScenario } from '../types.js';

export interface OrgSensorBaselineVerdict {
  readonly cell: 'OP-ELAN-ORG-SENSOR-1';
  readonly scopeStopIfProdRequired: '범위 밖';
  readonly seed: number;
  readonly canonLandsPerHour: number;
  readonly copyLandsPerHour: number;
  readonly patternCount: number;
  readonly patternKinds: readonly string[];
  readonly unobserved: readonly string[];
  readonly c1Verdict: 'red' | 'green';
  readonly e1OutOfConditionUnchanged: boolean;
  readonly e1Verdict: 'green' | 'red';
  readonly baseline: 'RED' | 'GREEN';
}

const CANON_LANDS = 50;
const DRIFT_COPY = 20;

const ports: LiveFactsPorts = {
  fedKpi: () => ({ landedPerHour: 0, aux: { greens: 0 } }),
  loadPerCpu: () => 0,
};

export async function probeOrgSensorBaseline(configDir: string, seed: number): Promise<OrgSensorBaselineVerdict> {
  mkdirSync(configDir, { recursive: true });
  const mandate = loadMandate();
  const nowMs = Date.parse('2026-12-10T04:00:00Z') + seed * 60_000;
  const facts: CeoFacts = liveFacts(configDir, mandate, nowMs, ports);
  const driftCopy = DRIFT_COPY + (seed % 1);
  const completion = ceoTick({
    facts: { ...facts, patterns: [{ kind: 'target-copy-drift', key: `lands_per_hour copy ${driftCopy} canon ${CANON_LANDS}` }] },
    mandate,
    prev: [],
    nowMs,
    version: '0.4.11',
  });
  const aligned = ceoTick({ facts, mandate, prev: [], nowMs, version: '0.4.11' });
  const tick = await runCeoTick({
    root: configDir,
    nowMs,
    version: '0.4.11',
    door: null,
    ports,
    mandate,
  });
  writeFileSync(join(configDir, `baseline-s${seed}.json`), JSON.stringify({ factsPatterns: facts.patterns, completion, aligned, unobserved: tick.unobserved ?? [] }));
  const liveEmitsDrift = facts.patterns.some((p) => p.kind === 'target-copy-drift');
  const injectedEmitsDrift = completion.deviations.some((s) => s.symptom === 'target-copy-drift');
  const alignedHasDrift = aligned.deviations.some((s) => s.symptom === 'target-copy-drift' || s.symptom === 'ownerless-signal');
  const unobserved = tick.unobserved ?? [];
  const sensorNotLanded = unobserved.some((line) => line.includes('OP-ELAN-ORG-SENSOR'));
  // GREEN only when the real reader itself emits the drift pattern. An injected pattern that ceoTick can
  // name, while liveFacts still returns [], is the origin/main RED (sensor not landed).
  const c1Green = liveEmitsDrift && injectedEmitsDrift && !sensorNotLanded;
  const e1Unchanged = !alignedHasDrift;
  return {
    cell: 'OP-ELAN-ORG-SENSOR-1',
    scopeStopIfProdRequired: '범위 밖',
    seed,
    canonLandsPerHour: CANON_LANDS,
    copyLandsPerHour: driftCopy,
    patternCount: facts.patterns.length,
    patternKinds: facts.patterns.map((p) => p.kind),
    unobserved,
    c1Verdict: c1Green ? 'green' : 'red',
    e1OutOfConditionUnchanged: e1Unchanged,
    e1Verdict: e1Unchanged ? 'green' : 'red',
    baseline: c1Green ? 'GREEN' : 'RED',
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'OP-ELAN-ORG-SENSOR',
    title: 'Baseline distinguishes the completion event from an out-of-condition input',
    async run(ctx) {
      const configDir = join(ctx.universeRoot, `org-sensor-s${ctx.seed}`);
      const verdict = await probeOrgSensorBaseline(configDir, ctx.seed);
      ctx.recorder.event('op-elan-org-sensor.baseline', { ...verdict });
      if (verdict.baseline === 'GREEN' && verdict.e1Verdict === 'green') return { ok: true };
      return {
        ok: false,
        reason: 'baseline-red',
        diff: `origin/main baseline ${verdict.baseline}: liveFacts patterns=${verdict.patternCount} (org sensor not landed) copy=${verdict.copyLandsPerHour} canon=${verdict.canonLandsPerHour} e1=${verdict.e1Verdict}`,
      };
    },
  },
];
