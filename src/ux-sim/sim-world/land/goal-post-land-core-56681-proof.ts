// GOAL-POST-LAND-CORE-56681-PROOF — floodScene enforces policy.kpi.wakesPerHourMax on total OP turns without a 20-turn ceiling
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readStewardMailPolicy } from '../../../kit/mail-route/steward-mail.js';
import { floodScene, simWorldScenarios as blockAutoAnswerScenarios } from '../supervisors/block-auto-answer.js';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioContext } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-POST-LAND-CORE-56681-PROOF',
    title: 'floodScene enforces policy.kpi.wakesPerHourMax on total OP turns without a 20-turn ceiling',
    async run(ctx: SimWorldScenarioContext) {
      const base = readStewardMailPolicy({ override: join(ctx.universeRoot, 'no-override.yaml') });

      // U1 + C1: Seed 1 with KPI 6 has 6 immediate wakes and 12 total turns — must be rejected under the total-turn contract.
      const kpi6 = floodScene(1, { ...base, kpi: { wakesPerHourMax: 6 } }) as { ok?: boolean; reason?: string; detail?: string };
      if (kpi6.ok !== false || kpi6.reason !== 'flood-wakes') {
        return simWorldFailure('kpi6-accepted-12-turns', `expected flood-wakes rejection at KPI 6 for 12 turns, got ${JSON.stringify(kpi6)}`);
      }

      // C1: One below total turns (11) is also rejected, while exact total turns (12) and > 20 (25) pass without a fixed 20-turn ceiling.
      const kpi11 = floodScene(1, { ...base, kpi: { wakesPerHourMax: 11 } }) as { ok?: boolean; reason?: string };
      if (kpi11.ok !== false || kpi11.reason !== 'flood-wakes') {
        return simWorldFailure('kpi11-accepted-12-turns', `expected flood-wakes rejection at KPI 11 for 12 turns, got ${JSON.stringify(kpi11)}`);
      }

      const kpi12 = floodScene(1, { ...base, kpi: { wakesPerHourMax: 12 } }) as { ok?: boolean; seed?: number; wakeNow?: number; turns?: number; digestWindows?: number };
      if (kpi12.ok === false || kpi12.seed !== 1 || kpi12.wakeNow !== 6 || kpi12.turns !== 12 || kpi12.digestWindows !== 6) {
        return simWorldFailure('kpi12-rejected', `expected seed=1 wakeNow=6 turns=12 digestWindows=6 at KPI 12, got ${JSON.stringify(kpi12)}`);
      }

      const kpi25 = floodScene(1, { ...base, kpi: { wakesPerHourMax: 25 } }) as { ok?: boolean; seed?: number; wakeNow?: number; turns?: number };
      if (kpi25.ok === false || kpi25.seed !== 1 || kpi25.wakeNow !== 6 || kpi25.turns !== 12) {
        return simWorldFailure('kpi25-rejected', `expected pass at KPI 25, got ${JSON.stringify(kpi25)}`);
      }

      // C1 (review repair): Actual SUP-BLOCK-AUTO-ANSWER entry point with KPI 6 in an isolated policy file must report flood-wakes.
      const kpi6Root = join(ctx.universeRoot, 'sup-block-auto-answer-kpi6');
      mkdirSync(kpi6Root, { recursive: true });
      writeFileSync(join(kpi6Root, 'no-override.yaml'), 'kpi:\n  wakesPerHourMax: 6\n');
      const subKpi6 = await blockAutoAnswerScenarios[0]!.run({
        ...ctx,
        scenarioId: 'SUP-BLOCK-AUTO-ANSWER',
        seed: 1,
        universeRoot: kpi6Root,
      });
      if (subKpi6.ok !== false || subKpi6.reason !== 'flood-wakes') {
        return simWorldFailure('sup-block-auto-answer-kpi6-passed', `expected flood-wakes from SUP-BLOCK-AUTO-ANSWER with KPI 6, got ${JSON.stringify(subKpi6)}`);
      }

      // E1: The real SUP-BLOCK-AUTO-ANSWER entry point must preserve the KPI-6 rejection; it must not be relaxed by a fixed ceiling.
      ctx.recorder.event('post-land-core-56681-proof', {
        kpi6Reason: kpi6.reason,
        kpi11Reason: kpi11.reason,
        kpi12Turns: kpi12.turns,
        kpi12WakeNow: kpi12.wakeNow,
        kpi25Turns: kpi25.turns,
        supBlockAutoAnswerKpi6Reason: subKpi6.reason,
        supBlockAutoAnswerOk: subKpi6.ok,
      });
      return { ok: true };
    },
  },
];
