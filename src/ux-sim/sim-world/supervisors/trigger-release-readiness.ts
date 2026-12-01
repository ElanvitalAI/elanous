// SIM-WORLD supervisors · TRIG-RELEASE-READINESS (0.4.3 P2 · TRIGGER-RELEASE-READINESS).
// Proves Trigger 6 arms release-loop exactly once per stage (`release:<v>:<stage>`) when STAGE_CONDITIONS
// are all GO and clock constraints pass, while concurrent two-door invocation yields duplicate=1.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { CountdownConditions, CountdownStage } from '../../../../scripts/release-loop/release-countdown.js';
import { armReleaseReadinessTrigger } from '../../../loops/trigger-release-readiness.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({
  ok: false,
  reason,
  diff: typeof diff === 'string' ? diff : JSON.stringify(diff),
});

async function runTriggerReleaseReadiness(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const root = join(ctx.universeRoot, `trig-rel-ready-${ctx.engine}-${ctx.seed}`);
  mkdirSync(root, { recursive: true });
  const version = `0.4.${ctx.seed}`;
  const t0 = Date.parse('2026-12-01T04:00:00.000Z');
  const fullConditions: CountdownConditions = {
    schedule: { present: true, exempt: false },
    baseSha: { expected: `sha-${ctx.seed}`, actual: `sha-${ctx.seed}` },
    image: { ready: true, detail: 'image ready' },
    traffic: { prepped: true, detail: 'traffic prepped' },
    hosts: [{ host: `worker-${ctx.seed}`, reachable: true }],
    credentials: { npmTokenFile: true, ghAuth: true },
    approvalMarker: `OP-PREAUTH-${version}`,
  };

  // 1. Before earliest clock constraint -> held, 0 launches.
  let launchCount = 0;
  const heldClock = await armReleaseReadinessTrigger(
    {
      version,
      stage: 'cut',
      conditions: fullConditions,
      clock: { nowMs: t0 - 60_000, earliestAtMs: t0 }, // 출처: 내부 문서 `GRAPH-SCHEDULER`
      door: 'countdown-poll',
    },
    {
      registryRoot: root,
      stateRoot: root,
      launch: () => { launchCount += 1; },
    },
  );
  if (heldClock.status !== 'held' || launchCount !== 0) {
    return fail('clock-constraint-did-not-hold', { heldClock, launchCount });
  }

  // 2. For each stage (cut, gate, publish), call two doors concurrently -> 1 armed + 1 duplicate per stage.
  const stages: readonly CountdownStage[] = ['cut', 'gate', 'publish'];
  const launchedKeys: string[] = [];
  let duplicateTotal = 0;
  for (const stage of stages) {
    const [a, b] = await Promise.all([
      armReleaseReadinessTrigger(
        { version, stage, conditions: fullConditions, clock: { nowMs: t0, earliestAtMs: t0 }, door: 'door-trigger-registry' },
        { registryRoot: root, stateRoot: root, launch: (c) => { launchedKeys.push(c.dedupeKey); } },
      ),
      armReleaseReadinessTrigger(
        { version, stage, conditions: fullConditions, clock: { nowMs: t0, earliestAtMs: t0 }, door: 'door-release-rocket' },
        { registryRoot: root, stateRoot: root, launch: (c) => { launchedKeys.push(c.dedupeKey); } },
      ),
    ]);
    const armed = [a, b].filter(r => r.status === 'armed');
    const dups = [a, b].filter(r => r.status === 'duplicate');
    if (armed.length !== 1 || dups.length !== 1) {
      return fail('two-door-dedupe-mismatch', { stage, a: a.status, b: b.status });
    }
    if (armed[0]!.status === 'armed' && dups[0]!.status === 'duplicate' && armed[0]!.runId !== dups[0]!.runId) {
      return fail('two-door-runid-mismatch', { stage, armedRunId: armed[0]!.runId, dupRunId: dups[0]!.runId });
    }
    duplicateTotal += dups.length;
  }

  const wantKeys = stages.map(s => `release:${version}:${s}`);
  if (JSON.stringify(launchedKeys) !== JSON.stringify(wantKeys) || duplicateTotal !== 3) { // 출처: 내부 문서 `GRAPH-SCHEDULER` (1 duplicate per stage across 3 stages)
    return fail('stage-runs-mismatch', { launchedKeys, wantKeys, duplicateTotal });
  }

  ctx.recorder.event('trig-release-readiness:ok', { seed: ctx.seed, version, launchedKeys, duplicateTotal });
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'TRIG-RELEASE-READINESS',
    title: 'Trigger 6 release readiness: STAGE_CONDITIONS + clock constraint + 1 run/stage + two-door duplicate=1 (seeds 1–5 · both engines)',
    run: runTriggerReleaseReadiness,
  },
];
