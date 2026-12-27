import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  readUnitRoleDeclarations,
  validateRoleContract,
  validateUnitRoleDeclarations,
} from '../../../../scripts/graph-units/role-contract.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GRAPH-NODE-ROLE-CONTRACT-4',
  title: 'Green and PR role declarations preserve the distinction between observation and execution',
  async run(ctx) {
    const units = ['graphs/journey/units/green/green.yaml', 'graphs/journey/units/pr/pr.yaml'] as const;
    const summary: Record<string, { errors: readonly string[]; driverRejected: boolean }> = {};
    for (const relPath of units) {
      const yaml = readFileSync(relPath, 'utf8');
      const errors = validateUnitRoleDeclarations(yaml, ['done'], { observationOnly: true, file: join(process.cwd(), relPath) });
      const { graph, roles, readOnlyNodes } = readUnitRoleDeclarations(yaml, join(process.cwd(), relPath));
      const firstReadOnly = Object.keys(readOnlyNodes)[0];
      const driverCheck = firstReadOnly
        ? validateRoleContract({
            graph,
            roles: { ...roles, [firstReadOnly]: 'driver' },
            requiredDeliverables: ['done'],
            observationOnly: true,
            readOnlyNodes,
          })
        : [];
      const driverRejected = driverCheck.length > 0;
      summary[relPath] = { errors, driverRejected };
      if (errors.length > 0 || !driverRejected) {
        ctx.recorder.event('graph.role-contract', { synthetic: true, summary });
        return {
          ok: false,
          reason: 'green/pr role declaration check failed',
          diff: JSON.stringify({ relPath, errors, driverCheck }),
        };
      }
    }
    ctx.recorder.event('graph.role-contract', { synthetic: true, summary });
    return { ok: true };
  },
}];
