// SIM-WORLD supervisors · TRIGGER-PRED-EXHAUSTION (0.4.3 P1):
// Scenario: pump burning gh GraphQL budget triggers 15m pre-exhaustion alert once per episode,
// resets cleanly after rolling window rolls over, and disk/quota unit-13 triggers evaluate identically
// across seeds 1-5 and both engines (legacy + graph).
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import {
  governGhRun,
  liveGhGovernorPolicy,
  type GovernorDeps,
} from '../../../kit/gh-governor/index.js';
import {
  defaultConditionProbes,
  evaluatePredicate,
  parsePredicate,
  type ConditionProbes,
} from '../../../loops/trigger-conditions.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const REPO_ROOT = resolve(import.meta.dir, '../../../..');

const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({
  ok: false,
  reason,
  diff: typeof diff === 'string' ? diff : JSON.stringify(diff),
});

async function runTriggerPredExhaustion(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const stateRoot = mkdtempSync(join(tmpdir(), `sim-pred-exhaustion-${ctx.engine}-s${ctx.seed}-`));
  try {
    const policy = liveGhGovernorPolicy();
    if (!policy) return fail('gh-governor-policy-missing', 'graphs/policies/gh-governor.yaml');

    let nowMs = Date.UTC(2026, 11, 1, 8 + ctx.seed, 0, 0);
    const cap = 100;
    const deps: GovernorDeps = {
      stateRoot,
      now: () => nowMs,
      seat: 'OP',
      actor: `graph:pump/sim-${ctx.seed}`,
      policy: {
        ...policy,
        budget: {
          ...policy.budget,
          graphqlGlobalPerHour: cap,
          graphqlPerSeatPerHour: cap,
          graphqlPerActorPerHour: cap,
        },
      },
    };
    const okRun = () => ({ status: 0, stdout: Buffer.from('{}'), stderr: Buffer.alloc(0) });

    const ghYaml = parseYaml(
      readFileSync(join(REPO_ROOT, 'graphs/triggers/gh-budget-exhaustion-forecast.yaml'), 'utf8'),
    ) as { loop: { trigger: { condition: { predicate: Record<string, unknown> } } } };
    const ghPred = parsePredicate({ ...ghYaml.loop.trigger.condition.predicate, cap });

    const baseProbes = defaultConditionProbes();
    const probes: ConditionProbes = { ...baseProbes, now: () => new Date(nowMs) };
    const expand = (s: string) => s.replaceAll('{stateRoot}', stateRoot);
    const memo: Record<string, unknown> = {};

    // 1. Baseline: pump starts at 60 + seed calls
    const baselineCount = 60 + ctx.seed;
    for (let i = 0; i < baselineCount; i += 1) governGhRun(deps, ['pr', 'list'], okRun);
    const r0 = await evaluatePredicate(ghPred, probes, { expand, sinceIso: '', memo });
    if (r0.met) return fail('unexpected-fire-on-baseline', r0);

    // 2. +5m: burn 15 calls -> slope 3/min -> remaining <= 8.3m <= 15m horizon -> FIRES
    nowMs += 5 * 60_000;
    for (let i = 0; i < 15; i += 1) governGhRun(deps, ['pr', 'list'], okRun);
    const r1 = await evaluatePredicate(ghPred, probes, { expand, sinceIso: '', memo });
    if (!r1.met) return fail('expected-15m-pre-exhaustion-alert', r1);

    // 3. +1m: 2 more calls -> same episode dedupe key
    nowMs += 60_000;
    for (let i = 0; i < 2; i += 1) governGhRun(deps, ['pr', 'list'], okRun);
    const r2 = await evaluatePredicate(ghPred, probes, { expand, sinceIso: '', memo });
    if (!r2.met || r2.key !== r1.key) return fail('episode-dedupe-key-drifted', { r1, r2 });

    // 4. +65m: hourly window clears -> re-baselines without firing
    nowMs += 65 * 60_000;
    governGhRun(deps, ['pr', 'list'], okRun);
    const r3 = await evaluatePredicate(ghPred, probes, { expand, sinceIso: '', memo });
    if (r3.met) return fail('unexpected-fire-after-window-reset', r3);

    // 5. Verify disk & quota forecast triggers also fire within horizon from fuel-usage.json
    const fuelDir = join(stateRoot, 'loop-agents', 'guardian');
    const fuelFile = join(fuelDir, 'fuel-usage.json');
    const diskYaml = parseYaml(
      readFileSync(join(REPO_ROOT, 'graphs/triggers/disk-exhaustion-forecast.yaml'), 'utf8'),
    ) as { loop: { trigger: { condition: { predicate: Record<string, unknown> } } } };
    const quotaYaml = parseYaml(
      readFileSync(join(REPO_ROOT, 'graphs/triggers/quota-exhaustion-forecast.yaml'), 'utf8'),
    ) as { loop: { trigger: { condition: { predicate: Record<string, unknown> } } } };
    const diskPred = parsePredicate(diskYaml.loop.trigger.condition.predicate);
    const quotaPred = parsePredicate(quotaYaml.loop.trigger.condition.predicate);

    const { mkdirSync } = await import('node:fs');
    mkdirSync(fuelDir, { recursive: true });
    writeFileSync(fuelFile, JSON.stringify({ diskUsedPct: 80, quotaUsedPct: 80 }), 'utf8');
    await evaluatePredicate(diskPred, probes, { expand, sinceIso: '', memo });
    await evaluatePredicate(quotaPred, probes, { expand, sinceIso: '', memo });

    nowMs += 5 * 60_000;
    writeFileSync(fuelFile, JSON.stringify({ diskUsedPct: 86, quotaUsedPct: 87 }), 'utf8');
    const rDisk = await evaluatePredicate(diskPred, probes, { expand, sinceIso: '', memo });
    const rQuota = await evaluatePredicate(quotaPred, probes, { expand, sinceIso: '', memo });
    if (!rDisk.met || !rQuota.met) return fail('disk-or-quota-forecast-missed', { rDisk, rQuota });

    return { ok: true };
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'TRIGGER-PRED-EXHAUSTION-GH-BUDGET',
    title: 'Forecast predicate C fires 15m before pump exhausts gh GraphQL budget (and on disk/quota burn) with single-episode dedupe and quota-reset re-baselining',
    run: runTriggerPredExhaustion,
  },
];
