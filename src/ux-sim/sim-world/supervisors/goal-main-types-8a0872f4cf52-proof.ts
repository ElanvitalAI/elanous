// GOAL-MAIN-TYPES-8A0872F4CF52-PROOF — The affected fleet scenario runs and has no implicit-any/type escapes.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { simWorldScenarios as fleetScenarios } from '../fleet/agent-patterns-used-everywhere.js';

const TARGET = join(import.meta.dir, '../fleet/AGENT-PATTERNS-USED-EVERYWHERE.sim.test.ts');

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-MAIN-TYPES-8A0872F4CF52-PROOF',
    title: 'Affected fleet scenario typechecks without implicit any or type escapes',
    async run(ctx) {
      const affected = fleetScenarios[0];
      if (!affected) return simWorldFailure('affected fleet scenario is missing', 'missing-affected-scenario');

      const outcome = await affected.run({ ...ctx, world: 'fleet', scenarioId: affected.id });
      const source = readFileSync(TARGET, 'utf8');
      const hasImplicitRecorderParameters = /^\s*event\s*\(\s*name\s*,\s*data\s*\)/mu.test(source);
      const hasTypeEscape = /\bas\s+any\b|\bas\s+unknown\s+as\b|@ts-ignore/u.test(source);
      const check = outcome.ok && !hasImplicitRecorderParameters && !hasTypeEscape;
      ctx.recorder.event('main-types.done-when', {
        assertion: 'affected fleet run is ok and target has typed recorder parameters with no type escape',
        outcomeOk: outcome.ok,
        hasImplicitRecorderParameters,
        hasTypeEscape,
        pass: check,
      });
      return check
        ? { ok: true }
        : simWorldFailure(
          `C1 failed: outcome=${String(outcome.ok)}, implicitRecorderParameters=${String(hasImplicitRecorderParameters)}, typeEscape=${String(hasTypeEscape)}`,
          'main-types-type-errors',
        );
    },
  },
];
