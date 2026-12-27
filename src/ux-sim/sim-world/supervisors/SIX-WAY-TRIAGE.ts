// The contract's supervisors scene runs the shipped fleet walks, not a second model of triage.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { simWorldScenarios as fleetScenarios } from '../fleet/six-way-triage.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const required = ['AGAIN', 'PREREQUISITE', 'SPLIT', 'PARTIAL', 'CRITERIA', 'DONE', 'NOT-MONEY-NOR-SECRETS'].map(id => `SIX-WAYS-${id}`);

export function sixWayScene(scenarios: readonly SimWorldScenario[]): SimWorldScenario {
  return {
    id: 'SIX-WAY-TRIAGE',
    title: 'Every proof and all six ways, including the human boundaries',
    async run(ctx) {
      for (const id of required) {
        const matches = scenarios.filter(s => s.id === id);
        if (matches.length !== 1) return simWorldFailure(`expected one ${id} scene, found ${matches.length}`);
        const universeRoot = join(ctx.universeRoot, id);
        mkdirSync(universeRoot, { recursive: true });
        const result = await matches[0]!.run({ ...ctx, universeRoot });
        if (!result.ok) return simWorldFailure(`${id}: ${result.reason}${result.diff ? ` · ${result.diff}` : ''}`);
      }
      ctx.recorder.event('six-way-triage.complete', { scenes: required });
      return { ok: true };
    },
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [sixWayScene(fleetScenarios)];
